# Instala Radar de Procesos para el usuario actual (no pide permisos de administrador).
$ErrorActionPreference = 'Stop'
$name = 'Radar de Procesos'
$exe = 'Radar de Procesos.exe'
$src = Join-Path $PSScriptRoot 'app'
$dest = Join-Path $env:LOCALAPPDATA 'Programs\RadarDeProcesos'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\RadarDeProcesos'

if (-not (Test-Path (Join-Path $src $exe))) { Write-Host 'No se encuentra la carpeta "app" junto a este instalador. Descomprimi el zip completo antes de instalar.'; exit 1 }

Write-Host "Instalando $name en $dest ..."
Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dest, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500
if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Path (Join-Path $src '*') -Destination $dest -Recurse -Force
Copy-Item -Path (Join-Path $PSScriptRoot 'desinstalar.ps1') -Destination $dest -Force
Get-ChildItem -Path $dest -Recurse -File | Unblock-File -ErrorAction SilentlyContinue

$target = Join-Path $dest $exe
$shell = New-Object -ComObject WScript.Shell
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) "$name.lnk"
$desk = Join-Path ([Environment]::GetFolderPath('Desktop')) "$name.lnk"
foreach ($lnk in @($menu, $desk)) {
  $s = $shell.CreateShortcut($lnk)
  $s.TargetPath = $target
  $s.WorkingDirectory = $dest
  $s.IconLocation = "$target,0"
  $s.Save()
}

$version = (Get-Item $target).VersionInfo.ProductVersion
New-Item -Path $key -Force | Out-Null
Set-ItemProperty -Path $key -Name DisplayName -Value $name
Set-ItemProperty -Path $key -Name DisplayVersion -Value "$version"
Set-ItemProperty -Path $key -Name Publisher -Value $name
Set-ItemProperty -Path $key -Name DisplayIcon -Value $target
Set-ItemProperty -Path $key -Name InstallLocation -Value $dest
Set-ItemProperty -Path $key -Name UninstallString -Value "powershell -NoProfile -ExecutionPolicy Bypass -File `"$dest\desinstalar.ps1`""
Set-ItemProperty -Path $key -Name NoModify -Value 1 -Type DWord
Set-ItemProperty -Path $key -Name NoRepair -Value 1 -Type DWord

Write-Host ''
Write-Host "Listo. $name quedo instalado, con accesos directos en el Escritorio y en el menu Inicio."
Write-Host 'Para desinstalarlo: Configuracion > Aplicaciones > Radar de Procesos > Desinstalar.'
