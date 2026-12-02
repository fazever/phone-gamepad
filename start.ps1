$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Join-Path $Root ".venv\Scripts\python.exe"
$Server = Join-Path $Root "server.py"
$Port = 8765

function Find-Adb {
    $cmd = Get-Command adb -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $wingetLinks = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\adb.exe"
    if (Test-Path $wingetLinks) { return $wingetLinks }
    $pkgAdb = Get-ChildItem (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages") -Recurse -Filter "adb.exe" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
    if ($pkgAdb) { return $pkgAdb }
    return $null
}

$Adb = Find-Adb

Write-Host ""
Write-Host "========================================================" -ForegroundColor Cyan
Write-Host "  Phone Gamepad - Android USB 虚拟手柄启动器" -ForegroundColor Cyan
Write-Host "========================================================" -ForegroundColor Cyan

if ($Adb) {
    Write-Host "[ADB] 已找到: $Adb" -ForegroundColor Green
    $devices = & $Adb devices 2>$null | Select-String "\tdevice$"
    if ($devices) {
        Write-Host "[USB] 已检测到 Android 手机，正在配置 USB 端口转发..." -ForegroundColor Green
        & $Adb reverse "tcp:$Port" "tcp:$Port" | Out-Null
        Write-Host "[USB] 端口转发成功！手机浏览器可直接访问 http://localhost:$Port" -ForegroundColor Green
        & $Adb shell am start -a android.intent.action.VIEW -d "http://localhost:$Port" 2>$null | Out-Null
        Write-Host "[USB] 已尝试在手机上自动打开手柄页面。" -ForegroundColor Yellow
    } else {
        Write-Host "[提示] 暂未检测到已授权 USB 调试的手机。" -ForegroundColor Yellow
        Write-Host "       请用数据线连接手机 -> 打开「开发者选项」中的「USB 调试」-> 在手机上点「允许」。" -ForegroundColor Gray
        Write-Host "       连好后重新运行本脚本，或直接用同一 Wi-Fi 打开下方局域网地址。" -ForegroundColor Gray
    }
} else {
    Write-Host "[提示] 未找到 adb，将仅启动手柄服务（可通过 Wi-Fi 连接）。" -ForegroundColor Yellow
}

Write-Host ""
& $Python $Server
