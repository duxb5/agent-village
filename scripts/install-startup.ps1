param(
    [switch]$Uninstall
)

$projectDir = Split-Path -Parent $PSScriptRoot
$startupDir = [Environment]::GetFolderPath("Startup")
$lnkPath = Join-Path $startupDir "Agent Village.lnk"

if ($Uninstall) {
    if (Test-Path $lnkPath) {
        Remove-Item -Force $lnkPath
        Write-Host "Removed startup shortcut: $lnkPath"
    } else {
        Write-Host "Startup shortcut not found."
    }
    exit 0
}

$targetVbs = Join-Path $projectDir "scripts\start-village.vbs"
$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($lnkPath)
$shortcut.TargetPath = "wscript.exe"
$shortcut.Arguments = "`"$targetVbs`""
$shortcut.WorkingDirectory = $projectDir
$shortcut.Description = "Start Agent Village local visualization server (127.0.0.1:18090)"
$shortcut.Save()
Write-Host "Registered startup shortcut: $lnkPath"
