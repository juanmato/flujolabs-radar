# Desinstala Radar de Procesos. Los datos del usuario (%APPDATA%\Radar de Procesos) no se borran.
$name = 'Radar de Procesos'
$dest = Join-Path $env:LOCALAPPDATA 'Programs\RadarDeProcesos'
Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dest, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath('Programs')) "$name.lnk")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath('Desktop')) "$name.lnk")
Remove-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\RadarDeProcesos' -Recurse -Force -ErrorAction SilentlyContinue
# La carpeta se borra desde un cmd aparte, unos segundos despues, para que este script ya no la este usando.
# El comando va por linea de comandos (sin archivo intermedio) para que las rutas con acentos o enie funcionen.
Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "ping -n 3 127.0.0.1 >nul & rmdir /s /q `"$dest`"" -WindowStyle Hidden
Write-Host "$name se desinstalo. Tus diagnosticos y grabaciones siguen en $env:APPDATA\$name."
