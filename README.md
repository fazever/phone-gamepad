# Phone Gamepad

将任意智能手机变成 Windows PC 的原生 **Xbox 360 虚拟游戏手柄** —— **手机无需安装 App**，浏览器打开即用，支持 **Android USB 有线低延迟直连（ADB 端口转发）** 与 **Wi-Fi 局域网连接**。

## 特性

- **零手机 App 安装**：手机端纯 HTML5 单文件实现，支持多点触控、全屏、屏幕常亮与按键/游戏震动回传。
- **原生 Xbox 360 手柄模拟**：基于 Windows `ViGEmBus` + `vgamepad`，Steam、Epic、Xbox Game Pass、独立游戏与模拟器开箱即认。
- **USB 有线超低延迟**：Android 手机连接数据线后，启动脚本自动配置 `adb reverse tcp:8765 tcp:8765` 并自动打开手柄页面，延迟低至 `1~3 ms`。
- **双布局自由切换**：
  - **标准模式 (Xbox)**：双模拟摇杆 + 十字键 + ABXY + LB/RB/LT/RT + L3/R3 + View/Menu，适配各类 3D/动作/RPG 游戏。
  - **精简模式 (2D)**：隐藏右摇杆与 L3/R3、放大主按键，支持滑动式十字键，适合 2D 平台跳跃、格斗与复古模拟器游戏。
- **断线自动复位**：手机切后台或断开连接时自动释放所有按键与摇杆，防止角色卡方向。

## 架构概览

```text
手机浏览器 (web/index.html)
    │  WebSocket (USB adb reverse 或 局域网 Wi-Fi, 端口 8765)
    ▼
PC 服务端 (server.py: 单端口同时承载 HTTP 页面 + WebSocket)
    │  vgamepad -> ViGEmBus 驱动
    ▼
Windows 原生 Xbox 360 虚拟手柄 (XInput) -> 任意 PC 手柄游戏
```

## 快速开始（Windows）

### 1. 环境准备

1. 安装 **Python 3.10+**。
2. 安装 **ViGEmBus** 虚拟手柄驱动（[官方 Releases](https://github.com/nefarius/ViGEmBus/releases)）。
3. （推荐，用于 Android USB 有线直连）安装 **Android Platform Tools (ADB)**：
   ```powershell
   winget install --id Google.PlatformTools --exact
   ```

### 2. 安装 Python 依赖

```powershell
git clone https://github.com/fazever/phone-gamepad.git
cd phone-gamepad
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
```

### 3. 启动并连接

1. **Android USB 有线连接（推荐）**：
   - 手机开启「开发者选项 → USB 调试」，用数据线连上电脑并点「允许」。
   - 双击 `启动手机手柄.bat`（或运行 `.\start.ps1`），脚本会自动建立 `adb reverse` 端口转发并在手机上打开 `http://localhost:8765`。
2. **Wi-Fi 局域网连接（Android / iPhone 通用）**：
   - 手机与电脑连在同一个 Wi-Fi 下，手机浏览器打开终端显示的 `http://<电脑局域网IP>:8765` 即可。

## 目录结构

```text
phone-gamepad/
├── server.py            # PC 端 HTTP + WebSocket 服务与虚拟手柄桥接
├── web/
│   └── index.html       # 手机端响应式多点触控虚拟手柄界面
├── start.ps1            # 自动检测 ADB、配置 USB 转发并启动服务
├── 启动手机手柄.bat     # Windows 一键双击启动入口
├── requirements.txt     # Python 依赖
└── LICENSE              # MIT 许可证
```

## License

[MIT](LICENSE)
