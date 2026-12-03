import argparse
import asyncio
import ipaddress
import json
import math
import mimetypes
import secrets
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
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
INPUT_TIMEOUT = 2.0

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


BENCHMARK_NET = ipaddress.ip_network("198.18.0.0/15")
IPHONE_HOTSPOT_NET = ipaddress.ip_network("172.20.10.0/28")


def _ip_priority(ip_str: str) -> tuple[int, str]:
    addr = ipaddress.ip_address(ip_str)
    if addr in BENCHMARK_NET:
        return (9, ip_str)
    if ip_str.startswith("192.168."):
        return (0, ip_str)
    if addr in IPHONE_HOTSPOT_NET or ip_str.startswith("10."):
        return (1, ip_str)
    if addr.is_private:
        return (2, ip_str)
    return (3, ip_str)


def get_lan_ips() -> list[str]:
    candidates: set[str] = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            candidates.add(info[4][0])
    except OSError:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            candidates.add(s.getsockname()[0])
    except OSError:
        pass

    valid = []
    for ip_str in candidates:
        try:
            addr = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if addr.is_loopback or addr.is_link_local or addr.is_multicast or addr.is_unspecified:
            continue
        valid.append(ip_str)

    if not valid:
        return ["127.0.0.1"]
    valid.sort(key=_ip_priority)
    return valid


def get_lan_ip() -> str:
    return get_lan_ips()[0]


class VirtualGamepadBridge:
    def __init__(self, loop: asyncio.AbstractEventLoop):
        self.loop = loop
        self.controller = None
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
        payload = json.dumps({
            "type": "rumble",
            "large": int(large_motor),
            "small": int(small_motor),
        })
        self.loop.call_soon_threadsafe(self._send_rumble, payload)

    def _send_rumble(self, payload: str):
        if self.controller is not None:
            asyncio.create_task(self._safe_send(self.controller, payload))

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
    if request.headers.get("Upgrade", "").lower() == "websocket":
        if request.path == "/ws":
            return None
        return connection.respond(HTTPStatus.NOT_FOUND, "Not Found")

    raw_path = request.path.split("?", 1)[0]
    if raw_path in ("", "/"):
        rel_path = "index.html"
    else:
        rel_path = raw_path.lstrip("/")

    root = WEB_DIR.resolve()
    try:
        target = (root / rel_path).resolve()
        inside = target.is_relative_to(root) and target.is_file()
    except (OSError, RuntimeError, ValueError):
        inside = False
    if not inside:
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


def read_object(message):
    if not isinstance(message, str):
        return {}
    try:
        data = json.loads(message)
    except (ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def valid_json_state(data):
    for axis in ("lx", "ly", "rx", "ry", "lt", "rt"):
        if axis in data:
            value = data[axis]
            try:
                if type(value) not in (int, float) or not math.isfinite(value):
                    return False
            except OverflowError:
                return False
    buttons = data.get("buttons", {})
    return isinstance(buttons, dict) and all(type(value) is bool for value in buttons.values())


async def run_server(host: str, port: int):
    loop = asyncio.get_running_loop()
    bridge = VirtualGamepadBridge(loop)
    local_origins = {f"http://{name}:{port}" for name in ("localhost", "127.0.0.1")}
    lan_hosts = get_lan_ips() if host == "0.0.0.0" else [host]
    lan_host = lan_hosts[0]
    pairing_code = secrets.token_hex(4) if host not in ("localhost", "127.0.0.1") else None
    origins = local_origins | ({f"http://{h}:{port}" for h in lan_hosts} if pairing_code else set())

    async def ws_handler(websocket):
        peer = websocket.remote_address
        if bridge.controller is not None:
            await websocket.close(4009, "Controller in use")
            return

        local = peer[0] == "127.0.0.1" and websocket.request.headers.get("Origin") in local_origins
        try:
            if not local:
                if pairing_code is None:
                    await websocket.close(4003, "Pairing required")
                    return
                await websocket.send(json.dumps({"type": "pair"}))
                try:
                    message = await asyncio.wait_for(websocket.recv(), timeout=30)
                except asyncio.TimeoutError:
                    await websocket.close(4003, "Pairing timed out")
                    return
                data = read_object(message)
                code = data.get("code")
                if (data.get("type") != "pair" or not isinstance(code, str)
                        or not code.isascii() or not secrets.compare_digest(code.lower(), pairing_code)):
                    await websocket.close(4003, "Pairing failed")
                    return

            if bridge.controller is not None:
                await websocket.close(4009, "Controller in use")
                return
            bridge.controller = websocket
            bridge.reset()
            print(f"[连接] 手机已连接: {peer}")

            await websocket.send(json.dumps({
                "type": "hello",
                "dry_run": bridge.dry_run,
                "protocol": "binary-v1",
                "server_time": time.time(),
            }))

            deadline = loop.time() + INPUT_TIMEOUT
            needs_reset = False
            while True:
                try:
                    if needs_reset:
                        message = await asyncio.wait_for(websocket.recv(), timeout=max(0, deadline - loop.time()))
                    else:
                        message = await websocket.recv()
                except asyncio.TimeoutError:
                    bridge.reset()
                    needs_reset = False
                    continue

                if isinstance(message, bytes):
                    if len(message) == BINARY_FRAME_STRUCT.size:
                        bridge.apply_binary_frame(message)
                        deadline = loop.time() + INPUT_TIMEOUT
                        needs_reset = True
                    continue

                data = read_object(message)
                msg_type = data.get("type")
                if msg_type == "state" and valid_json_state(data):
                    bridge.apply_json_state(data)
                    deadline = loop.time() + INPUT_TIMEOUT
                    needs_reset = True
                elif msg_type == "ping":
                    await websocket.send(json.dumps({"type": "pong", "t": data.get("t", 0)}))
                elif msg_type == "reset":
                    bridge.reset()
                    needs_reset = False
        except websockets.ConnectionClosed:
            pass
        finally:
            if bridge.controller is websocket:
                bridge.controller = None
                bridge.reset()
                print(f"[断开] 手机已断开: {peer}（已将手柄归零）")

    async with websockets.serve(
        ws_handler,
        host,
        port,
        process_request=serve_static_http,
        origins=origins,
        ping_interval=15,
        ping_timeout=10,
        max_size=4096,
    ):
        print("=" * 56)
        print("  Phone Gamepad 虚拟手柄服务端 (Binary v1)")
        if host in ("localhost", "127.0.0.1", "0.0.0.0"):
            print(f"  USB: http://localhost:{port}")
        if pairing_code:
            print(f"  Wi-Fi: http://{lan_host}:{port}")
            print(f"  Wi-Fi 配对码: {pairing_code}")
        print("  按 Ctrl+C 退出服务")
        print("=" * 56, flush=True)
        await asyncio.Future()


def main():
    parser = argparse.ArgumentParser(description="Phone Gamepad PC Virtual Xbox 360 Server")
    parser.add_argument("--host", default=DEFAULT_HOST, help="监听地址（默认 127.0.0.1，仅 USB 或本机）")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="监听端口 (默认 8765)")
    args = parser.parse_args()

    try:
        asyncio.run(run_server(args.host, args.port))
    except KeyboardInterrupt:
        print("\n[退出] 虚拟手柄服务已关闭。")


if __name__ == "__main__":
    main()
