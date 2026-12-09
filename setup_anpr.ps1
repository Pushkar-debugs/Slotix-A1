# Slotix AI - local ANPR worker setup (Windows PowerShell)
#
# Creates a Python virtual environment, installs fast-alpr + OpenCV, writes the
# shared worker token to .env when it is missing, and starts the worker.
#
# Run from the project root:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_anpr.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_anpr.ps1 -Run

param(
  [switch]$Run,
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

function Find-Python {
  $paths = @()
  # A fresh install is often missing from PATH until a new terminal is opened.
  $paths += Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python*\python.exe') -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }
  $paths += Get-ChildItem -Path 'C:\Python3*\python.exe' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }
  $paths += @('python', 'python3', 'py')
  foreach ($candidate in $paths) {
    try {
      $version = & $candidate --version 2>&1
      if ($LASTEXITCODE -eq 0 -and $version -match 'Python 3') {
        return $candidate
      }
    } catch {
      continue
    }
  }
  return $null
}

$python = Find-Python
if (-not $python) {
  Write-Host 'Python 3 was not found.' -ForegroundColor Yellow
  Write-Host 'Install it first, then run this script again:'
  Write-Host '  winget install --id Python.Python.3.12 -e'
  exit 1
}

Write-Host "Using $python ($(& $python --version 2>&1))"

$venv = Join-Path $root '.venv'
if (-not (Test-Path $venv)) {
  Write-Host 'Creating .venv ...'
  & $python -m venv $venv
}

$venvPython = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Path $venvPython)) {
  throw "Virtual environment python not found at $venvPython"
}

if (-not $SkipInstall) {
  Write-Host 'Installing Python dependencies (fast-alpr, opencv-python-headless, numpy, requests) ...'
  & $venvPython -m pip install --upgrade pip
  & $venvPython -m pip install -r (Join-Path $root 'anpr_worker\requirements.txt')
}

# Shared token between the server and the worker.
$envPath = Join-Path $root '.env'
$envText = if (Test-Path $envPath) { Get-Content $envPath -Raw } else { '' }
if ($envText -notmatch '(?m)^ANPR_WORKER_TOKEN=') {
  $token = -join ((48..57) + (97..102) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
  Add-Content -Path $envPath -Value "`nANPR_WORKER_TOKEN=$token"
  Write-Host 'Wrote ANPR_WORKER_TOKEN to .env (value not shown).'
} else {
  Write-Host 'ANPR_WORKER_TOKEN already present in .env.'
}
# The Python worker replaces the in-process Node scanner, so turn that one off.
if ($envText -match '(?m)^ANPR_WORKER_ENABLED=') {
  $envText = [System.IO.File]::ReadAllText($envPath) -replace '(?m)^ANPR_WORKER_ENABLED=.*$', 'ANPR_WORKER_ENABLED=true'
  [System.IO.File]::WriteAllText($envPath, $envText)
  Write-Host 'Set ANPR_WORKER_ENABLED=true in .env.'
} else {
  Add-Content -Path $envPath -Value 'ANPR_WORKER_ENABLED=true'
  Write-Host 'Wrote ANPR_WORKER_ENABLED=true to .env (the Node scanner stays off).'
}

# Load .env values into this session for the worker process.
Get-Content $envPath | ForEach-Object {
  if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
    $name = $matches[1]
    $value = $matches[2].Trim()
    if ($value -and -not [Environment]::GetEnvironmentVariable($name, 'Process')) {
      [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
  }
}

Write-Host ''
Write-Host 'Setup complete.'
Write-Host 'Start the web server in one terminal:  npm run dev'
Write-Host 'Start the worker in another terminal:   .\.venv\Scripts\python.exe anpr_worker\anpr_worker.py'

if ($Run) {
  Write-Host 'Starting the ANPR worker ...'
  & $venvPython (Join-Path $root 'anpr_worker\anpr_worker.py')
}
