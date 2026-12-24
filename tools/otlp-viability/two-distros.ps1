# ¿Recibe cada Forge lo suyo con Windows y dos distros de WSL sin systemd a la vez?
#
#   pwsh tools/otlp-viability/two-distros.ps1 -Windows <carpeta con forge.exe y forge-daemon.exe> -Linux <forge de Linux>
#
# Instala Forge en los tres, apaga WSL y abre un shell en cada distro, que es lo que arranca allí el guardián.
# Después comprueba que cada puerto contesta con el id de su Forge y que una señal enviada desde cada sitio
# está en su diario y en ningún otro. Solo para una máquina desechable: instala dos distros y toca ~/forge.
param([Parameter(Mandatory)][string]$Windows, [Parameter(Mandatory)][string]$Linux)
$ErrorActionPreference = "Stop"
$env:WSL_UTF8 = "1"
$distros = @("Ubuntu-24.04", "Ubuntu-B")

function Invoke-Distro([string]$distro, [string]$command, [string]$user = "probe") {
  # Por la entrada estándar: así PowerShell y wsl.exe no tocan las comillas. PowerShell acaba la línea con un
  # retorno de carro, que se queda en el comentario.
  $out = "$command #" | wsl -d $distro -u $user -- bash -l
  if ($LASTEXITCODE) { throw "${distro}: $command -> $LASTEXITCODE $out" }
  ($out -join "`n").Trim()
}

function Wait-For([string]$what, [scriptblock]$condition) {
  for ($i = 0; $i -lt 60; $i++) {
    if (& $condition) { return }
    Start-Sleep -Milliseconds 500
  }
  throw "no llega: $what"
}

# Un terminal abierto en cada distro: WSL apaga la que no tiene ninguno.
function Open-Shells {
  $distros | ForEach-Object { Start-Process wsl -ArgumentList "-d", $_, "-u", "probe", "--", "bash", "-lc", "'sleep 3600'" -PassThru -WindowStyle Hidden }
}

function Get-Forge([int]$port) {
  try { (Invoke-RestMethod "http://127.0.0.1:$port/healthz" -TimeoutSec 3).forge } catch { "" }
}

$signal = '{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"attributes":[{"key":"event.name","value":{"stringValue":"api_request"}},{"key":"session.id","value":{"stringValue":"from-MARK"}}]}]}]}]}'

# Windows elige el suyo primero, y cada distro, el primero libre.
& "$Windows\forge.exe" service install
if ($LASTEXITCODE) { throw "forge service install en Windows: $LASTEXITCODE" }
foreach ($d in $distros) {
  wsl --install Ubuntu-24.04 --name $d --no-launch --web-download
  if ($LASTEXITCODE) { throw "wsl --install ${d}: $LASTEXITCODE" }
  Invoke-Distro $d "printf '[boot]\nsystemd=false\n' > /etc/wsl.conf; useradd -m -s /bin/bash probe" "root" | Out-Null
}
wsl --shutdown
$sessions = Open-Shells
$source = (wsl -d $distros[0] -- wslpath -a ($Linux -replace '\\', '/')).Trim()
foreach ($d in $distros) {
  Invoke-Distro $d "install -D -o probe -g probe -m 755 '$source' /home/probe/.local/bin/forge" "root" | Out-Null
  Write-Host "--- $d"
  Write-Host (Invoke-Distro $d "~/.local/bin/forge service install")
}

# Nada arranca solo al encender la distro: lo hace el shell.
$sessions | Stop-Process -ErrorAction SilentlyContinue
wsl --shutdown
$sessions = Open-Shells
Write-Host "red: $((wsl -d $distros[0] -- wslinfo --networking-mode).Trim())"

$forges = @(@{ name = "windows"; id = (Get-Content "$HOME\forge\state\id").Trim(); port = 47318 })
foreach ($d in $distros) {
  $forges += @{
    name = $d; id = Invoke-Distro $d "cat ~/forge/state/id"
    port = [int](Invoke-Distro $d "grep -E '^port' ~/forge/config.toml | tr -dc 0-9")
  }
}
$forges | ForEach-Object { Write-Host "$($_.name): puerto $($_.port), id $($_.id)" }
if (($forges.id | Sort-Object -Unique).Count -ne 3 -or ($forges.port | Sort-Object -Unique).Count -ne 3) { throw "hay ids o puertos repetidos" }

foreach ($f in $forges) {
  # Desde Windows se llega también a los de las distros.
  Wait-For "$($f.name) en $($f.port) con su id" { (Get-Forge $f.port) -eq $f.id }
  $body = $signal -replace "MARK", $f.name
  if ($f.name -eq "windows") {
    Invoke-RestMethod "http://127.0.0.1:$($f.port)/v1/logs" -Method Post -ContentType "application/json" -Body $body | Out-Null
  } else {
    foreach ($other in $forges | Where-Object { $_.name -ne "windows" }) {
      $seen = Invoke-Distro $f.name "curl -s http://127.0.0.1:$($other.port)/healthz"
      if ($seen -notmatch $other.id) { throw "desde $($f.name), el puerto $($other.port) contesta $seen" }
    }
    Invoke-Distro $f.name "curl -sf -H 'Content-Type: application/json' -d '$body' http://127.0.0.1:$($f.port)/v1/logs" | Out-Null
  }
}
foreach ($f in $forges) {
  $read = {
    if ($f.name -eq "windows") { Get-Content "$HOME\forge\telemetry\*.receiver.jsonl" -Raw -ErrorAction SilentlyContinue }
    else { Invoke-Distro $f.name "cat ~/forge/telemetry/*.receiver.jsonl 2>/dev/null || true" }
  }
  Wait-For "la señal de $($f.name) en su diario" { (& $read) -match "from-$($f.name)" }
  $marks = [regex]::Matches((& $read), "from-[\w.-]+").Value | Sort-Object -Unique
  if ("$marks" -ne "from-$($f.name)") { throw "en el diario de $($f.name) hay: $marks" }
  Write-Host "✅ $($f.name) recibe solo lo suyo"
}
$sessions | Stop-Process -ErrorAction SilentlyContinue
