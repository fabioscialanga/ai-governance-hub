<#
  Istanza del backend per la prova del prodotto da parte del revisore (porta 3400, database agh_rev).
  Copia del modello di tests/scripts/sec-env.ps1: solo variabili d'ambiente e comandi del README del backend.
  Non tocca 3000/3100/3200/3300 né i loro database. Stato e log nella cartella temporanea del revisore.
  Uso: powershell -ExecutionPolicy Bypass -File wizard-eval/src/revisore/rev-env.ps1 reset|start|stop|status
#>
param(
  [Parameter(Position = 0)][ValidateSet('setup', 'seed', 'start', 'stop', 'reset', 'status')][string]$Action = 'status',
  [int]$Port = 3400,
  [string]$Database = 'agh_rev',
  [string]$State = (Join-Path $env:TEMP 'agh-rev-env')
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
$backend = Join-Path $root 'backend'
New-Item -ItemType Directory -Force $State | Out-Null
$pidFile = Join-Path $State 'server.pid'
$logFile = Join-Path $State 'server.log'
$errFile = Join-Path $State 'server.err.log'
$envVars = @{
  NODE_ENV = 'development'; AUTH_MODE = 'demo'; HOST = '127.0.0.1'; PORT = "$Port"
  DATABASE_URL = "postgres://agh_app:agh_app_dev@127.0.0.1:5433/$Database"
  DATABASE_ADMIN_URL = "postgres://agh_owner:agh_owner_dev@127.0.0.1:5433/$Database"
  STORAGE_DIR = (Join-Path $State 'storage'); MAX_UPLOAD_BYTES = '26214400'
  CORS_ORIGINS = 'http://localhost:5190,http://127.0.0.1:5190'
  RATE_LIMIT_MAX = '20000'; REFERENCE_DATE = '2026-11-30'; LOG_LEVEL = 'warn'
  CATALOG_PATH = (Join-Path $root 'docs\analisi\tassonomia.json')
}
function Set-RevEnv { foreach ($k in $envVars.Keys) { Set-Item -Path "Env:$k" -Value $envVars[$k] } }
function Invoke-Setup {
  $exists = docker exec agh-postgres psql -U agh_owner -d agh -Atc "select 1 from pg_database where datname='$Database'"
  if ($exists -ne '1') { docker exec agh-postgres psql -U agh_owner -d agh -c "CREATE DATABASE $Database OWNER agh_owner" | Out-Null }
  docker exec agh-postgres psql -U agh_owner -d agh -c "GRANT CONNECT ON DATABASE $Database TO agh_app" | Out-Null
}
function Invoke-Seed { Invoke-Setup; Set-RevEnv; Push-Location $backend; try { npx tsx src/seed/run.ts; if ($LASTEXITCODE -ne 0) { throw "seed fallito" } } finally { Pop-Location } }
function Test-Up { try { Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$Port/api/v1/me" -TimeoutSec 2 | Out-Null; return $true } catch { return [bool]$_.Exception.Response } }
function Invoke-Start {
  if (Test-Up) { Write-Host "già attivo su $Port"; return }
  Set-RevEnv
  $tsx = Join-Path $backend 'node_modules\tsx\dist\cli.mjs'
  $p = Start-Process -FilePath 'node' -ArgumentList @("`"$tsx`"", 'src/server.ts') -WorkingDirectory $backend -RedirectStandardOutput $logFile -RedirectStandardError $errFile -WindowStyle Hidden -PassThru
  Set-Content -Path $pidFile -Value $p.Id -Encoding ascii
  for ($i = 0; $i -lt 60; $i++) { if (Test-Up) { Write-Host "backend del revisore su http://127.0.0.1:$Port (PID $($p.Id))"; return }; Start-Sleep -Milliseconds 500 }
  throw "non risponde: vedere $logFile"
}
function Invoke-Stop {
  if (-not (Test-Path $pidFile)) { Write-Host 'nessuna istanza'; return }
  $procId = [int](Get-Content $pidFile)
  Get-CimInstance Win32_Process -Filter "ParentProcessId=$procId" -ErrorAction SilentlyContinue | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force } catch {} }
  try { Stop-Process -Id $procId -Force } catch {}
  Remove-Item $pidFile -Force; Write-Host "istanza $procId fermata"
}
switch ($Action) { 'setup' { Invoke-Setup } 'seed' { Invoke-Seed } 'start' { Invoke-Start } 'stop' { Invoke-Stop } 'reset' { Invoke-Stop; Invoke-Seed; Invoke-Start } 'status' { if (Test-Up) { "attivo su $Port" } else { "non attivo" } } }
