<#
.SYNOPSIS
  Ambiente dedicato ai test di sicurezza: seconda istanza del backend su una porta diversa,
  con un database separato (agh_sec) nello stesso PostgreSQL di sviluppo.

.DESCRIPTION
  Non tocca il backend sulla porta 3000 né il database `agh`. Usa solo variabili d'ambiente e
  i comandi del README del backend (seed = reset + migrazioni + dati demo). Le variabili impostate
  qui hanno precedenza su backend/.env (dotenv non sovrascrive variabili già presenti), quindi
  l'istanza non dipende dai valori di quel file.

  Azioni:
    setup  crea il database agh_sec (se manca) e concede CONNECT ad agh_app
    seed   azzera agh_sec, applica le migrazioni e carica il seed
    start  avvia il backend sulla porta $Port (log in tests/.sec-env/server.log, PID in server.pid)
    stop   ferma SOLO l'istanza avviata da questo script (PID salvato)
    reset  stop + seed + start
    status mostra se l'istanza risponde

  Ambiente: l'istanza dichiara esplicitamente NODE_ENV=development e AUTH_DEMO_MODE=true (la configurazione
  del backend è "fail-closed": senza dichiarazione parte come produzione e senza demo).

  Origini aggiuntive (es. il frontend servito su un'altra porta): parametro -ExtraOrigins oppure variabile
  d'ambiente AGH_SEC_EXTRA_ORIGINS (elenco separato da virgole). Finiscono in AUTH_TRUSTED_ORIGINS, cioè
  nelle origini accettate dal controllo CSRF in aggiunta a CORS_ORIGINS: il controllo resta attivo, si
  aggiungono solo origini esatte (schema://host:porta, niente caratteri jolly).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tests/scripts/sec-env.ps1 reset
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tests/scripts/sec-env.ps1 reset -ExtraOrigins http://127.0.0.1:5180
#>
param(
  [Parameter(Position = 0)][ValidateSet('setup', 'seed', 'start', 'stop', 'reset', 'status')][string]$Action = 'status',
  [int]$Port = 3100,
  [string]$Database = 'agh_sec',
  [int]$RateLimitMax = 20000,
  # data di riferimento del server: il seed è costruito sul 2026-11-30; una data successiva simula il passare
  # del tempo (es. scadenza delle sperimentazioni) senza toccare il codice
  [string]$ReferenceDate = '2026-11-30',
  # origini esatte aggiuntive accettate dal controllo CSRF (AUTH_TRUSTED_ORIGINS); default: AGH_SEC_EXTRA_ORIGINS
  [string[]]$ExtraOrigins = @(),
  # Ventesima riprova: per attaccare la consegna dei collegamenti per e-mail e i collegamenti con la chat servono i
  # due servizi «accesi» ma con i giri d'invio SPENTI: le e-mail restano in coda (EMAIL_TRANSPORT=file, EMAIL_WORKER=off:
  # niente viene scritto né spedito) e gli avvisi verso la chat sono simulati (OUTBOUND_TRANSPORT=simulated, nessuna
  # connessione; OUTBOUND_WORKER=off). Mai SMTP né https verso l'esterno.
  [switch]$QueueOnly,
  # Ventiduesima riprova: senza questa opzione il seme accende e popola anche i sei moduli nuovi
  [switch]$NoModules,
  # Giro 25: come -QueueOnly ma il giro d'invio GIRA e scrive ogni e-mail in un file di tests/.sec-env/mailbox (trasporto
  # file, solo sviluppo, niente rete): simula la casella scelta da chi crea la persona (attacco all'eccezione «e-mail»).
  [switch]$MailToFile
)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$backend = Join-Path $root 'backend'
$state = Join-Path $root 'tests\.sec-env'
New-Item -ItemType Directory -Force $state | Out-Null
$pidFile = Join-Path $state 'server.pid'
$logFile = Join-Path $state 'server.log'
$errFile = Join-Path $state 'server.err.log'

# Credenziali di sviluppo pubbliche (docker-compose.yml, docker/initdb/01-roles.sql): nessun segreto.
$envVars = @{
  NODE_ENV           = 'development'
  AUTH_DEMO_MODE     = 'true'
  AUTH_MODE          = 'demo'
  HOST               = '127.0.0.1'
  PORT               = "$Port"
  DATABASE_URL       = "postgres://agh_app:agh_app_dev@127.0.0.1:5433/$Database"
  DATABASE_ADMIN_URL = "postgres://agh_owner:agh_owner_dev@127.0.0.1:5433/$Database"
  STORAGE_DIR        = (Join-Path $state 'storage')
  MAX_UPLOAD_BYTES   = '26214400'
  CORS_ORIGINS       = 'http://localhost:5173,http://127.0.0.1:5173'
  RATE_LIMIT_MAX     = "$RateLimitMax"
  REFERENCE_DATE     = $ReferenceDate
  LOG_LEVEL          = 'info'
  CATALOG_PATH       = (Join-Path $root 'docs\analisi\tassonomia.json')
  # L'istanza di test non deve MAI chiamare il modello vero: chiave finta e indirizzo del modello finto locale
  # sono imposti qui, così prevalgono su backend/.env (dotenv non sovrascrive le variabili già impostate).
  # Se il modello finto (tests/scripts/fake-anthropic.mjs, porta 3199) non è avviato, le chiamate falliscono in locale.
  ANTHROPIC_API_KEY  = 'sk-ant-fake-sec-test'
  ANTHROPIC_BASE_URL = 'http://127.0.0.1:3199'
  # Ventesima riprova: nell'istanza di prova nessuna e-mail e nessun avviso verso la chat escono, né si mettono in
  # giro d'invio (le righe restano in coda e si possono ispezionare). Prevalgono su backend/.env come sopra.
  EMAIL_TRANSPORT    = 'off'
  EMAIL_WORKER       = 'off'
  OUTBOUND_TRANSPORT = 'off'
  OUTBOUND_WORKER    = 'off'
  # Giro 23: la suite intera genera più di 10 inviti l'ora con lo stesso amministratore (v19, v25, v26, v27, v28): solo
  # nell'istanza di prova il tetto sale a 40 (il tetto per organizzazione, 50 al giorno, resta quello predefinito).
  # Il comportamento a tetto raggiunto (429 INVITE_RATE_LIMITED) non ha un test dedicato: vedi 06 §0, non provato.
  INVITE_LIMIT_PER_ADMIN_HOUR = '40'
}
if ($QueueOnly) {
  $envVars['EMAIL_TRANSPORT'] = 'file'
  $envVars['EMAIL_FILE_DIR'] = (Join-Path $state 'mail-never-written')
  $envVars['SMTP_FROM'] = 'avvisi@alfa.example'
  $envVars['OUTBOUND_TRANSPORT'] = 'simulated'
}
if ($MailToFile) {
  $envVars['EMAIL_TRANSPORT'] = 'file'
  $envVars['EMAIL_FILE_DIR'] = (Join-Path $state 'mailbox')
  $envVars['SMTP_FROM'] = 'avvisi@alfa.example'
  $envVars['EMAIL_WORKER'] = 'on'
}

if ($ExtraOrigins.Count -eq 0 -and $env:AGH_SEC_EXTRA_ORIGINS) { $ExtraOrigins = @($env:AGH_SEC_EXTRA_ORIGINS) }
$origins = @($ExtraOrigins | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().TrimEnd('/') } | Where-Object { $_ })
foreach ($o in $origins) {
  # solo origini esatte http(s)://host[:porta]: niente percorsi, caratteri jolly o "null"
  if ($o -notmatch '^https?://[A-Za-z0-9.\-\[\]:]+$') { throw "Origine non valida: '$o' (atteso schema://host:porta)" }
}
if ($origins.Count -gt 0) { $envVars['AUTH_TRUSTED_ORIGINS'] = ($origins -join ',') }

# Ventunesima riprova: le variabili dell'istanza (RATE_LIMIT_MAX=20000, REFERENCE_DATE, EMAIL_*, ...) restavano nella
# shell di chi lancia lo script, e la suite lanciata dopo dalla stessa shell le ereditava: le prove «produzione con i
# valori predefiniti» di v21 (T-171) e v22 (T-173) fallivano solo in quel caso. Ora si impostano per il solo comando
# e si rimettono com'erano subito dopo (Restore-SecEnv in finally).
$script:savedEnv = @{}
function Set-SecEnv {
  foreach ($k in $envVars.Keys) {
    if (-not $script:savedEnv.ContainsKey($k)) { $script:savedEnv[$k] = [Environment]::GetEnvironmentVariable($k, 'Process') }
    Set-Item -Path "Env:$k" -Value $envVars[$k]
  }
}
function Restore-SecEnv {
  foreach ($k in $script:savedEnv.Keys) { [Environment]::SetEnvironmentVariable($k, $script:savedEnv[$k], 'Process') }
  $script:savedEnv = @{}
}

function Invoke-Setup {
  $exists = docker exec agh-postgres psql -U agh_owner -d agh -Atc "select 1 from pg_database where datname='$Database'"
  if ($exists -ne '1') {
    docker exec agh-postgres psql -U agh_owner -d agh -c "CREATE DATABASE $Database OWNER agh_owner" | Out-Null
    Write-Host "Database $Database creato"
  }
  docker exec agh-postgres psql -U agh_owner -d agh -c "GRANT CONNECT ON DATABASE $Database TO agh_app" | Out-Null
}

function Invoke-Seed {
  Invoke-Setup
  Set-SecEnv
  Push-Location $backend
  try {
    npx tsx src/seed/run.ts; if ($LASTEXITCODE -ne 0) { throw "seed fallito ($LASTEXITCODE)" }
    # Ventiduesima riprova: l'ambiente di prova ha accesi e seminati TUTTI i presidi (sorveglianza, verifiche e i sei
    # moduli nuovi), così i test non si saltano «per modulo spento» (prima servivano a mano). -NoModules per
    # riprodurre l'ambiente minimo.
    if (-not $NoModules) {
      foreach ($m in @('oversight', 'assurance', 'board-report', 'shadow', 'comparison', 'initiatives', 'culture', 'connections')) {
        npx tsx "src/seed/$m-demo.ts"; if ($LASTEXITCODE -ne 0) { throw "seed $m fallito ($LASTEXITCODE)" }
      }
    }
  } finally { Pop-Location; Restore-SecEnv }
}

function Test-Up {
  try { Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$Port/api/v1/me" -TimeoutSec 2 | Out-Null; return $true }
  catch { return [bool]$_.Exception.Response }
}

function Invoke-Start {
  if (Test-Up) { Write-Host "Istanza già attiva su $Port"; return }
  Set-SecEnv
  $tsx = Join-Path $backend 'node_modules\tsx\dist\cli.mjs'
  try {
    # il processo figlio riceve una copia dell'ambiente al momento dell'avvio: dopo si può ripulire la shell
    $p = Start-Process -FilePath 'node' -ArgumentList @("`"$tsx`"", 'src/server.ts') -WorkingDirectory $backend `
      -RedirectStandardOutput $logFile -RedirectStandardError $errFile -WindowStyle Hidden -PassThru
  } finally { Restore-SecEnv }
  Set-Content -Path $pidFile -Value $p.Id -Encoding ascii
  for ($i = 0; $i -lt 60; $i++) { if (Test-Up) { Write-Host "Backend di test su http://127.0.0.1:$Port (PID $($p.Id))"; return }; Start-Sleep -Milliseconds 500 }
  throw "Il backend di test non risponde su ${Port}: vedere $logFile e $errFile"
}

function Invoke-Stop {
  if (-not (Test-Path $pidFile)) { Write-Host 'Nessuna istanza avviata da questo script'; return }
  $procId = [int](Get-Content $pidFile)
  # Diciannovesima riprova: dopo un riavvio il PID salvato può appartenere a un processo estraneo. Si ferma solo se è
  # davvero l'istanza di questo script: processo node con il tsx del backend e `src/server.ts` nella riga di comando, e
  # nato nei secondi in cui è stato scritto il file del PID (un PID riusato dopo un riavvio nasce molto dopo).
  $isOurs = {
    param($cim)
    if (-not $cim) { return $false }
    $cmd = [string]$cim.CommandLine
    return ($cim.Name -ieq 'node.exe') -and ($cmd -like '*tsx*cli.mjs*') -and ($cmd -like '*src/server.ts*')
  }
  $main = Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue
  $fileTime = (Get-Item $pidFile).LastWriteTime
  if (-not $main) {
    Write-Host "Il processo $procId non esiste più: niente da fermare"
  } elseif (-not (& $isOurs $main) -or ($main.CreationDate -gt $fileTime.AddSeconds(5)) -or ($main.CreationDate -lt $fileTime.AddMinutes(-2))) {
    Write-Warning "Il PID $procId non è l'istanza di test (processo «$($main.Name)», avviato $($main.CreationDate)): NON lo fermo"
  } else {
    # Ferma il processo avviato e i suoi figli (tsx avvia un processo node figlio), solo se sono node del backend.
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$procId" -ErrorAction SilentlyContinue
    foreach ($c in $children) { if ($c.Name -ieq 'node.exe' -and [string]$c.CommandLine -like '*server.ts*') { try { Stop-Process -Id $c.ProcessId -Force -ErrorAction Stop } catch {} } }
    try { Stop-Process -Id $procId -Force -ErrorAction Stop } catch {}
    Write-Host "Istanza $procId fermata"
  }
  Remove-Item $pidFile -Force
}

switch ($Action) {
  'setup' { Invoke-Setup }
  'seed' { Invoke-Seed }
  'start' { Invoke-Start }
  'stop' { Invoke-Stop }
  'reset' { Invoke-Stop; Invoke-Seed; Invoke-Start }
  'status' { if (Test-Up) { "attivo su $Port" } else { "non attivo su $Port" } }
}
