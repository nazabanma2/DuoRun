param([string]$Destination = [Environment]::GetFolderPath('DesktopDirectory'))
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $PSScriptRoot 'launch.ps1'
$icon = Join-Path $root 'app\ui\DuoRun.ico'
$link = Join-Path $Destination 'DuoRun.lnk'
$target = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
foreach ($file in @($launcher,$icon,$target)) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "文件缺失：$file" }
}
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($link)
if (Test-Path -LiteralPath $link) {
    if (((Get-Item -LiteralPath $link -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $shortcut.Description -ne 'DuoRun Desktop Launcher' -or $shortcut.TargetPath -ne $target) {
        throw '已存在其他同名快捷方式，请先重命名。'
    }
}
$shortcut.TargetPath = $target
$shortcut.Arguments = '-NoProfile -NonInteractive -STA -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $launcher + '" -Desktop'
$shortcut.WorkingDirectory = $root
$shortcut.IconLocation = "$icon,0"
$shortcut.Description = 'DuoRun Desktop Launcher'
$shortcut.WindowStyle = 7
$shortcut.Save()
