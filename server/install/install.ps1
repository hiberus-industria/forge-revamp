# Instalador de Forge para Windows (08-cli § Instalación en un comando):
#
#   irm https://forge.devhi.com.es/install.ps1 | iex
#
# Descarga el CLI del servidor de Forge, comprueba su SHA-256 frente a checksums.txt (D132; la
# firma la verifican el servidor antes de servirlo, D134, y `forge update`), lo instala en
# %LOCALAPPDATA%\Programs\forge, lo añade al PATH del usuario y a "Aplicaciones instaladas" y
# ejecuta `forge setup`. No necesita permisos de administrador (D64).
#
# Variables opcionales:
#   FORGE_VERSION  versión concreta (X.Y.Z); por defecto, la última publicada
#   FORGE_URL      servidor de Forge; por defecto, https://forge.devhi.com.es

function Install-Forge {
    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest va mucho más rápido sin barra
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $defaultUrl = 'https://forge.devhi.com.es'
    $url = if ($env:FORGE_URL) { $env:FORGE_URL.TrimEnd('/') } else { $defaultUrl }
    $dir = Join-Path $env:LOCALAPPDATA 'Programs\forge'
    $exe = Join-Path $dir 'forge.exe'

    # Arquitectura del sistema (también desde una PowerShell de 32 bits).
    $machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    switch ($machine) {
        'AMD64' { $arch = 'amd64' }
        'ARM64' { $arch = 'arm64' }
        default { throw "forge: arquitectura no soportada: $machine" }
    }

    $version = $env:FORGE_VERSION
    if (-not $version) {
        $version = (Invoke-RestMethod -UseBasicParsing -Uri "$url/v1/cli/versions").latest
    }
    $version = "$version".TrimStart('v')
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "forge: versión no válida: '$version'" }

    $archive = "forge_${version}_windows_${arch}.zip"
    $base = "$url/downloads/$version"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("forge-install-" + [Guid]::NewGuid())
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
        Write-Host "Descargando Forge $version (windows/$arch)..."
        Invoke-WebRequest -UseBasicParsing -Uri "$base/checksums.txt" -OutFile (Join-Path $tmp 'checksums.txt')
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$archive" -OutFile (Join-Path $tmp $archive)

        # SHA-256 del archivo frente a checksums.txt (D132).
        $expected = $null
        foreach ($line in Get-Content (Join-Path $tmp 'checksums.txt')) {
            $fields = $line.Trim() -split '\s+'
            if ($fields.Count -eq 2 -and $fields[1].TrimStart('*') -eq $archive) { $expected = $fields[0].ToLower() }
        }
        if (-not $expected) { throw "forge: $archive no aparece en checksums.txt" }
        $actual = (Get-FileHash -Algorithm SHA256 -Path (Join-Path $tmp $archive)).Hash.ToLower()
        if ($actual -ne $expected) { throw "forge: el SHA-256 de $archive no coincide: no se instala nada" }

        Expand-Archive -Path (Join-Path $tmp $archive) -DestinationPath (Join-Path $tmp 'bin')
        foreach ($name in 'forge.exe', 'forge-daemon.exe') {
            if (-not (Test-Path (Join-Path $tmp "bin\$name"))) { throw "forge: el archivo no contiene $name" }
        }

        if (Test-Path $exe) {
            # Ya instalado: un .exe en uso no se puede sobrescribir. `forge update` verifica la
            # firma, aparta los binarios en uso y reinicia el daemon.
            Write-Host "Forge ya está instalado en ${dir}: actualizando..."
            $previousServer = $env:FORGE_SERVER_URL
            $env:FORGE_SERVER_URL = $url
            try { & $exe update } finally { $env:FORGE_SERVER_URL = $previousServer }
            if ($LASTEXITCODE -ne 0) { throw 'forge: no se pudo actualizar; prueba "forge doctor"' }
        } else {
            New-Item -ItemType Directory -Force -Path $dir | Out-Null
            # forge.exe, el último: si se corta antes, la próxima vez se vuelve a copiar todo.
            foreach ($name in 'forge-daemon.exe', 'forge.exe') {
                Copy-Item -Force (Join-Path $tmp "bin\$name") (Join-Path $dir $name)
            }
            Write-Host "OK Forge $version instalado en $dir"
        }
    } finally {
        Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
    }

    Add-ForgeToUserPath $dir
    Register-ForgeApp $dir $exe (Get-ForgeVersion $exe $version)

    # Solo si la persona dio FORGE_URL: setup lo guarda en ~/forge/config.toml, de donde lo leen el
    # daemon y los demás comandos. Sin FORGE_URL se queda el que hubiera.
    $previousServer = $env:FORGE_SERVER_URL
    if ($env:FORGE_URL) { $env:FORGE_SERVER_URL = $url }
    try { & $exe setup } finally { $env:FORGE_SERVER_URL = $previousServer }
}

# Versión que dice el binario instalado: con Forge ya instalado, `forge update` va a la última y no
# a FORGE_VERSION. Si no se puede leer, la descargada.
function Get-ForgeVersion([string] $exe, [string] $downloaded) {
    if ("$(& $exe --version)" -match '\d+\.\d+\.\d+') { return $Matches[0] }
    return $downloaded
}

# PATH del usuario (HKCU\Environment). Se escribe en el registro conservando el tipo del valor
# (REG_EXPAND_SZ): así las entradas con %VARIABLE% siguen funcionando.
function Add-ForgeToUserPath([string] $dir) {
    $key = Get-Item -Path 'HKCU:\Environment'
    $current = $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    $entries = @($current -split ';' | Where-Object { $_ })
    if ($entries | Where-Object { $_.TrimEnd('\') -ieq $dir.TrimEnd('\') }) { return }
    $kind = if ($current) { $key.GetValueKind('Path') } else { 'ExpandString' }
    Set-ItemProperty -Path 'HKCU:\Environment' -Name 'Path' -Value (($entries + $dir) -join ';') -Type $kind
    # Avisa a Windows de que cambió el entorno (los terminales nuevos ven el PATH nuevo):
    # crear y borrar una variable de usuario envía ese aviso.
    [Environment]::SetEnvironmentVariable('FORGE_PATH_REFRESH', '1', 'User')
    [Environment]::SetEnvironmentVariable('FORGE_PATH_REFRESH', $null, 'User')
    $env:Path = "$env:Path;$dir"
}

# Entrada en "Aplicaciones instaladas" del usuario (D64). `forge uninstall` la quita.
function Register-ForgeApp([string] $dir, [string] $exe, [string] $version) {
    $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Forge'
    New-Item -Path $key -Force | Out-Null
    $size = [int]((Get-ChildItem $dir -Filter '*.exe' | Measure-Object -Sum Length).Sum / 1KB)
    $values = @{
        DisplayName          = 'Forge'
        DisplayVersion       = $version
        Publisher            = 'Hiberus'
        DisplayIcon          = $exe
        InstallLocation      = $dir
        InstallDate          = (Get-Date -Format 'yyyyMMdd')
        UninstallString      = "`"$exe`" uninstall"
        QuietUninstallString = "`"$exe`" uninstall --yes"
    }
    foreach ($name in $values.Keys) { Set-ItemProperty -Path $key -Name $name -Value $values[$name] -Type String }
    Set-ItemProperty -Path $key -Name 'EstimatedSize' -Value $size -Type DWord
    Set-ItemProperty -Path $key -Name 'NoModify' -Value 1 -Type DWord
    Set-ItemProperty -Path $key -Name 'NoRepair' -Value 1 -Type DWord
}

Install-Forge
