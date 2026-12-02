import asyncio
import json
import mimetypes
import os
import socket
import sys
import time
from http import HTTPStatus
from pathlib import Path

import websockets
from websockets.datastructures import Headers
from websockets.http11 import Response

try:
    import vgamepad as vg
except Exception as exc:
    vg = None
    VG_IMPORT_ERROR = exc
else:
    VG_IMPORT_ERROR = None


WEB_DIR = Path(__file__).parent / "web"
HOST = "0.0.0.0"
PORT = 8765

BUTTON_MAP = {
    "A": 0x1000,
    "B": 0x2000,
    "X": 0x4000,
    "Y": 0x8000,
    "LB": 0x0100,
    "RB": 0x0200,
    "BACK": 0x0020,
    "START": 0x0010,
    "GUIDE": 0x0400,
    "LS": 0x0040,
    "RS": 0x0080,
    "DPAD_UP": 0x0001,
    "DPAD_DOWN": 0x0002,
    "DPAD_LEFT": 0x0004,
    "DPAD_RIGHT": 0x0008,
}


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


class VirtualGamepadBridge:
    def __init__(self, loop: asyncio.AbstractEventLoop):
        self.loop = loop
        self.clients: set = set()
        self.gamepad = None
        self.pressed_buttons: set[str] = set()
        self.dry_run = False

        if vg is None:
            self.dry_run = True
            print(f"[警告] 无法导入 vgamepad: {VG_IMPORT_ERROR}")
            print("[提示] 当前以演示模式运行，请确保已安装 vgamepad 和 ViGEmBus 驱动。")
            return

        try:
            self.gamepad = vg.VX360Gamepad()
            self.gamepad.register_notification(callback_function=self._on_rumble)
            print("[成功] 已创建虚拟 Xbox 360 手柄！Windows 和游戏现在可以直接识别它。")
        except Exception as exc:
            self.dry_run = True
            print(f"[警告] 创建虚拟手柄失败（通常是 ViGEmBus 驱动未安装）: {exc}")
            print("[提示] 当前以演示模式运行，界面仍可测试，安装 ViGEmBus 驱动后重启即可控游戏。")

    def _on_rumble(self, client, target, large_motor, small_motor, led_number, user_data):
        """当游戏触发手柄震动时，将震动指令推送到手机端。"""
        if not self.clients:
            return
        payload = json.dumps({
            "type": "rumble",
            "large": int(large_motor),
            "small": int(small_motor),
        })
        self.loop.call_soon_threadsafe(self._broadcast_soon, payload)

    def _broadcast_soon(self, payload: str):
        for ws in list(self.clients):
            asyncio.create_task(self._safe_send(ws, payload))

    async def _safe_send(self, ws, payload: str):
        try:
            await ws.send(payload)
        except Exception:
            pass

    def apply_state(self, data: dict):
        if self.dry_run or self.gamepad is None:
            return

        gp = self.gamepad

        # 1. 更新按键
        buttons = data.get("buttons")
        if isinstance(buttons, dict):
            for name, pressed in buttons.items():
                code = BUTTON_MAP.get(name)
                if code is None:
                    continue
                if pressed:
                    if name not in self.pressed_buttons:
                        gp.press_button(button=code)
                        self.pressed_buttons.add(name)
                else:
                    if name in self.pressed_buttons:
                        gp.release_button(button=code)
                        self.pressed_buttons.discard(name)

        # 2. 更新摇杆 (-1.0 ~ 1.0)
        if "lx" in data or "ly" in data:
            lx = max(-1.0, min(1.0, float(data.get("lx", 0.0))))
            ly = max(-1.0, min(1.0, float(data.get("ly", 0.0))))
            gp.left_joystick_float(x_value_float=lx, y_value_float=ly)

        if "rx" in data or "ry" in data:
            rx = max(-1.0, min(1.0, float(data.get("rx", 0.0))))
            ry = max(-1.0, min(1.0, float(data.get("ry", 0.0))))
            gp.right_joystick_float(x_value_float=rx, y_value_float=ry)

        # 3. 更新扳机 (0.0 ~ 1.0)
        if "lt" in data:
            lt = max(0.0, min(1.0, float(data.get("lt", 0.0))))
            gp.left_trigger_float(value_float=lt)

        if "rt" in data:
            rt = max(0.0, min(1.0, float(data.get("rt", 0.0))))
            gp.right_trigger_float(value_float=rt)

        gp.update()

    def reset(self):
        self.pressed_buttons.clear()
        if self.gamepad is not None:
            self.gamepad.reset()
            self.gamepad.update()


def serve_static_http(connection, request):
    """在同一个端口上同时提供 HTTP 网页和 WebSocket 服务。"""
    upgrade = request.headers.get("Upgrade", "")
    if upgrade.lower() == "websocket":
        return None  # 放行给 WebSocket 握手

    raw_path = request.path.split("?", 1)[0]
    if raw_path in ("", "/"):
        rel_path = "index.html"
    else:
        rel_path = raw_path.lstrip("/")

    target = (WEB_DIR / rel_path).resolve()
    if not str(target).startswith(str(WEB_DIR.resolve())) or not target.is_file():
        return Response(
            HTTPStatus.NOT_FOUND,
            "Not Found",
            Headers({"Content-Type": "text/plain; charset=utf-8"}),
            b"404 Not Found",
        )

    mime_type, _ = mimetypes.guess_type(str(target))
    if not mime_type:
        mime_type = "application/octet-stream"
    if mime_type.startswith("text/") or mime_type in ("application/javascript", "application/json"):
        mime_type = f"{mime_type}; charset=utf-8"

    body = target.read_bytes()
    return Response(
        HTTPStatus.OK,
        "OK",
        Headers({
            "Content-Type": mime_type,
            "Cache-Control": "no-store",
            "Content-Length": str(len(body)),
        }),
        body,
    )


async def main():
    loop = asyncio.get_running_loop()
    bridge = VirtualGamepadBridge(loop)

    async def ws_handler(websocket):
        peer = websocket.remote_address
        bridge.clients.add(websocket)
        print(f"[连接] 手机已连接: {peer} (当前在线: {len(bridge.clients)})")

        await websocket.send(json.dumps({
            "type": "hello",
            "dry_run": bridge.dry_run,
            "server_time": time.time(),
        }))

        try:
            async for message in websocket:
                try:
                    data = json.loads(message)
                except json.JSONDecodeError:
                    continue

                msg_type = data.get("type")
                if msg_type == "state":
                    bridge.apply_state(data)
                elif msg_type == "ping":
                    await websocket.send(json.dumps({
                        "type": "pong",
                        "t": data.get("t", 0),
                    }))
                elif msg_type == "reset":
                    bridge.reset()
        except websockets.ConnectionClosed:
            pass
        finally:
            bridge.clients.discard(websocket)
            if not bridge.clients:
                bridge.reset()
            print(f"[断开] 手机已断开: {peer} (已自动复位所有按键)")

    lan_ip = get_lan_ip()
    print("=" * 56)
    print("  Phone Gamepad 虚拟手柄服务端已启动")
    print("=" * 56)
    print(f"  USB 有线连接地址（推荐）: http://localhost:{PORT}")
    print(f"  Wi-Fi 局域网备用地址    : http://{lan_ip}:{PORT}")
    print("  按 Ctrl+C 退出服务")
    print("=" * 56)

    async with websockets.serve(
        ws_handler,
        HOST,
        PORT,
        process_request=serve_static_http,
        ping_interval=15,
        ping_timeout=10,
        max_size=65536,
    ):
        await asyncio.Future()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n[退出] 虚拟手柄服务已关闭。")
