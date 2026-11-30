param(
    [int]$Port = 18090
)

# Thin Windows wrapper around village.py (D4). It only stops the process recorded at start, and only if
# that port really answers as Agent Village; other programs on the port are never touched.
$ErrorActionPreference = "SilentlyContinue"
$projectDir = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $projectDir "village.py"

if (Get-Command py -ErrorAction SilentlyContinue) {
    & py -3 $launcher stop
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
    & python $launcher stop
}
