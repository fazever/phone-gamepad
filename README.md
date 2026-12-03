# Phone Gamepad

将任意智能手机变成 Windows PC 的原生 **Xbox 360 虚拟游戏手柄** —— **手机无需安装 App**，浏览器打开即用，支持 **Android USB 有线低延迟直连（ADB 端口转发）** 与 **Wi-Fi 局域网连接**。

## 特性

- **零手机 App 安装**：纯 HTML5 / CSS / JS 实现，无外部 CDN 依赖，离线可用，支持多点触控、全屏、屏幕常亮与按键/游戏震动回传。
- **14 字节紧凑二进制协议**：采用定长 `ArrayBuffer`（`<HhhhhBBH`）+ 变更脏检查合并发送，高频摇杆、线性扳机与陀螺仪上报几乎零 GC 抖动。
- **原生 Xbox 360 手柄模拟**：基于 Windows `ViGEmBus` + `vgamepad`，Steam、Epic、Xbox Game Pass、独立游戏与模拟器开箱即认。
- **USB 有线超低延迟**：Android 手机连接数据线后，启动脚本自动配置 `adb reverse tcp:8765 tcp:8765` 并自动打开手柄页面，延迟低至 `1~3 ms`。
- **可视化自定义拖拽布局**：
  - 点击顶栏「布局」即可拖动任意控件位置、调节缩放（`0.6x ~ 1.6x`）与透明度，持久化保存到本地。
  - 内置 3 套可独立定制与重置的预设：**标准 Xbox**、**2D 精简**、**赛车/体感**。
- **高级操控增强（全部按需开启，未开启零开销）**：
  - **浮动左摇杆**：手指落点即为圆心，松手自动复位，盲操不偏移。
  - **滑动条式压感扳机 (LT / RT)**：可一键切换为线性滑动条，输出 `0% ~ 100%` 连续油门/刹车/蓄力。
  - **自定义宏按键与连发 (Turbo)**：支持任意多键组合（`A/B/X/Y/LB/RB/LT/RT/L3/R3`）与可调频率（`4 ~ 25 Hz`）自动连发，宏按键同样支持自由拖拽布局。
  - **陀螺仪体感**：可选映射到左摇杆（赛车转向）或右摇杆（视角/瞄准微调），支持灵敏度调节、轴反转与一键归零校准。
- **断线自动复位**：手机切后台或断开连接时自动释放所有按键与摇杆，防止角色卡方向。

## 与同类方案对比

| 维度 | 商业 App (`DroidJoy` 等) | 开源原生 App (`VirtualGamePad` 等) | 开源网页版 (`VGamepadWeb` 等) | **Phone Gamepad（本项目）** |
| :--- | :---: | :---: | :---: | :---: |
| 手机免装 App | 否 | 否 | 是 | **是（纯原生 HTML5，断网可用）** |
| 免费开源无广告 | 否 | 是 | 是 | **是（MIT 开源）** |
| Android USB 有线直连 | 需手动配置 | 支持 | 无内置 | **一键自动 `adb reverse` + 自动弹窗** |
| 传输协议 | 私有 | 自定义 | JSON / WebRTC | **14 字节定长二进制帧 + 脏检查合并** |
| 可视化拖拽布局 + 预设 | 部分付费 | 基础 | 基础 | **完整支持 + 3 套独立预设** |
| 浮动摇杆 / 滑动压感扳机 | 部分支持 | 有限 | 无 | **按需开启（未开启零开销）** |
| 组合宏 / 连发 + 陀螺仪 | 部分付费 | 部分支持 | 无 | **完整支持（RefCount 防按键冲突）** |

## 架构概览

```text
手机浏览器 (web/index.html + style.css + app.js)
    │  WebSocket 14-byte Binary Frame (USB adb reverse 或 Wi-Fi, 端口 8765)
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
   - 运行 `powershell -ExecutionPolicy Bypass -File .\start.ps1 -Wifi`，手机和电脑连接同一个可信 Wi-Fi，在手机浏览器打开终端显示的地址，输入配对码。
   - 默认启动仅监听电脑本机，Android USB 可继续通过 `adb reverse` 连接。一个服务实例同一时间只接受一个手柄页面。

## 目录结构

```text
phone-gamepad/
├── server.py            # PC 端 HTTP + WebSocket (Binary v1) 服务与虚拟手柄桥接
├── web/
│   ├── index.html       # 手机端手柄页面与设置抽屉
│   ├── style.css        # 响应式暗色 HUD 与压感扳机/编辑器样式
│   └── app.js           # 二进制协议、布局编辑器、浮动摇杆、宏/连发与陀螺仪
├── start.ps1            # 自动检测 ADB、配置 USB 转发并启动服务
├── 启动手机手柄.bat     # Windows 一键双击启动入口
├── requirements.txt     # Python 依赖
└── LICENSE              # MIT 许可证
```

## License

[MIT](LICENSE)
