import argparse
import asyncio
import json
import mimetypes
import socket
import struct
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
DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 8765

# 标准 Xbox 360 按键位掩码（与前端二进制协议一一对应）
BUTTON_MAP = {
    "DPAD_UP": 0x0001,
    "DPAD_DOWN": 0x0002,
    "DPAD_LEFT": 0x0004,
    "DPAD_RIGHT": 0x0008,
    "START": 0x0010,
    "BACK": 0x0020,
    "LS": 0x0040,
    "RS": 0x0080,
    "LB": 0x0100,
    "RB": 0x0200,
    "GUIDE": 0x0400,
    "A": 0x1000,
    "B": 0x2000,
    "X": 0x4000,
    "Y": 0x8000,
}

# 14 字节紧凑二进制帧格式（小端序）:
#   uint16 buttons_mask (2B)
#   int16  lx, ly, rx, ry (-32767..32767) (8B)
#   uint8  lt, rt (0..255) (2B)
#   uint16 seq (保留/扩展) (2B)
BINARY_FRAME_STRUCT = struct.Struct("<HhhhhBBH")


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
        self.current_mask: int = 0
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

    def _apply_button_mask(self, new_mask: int):
        changed = self.current_mask ^ new_mask
        if not changed:
            return
        gp = self.gamepad
        for code in BUTTON_MAP.values():
            if changed & code:
                if new_mask & code:
                    gp.press_button(button=code)
                else:
                    gp.release_button(button=code)
        self.current_mask = new_mask

    def apply_binary_frame(self, payload: bytes):
        """处理 14 字节超低延迟二进制控制帧。"""
        if self.dry_run or self.gamepad is None:
            return
        if len(payload) != BINARY_FRAME_STRUCT.size:
            return

        mask, lx, ly, rx, ry, lt, rt, _seq = BINARY_FRAME_STRUCT.unpack(payload)
        gp = self.gamepad
        self._apply_button_mask(mask)
        gp.left_joystick(x_value=lx, y_value=ly)
        gp.right_joystick(x_value=rx, y_value=ry)
        gp.left_trigger(value=lt)
        gp.right_trigger(value=rt)
        gp.update()

    def apply_json_state(self, data: dict):
        """兼容 JSON 控制帧。"""
        if self.dry_run or self.gamepad is None:
            return

        gp = self.gamepad
        buttons = data.get("buttons")
        if isinstance(buttons, dict):
            new_mask = self.current_mask
            for name, pressed in buttons.items():
                code = BUTTON_MAP.get(name)
                if code is None:
                    continue
                if pressed:
                    new_mask |= code
                else:
                    new_mask &= ~code
            self._apply_button_mask(new_mask)

        if "lx" in data or "ly" in data:
            lx = max(-1.0, min(1.0, float(data.get("lx", 0.0))))
            ly = max(-1.0, min(1.0, float(data.get("ly", 0.0))))
            gp.left_joystick_float(x_value_float=lx, y_value_float=ly)

        if "rx" in data or "ry" in data:
            rx = max(-1.0, min(1.0, float(data.get("rx", 0.0))))
            ry = max(-1.0, min(1.0, float(data.get("ry", 0.0))))
            gp.right_joystick_float(x_value_float=rx, y_value_float=ry)

        if "lt" in data:
            lt = max(0.0, min(1.0, float(data.get("lt", 0.0))))
            gp.left_trigger_float(value_float=lt)

        if "rt" in data:
            rt = max(0.0, min(1.0, float(data.get("rt", 0.0))))
            gp.right_trigger_float(value_float=rt)

        gp.update()

    def reset(self):
        self.current_mask = 0
        if self.gamepad is not None:
            self.gamepad.reset()
            self.gamepad.update()


def serve_static_http(connection, request):
    """在同一个端口上同时提供 HTTP 网页和 WebSocket 服务。"""
    upgrade = request.headers.get("Upgrade", "")
    if upgrade.lower() == "websocket":
        return None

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


async def run_server(host: str, port: int):
    loop = asyncio.get_running_loop()
    bridge = VirtualGamepadBridge(loop)

    async def ws_handler(websocket):
        peer = websocket.remote_address
        bridge.clients.add(websocket)
        print(f"[连接] 手机已连接: {peer} (当前在线: {len(bridge.clients)})")

        await websocket.send(json.dumps({
            "type": "hello",
            "dry_run": bridge.dry_run,
            "protocol": "binary-v1",
            "server_time": time.time(),
        }))

        try:
            async for message in websocket:
                if isinstance(message, (bytes, bytearray)):
                    bridge.apply_binary_frame(message)
                    continue

                try:
                    data = json.loads(message)
                except json.JSONDecodeError:
                    continue

                msg_type = data.get("type")
                if msg_type == "state":
                    bridge.apply_json_state(data)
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
    print("  Phone Gamepad 虚拟手柄服务端已启动 (Binary v1)")
    print("=" * 56)
    print(f"  USB 有线连接地址（推荐）: http://localhost:{port}")
    print(f"  Wi-Fi 局域网备用地址    : http://{lan_ip}:{port}")
    print("  按 Ctrl+C 退出服务")
    print("=" * 56)

    async with websockets.serve(
        ws_handler,
        host,
        port,
        process_request=serve_static_http,
        ping_interval=15,
        ping_timeout=10,
        max_size=65536,
    ):
        await asyncio.Future()


def main():
    parser = argparse.ArgumentParser(description="Phone Gamepad PC Virtual Xbox 360 Server")
    parser.add_argument("--host", default=DEFAULT_HOST, help="监听地址 (默认 0.0.0.0)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="监听端口 (默认 8765)")
    args = parser.parse_args()

    try:
        asyncio.run(run_server(args.host, args.port))
    except KeyboardInterrupt:
        print("\n[退出] 虚拟手柄服务已关闭。")


if __name__ == "__main__":
    main()
