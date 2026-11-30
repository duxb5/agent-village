param(
    [int]$Port = 18090,
    [switch]$OpenBrowser
)

# Thin Windows wrapper around village.py (D4): starts Agent Village in the background without a window,
# reuses a running instance, and moves to the next port if another program holds this one.
$ErrorActionPreference = "SilentlyContinue"
$projectDir = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $projectDir "village.py"

if (Get-Command py -ErrorAction SilentlyContinue) {
    $exe = "py"; $prefix = @("-3")
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
    $exe = "python"; $prefix = @()
} else {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show("Agent Village needs Python 3.11 or newer.`nInstall it from https://www.python.org/downloads/ and try again.", "Agent Village") | Out-Null
    exit 1
}

$arguments = $prefix + @($launcher, "start", "--port", "$Port")
if (-not $OpenBrowser) { $arguments += "--no-browser" }
& $exe @arguments
