# Ejecuta un guion de Python de esta carpeta como una persona cualquiera, sin permisos de administrador. En la CI de
# Windows todo corre como administrador, y Codex no arranca así su proceso de fondo: la prueba no vería nada.
#
#   pwsh tools/otlp-viability/not-elevated.ps1 codex_background.py
#
# Solo para una máquina desechable: crea un usuario. Las herramientas tienen que estar en C:\probe-tools.
param([Parameter(Mandatory)][string]$Script)
$ErrorActionPreference = "Stop"
$password = "Aa1!" + [guid]::NewGuid()
$secure = ConvertTo-SecureString $password -AsPlainText -Force
New-LocalUser probe -Password $secure | Out-Null
Add-LocalGroupMember -SID S-1-5-32-545 -Member probe  # Usuarios
New-Item -ItemType Directory C:\probe\tmp | Out-Null
Copy-Item -Recurse "$PSScriptRoot\*" C:\probe
icacls C:\probe /grant "probe:(OI)(CI)F" /T /Q | Out-Null
icacls C:\probe-tools /grant "probe:(OI)(CI)RX" /T /Q | Out-Null
$python = (Get-Command python).Source
$node = Split-Path (Get-Command node).Source
@"
@echo off
set PATH=C:\probe-tools;$node;C:\Windows\System32;C:\Windows;C:\Windows\System32\WindowsPowerShell\v1.0
set TEMP=C:\probe\tmp
set TMP=C:\probe\tmp
set PYTHONUTF8=1
set USERPROFILE=C:\Users\probe
set APPDATA=C:\Users\probe\AppData\Roaming
set LOCALAPPDATA=C:\Users\probe\AppData\Local
cd /d C:\probe
"$python" C:\probe\$Script > C:\probe\out.txt 2>&1
exit /b %ERRORLEVEL%
"@ | Set-Content -Encoding ascii C:\probe\run.cmd
$credential = [pscredential]::new("$env:COMPUTERNAME\probe", $secure)
$p = Start-Process cmd.exe -ArgumentList "/c", "C:\probe\run.cmd" -Credential $credential -LoadUserProfile -WorkingDirectory C:\probe -WindowStyle Hidden -PassThru
if (-not $p.WaitForExit(600000)) { $p.Kill($true) }
Get-Content -Encoding utf8 C:\probe\out.txt
exit $p.ExitCode
