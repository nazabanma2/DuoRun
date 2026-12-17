param([switch]$Desktop)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$server = Join-Path $root 'app\server\server.js'
$logDir = Join-Path $env:LOCALAPPDATA 'DuoRun'
$log = Join-Path $logDir 'startup.log'
function Show-LaunchFailure([string]$Message) {
    # Log only fixed diagnostics. Never redirect server output or the local URL.
    try {
        [IO.Directory]::CreateDirectory($logDir) | Out-Null
        [IO.File]::AppendAllText($log, [DateTime]::Now.ToString('s') + ' ' + $Message + [Environment]::NewLine)
        $Message += [Environment]::NewLine + "日志：$log"
    } catch { $Message += [Environment]::NewLine + "无法写入日志：$log" }
    $Message += [Environment]::NewLine + '请从项目根目录运行 Start.cmd 排障。'
    if ($Desktop -and !$env:DUORUN_NO_OPEN) {
        (New-Object -ComObject WScript.Shell).Popup($Message, 0, 'DuoRun', 16) | Out-Null
    } else { [Console]::Error.WriteLine($Message) }
}
function Start-Tray {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $icon = [Drawing.Icon]::new((Join-Path $root 'app\ui\DuoRun.ico'))
    $tray = [Windows.Forms.NotifyIcon]::new()
    $menu = [Windows.Forms.ContextMenuStrip]::new()
    $timer = [Windows.Forms.Timer]::new()
    $child = [Diagnostics.Process]::new()
    try {
        $child.StartInfo.FileName = $node
        $child.StartInfo.Arguments = '"'+$server+'" --desktop'
        $child.StartInfo.WorkingDirectory = $root
        $child.StartInfo.UseShellExecute = $false
        $child.StartInfo.CreateNoWindow = $true
        $child.StartInfo.RedirectStandardInput = $true
        $tray.Icon = $icon
        $tray.Text = 'DuoRun'
        $tray.ContextMenuStrip = $menu
        $open = { if (!$child.HasExited) { $child.StandardInput.WriteLine('open') } }
        $tray.add_DoubleClick($open)
        $menu.Items.Add('打开 DuoRun').add_Click($open)
        $menu.Items.Add('退出 DuoRun').add_Click({
            if (!$child.HasExited) {
                $child.StandardInput.WriteLine('exit')
                if (!$child.WaitForExit(1800)) {
                    $tray.ShowBalloonTip(3000,'DuoRun','任务仍在运行，请等任务结束或暂停后再退出。','Info')
                }
            }
        })
        $timer.Interval = 400
        $timer.add_Tick({ if ($child.HasExited) { [Windows.Forms.Application]::ExitThread() } })
        [void]$child.Start()
        if (!$child.WaitForExit(450)) {
            $tray.Visible = $true
            $timer.Start()
            [Windows.Forms.Application]::Run()
        }
        return $child.ExitCode
    } finally {
        $timer.Dispose()
        $tray.Visible = $false
        $tray.Dispose()
        $menu.Dispose()
        $icon.Dispose()
        $child.Dispose()
    }
}
try {
    $failure = '需要 Node.js 18 或更高版本，请安装 Windows LTS 版并重新启动。'
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $version = & $node -p 'process.versions.node'
    if ($LASTEXITCODE -ne 0 -or ([version]$version).Major -lt 18) { throw 'node' }
    $failure = '本机服务启动失败，请检查项目文件、目录权限和回环网络。'
    if ($Desktop) {
        $rc = Start-Tray
    } else {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        & $node $server
        $rc = $LASTEXITCODE
    }
    if ($rc -eq 0 -or $rc -eq -1073741510) { exit 0 }
    if ($rc -eq 2) { $failure = '无法确认已运行的 DuoRun。请检查旧版窗口、离线模式或队列占用。' }
    if ($rc -eq 3) { $failure = '无法打开默认浏览器，请检查 Windows 默认应用设置。' }
} catch {}
Show-LaunchFailure $failure
exit 1
