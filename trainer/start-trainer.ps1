#Requires -Version 7.0
<#
.SYNOPSIS
    Starts the Sumica LoRA trainer sidecar on Windows with one command.

.DESCRIPTION
    Creates the sidecar venv (trainer\.venv-win) and installs trainer\requirements.txt
    on first run, checks that trainer\.env exists, then runs `python -m trainer.app`
    from the repository root (required because trainer/app.py imports trainer.core).

.PARAMETER Install
    Re-run `pip install -r trainer\requirements.txt` even when the venv already exists.

.EXAMPLE
    pwsh -File .\trainer\start-trainer.ps1

.EXAMPLE
    pwsh -File .\trainer\start-trainer.ps1 -Install
#>
[CmdletBinding()]
param(
    [switch]$Install
)

$ErrorActionPreference = 'Stop'

$TrainerDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $TrainerDir
$VenvDir = Join-Path $TrainerDir '.venv-win'
$VenvPython = Join-Path $VenvDir 'Scripts\python.exe'
$Requirements = Join-Path $TrainerDir 'requirements.txt'
$EnvFile = Join-Path $TrainerDir '.env'
$EnvExample = Join-Path $TrainerDir '.env.example'

function Invoke-Checked {
    param([string]$Exe, [string[]]$Arguments)
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed (exit $LASTEXITCODE): $Exe $($Arguments -join ' ')"
    }
}

# 1. trainer\.env must exist; seed it from the example so the user only has to edit paths.
if (-not (Test-Path $EnvFile)) {
    Copy-Item $EnvExample $EnvFile
    Write-Host "Created $EnvFile from .env.example." -ForegroundColor Yellow
    Write-Host 'Edit SD_SCRIPTS_DIR / SD_MODELS_DIR / SD_LORA_OUTPUT_DIR / TRAINER_WORK_DIR, then run this script again.' -ForegroundColor Yellow
    exit 1
}

# 2. Create the sidecar venv on first run (needs a system Python on PATH).
$freshVenv = $false
if (-not (Test-Path $VenvPython)) {
    $systemPython = Get-Command python -ErrorAction SilentlyContinue
    if (-not $systemPython) {
        throw 'python was not found on PATH. Install Python 3.10+ (or create trainer\.venv-win manually) and retry.'
    }
    Write-Host "Creating venv at $VenvDir ..." -ForegroundColor Cyan
    Invoke-Checked $systemPython.Source @('-m', 'venv', $VenvDir)
    $freshVenv = $true
}

# 3. Install the sidecar dependencies on first run or when -Install is given.
if ($freshVenv -or $Install) {
    Write-Host 'Installing trainer dependencies ...' -ForegroundColor Cyan
    Invoke-Checked $VenvPython @('-m', 'pip', 'install', '--upgrade', 'pip')
    Invoke-Checked $VenvPython @('-m', 'pip', 'install', '-r', $Requirements)
}

# 4. Run the sidecar from the repository root so `trainer.core` resolves.
Write-Host "Starting LoRA trainer (repo root: $RepoRoot). Press Ctrl+C to stop." -ForegroundColor Green
Push-Location $RepoRoot
try {
    & $VenvPython -m trainer.app
    $code = $LASTEXITCODE
}
finally {
    Pop-Location
}
exit $code
