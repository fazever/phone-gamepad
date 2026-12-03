param([switch]$Wifi)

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
$BindAddress = if ($Wifi) { "0.0.0.0" } else { "127.0.0.1" }
if (-not (Test-Path -LiteralPath $Python)) {
    throw "Required Python environment not found: $Python"
}

$usbJob = $null
try {
    if ($Adb) {
        $device = (& $Adb -d get-serialno 2>$null | Select-Object -First 1)
        $foundDevice = ($LASTEXITCODE -eq 0) -and $device
        if ($foundDevice) {
            & $Adb -s $device reverse "tcp:$Port" "tcp:$Port" | Out-Null
            if ($LASTEXITCODE -eq 0) {
                $usbJob = Start-Job -ArgumentList $Adb, $device, $Port -ScriptBlock {
                    param($AdbPath, $Device, $GamepadPort)
                    for ($attempt = 0; $attempt -lt 30; $attempt++) {
                        $client = [Net.Sockets.TcpClient]::new()
                        try {
                            $client.Connect("127.0.0.1", $GamepadPort)
                        } catch [Net.Sockets.SocketException] {
                            Start-Sleep -Milliseconds 200
                            continue
                        } finally {
                            $client.Dispose()
                        }

                        & $AdbPath -s $Device shell am start -a android.intent.action.VIEW -d "http://localhost:$GamepadPort" | Out-Null
                        if ($LASTEXITCODE -ne 0) { throw "Could not open the browser on $Device." }
                        return
                    }
                    throw "Phone Gamepad server did not start."
                }
                Write-Host "[USB] After the server starts, open http://localhost:$Port on Android if the browser does not open automatically."
            } else {
                Write-Warning "adb reverse failed. Check USB debugging authorization on Android."
            }
        } else {
            Write-Warning "Connect exactly one authorized Android USB device."
        }
    } elseif (-not $Wifi) {
        Write-Warning "ADB was not found. USB forwarding requires Android Platform Tools. Use .\start.ps1 -Wifi to enable Wi-Fi."
    }

    & $Python $Server --host $BindAddress --port $Port
} finally {
    if ($usbJob) {
        Stop-Job -Job $usbJob
        Receive-Job -Job $usbJob
        Remove-Job -Job $usbJob
    }
}
