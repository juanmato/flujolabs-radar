@echo off
setlocal
set "work=%TEMP%\RadarSetup-%RANDOM%-%RANDOM%"
mkdir "%work%" || goto failed
set "installer=%work%\RadarDeProcesos-setup.exe"
copy /b /y "%~dp0radar.part-aa"+"%~dp0radar.part-ab"+"%~dp0radar.part-ac" "%installer%" >nul || goto failed
start "" /wait "%installer%"
set "result=%errorlevel%"
rd /s /q "%work%"
if not "%result%"=="0" (
  echo El instalador de Radar termino con codigo %result%.
  pause
)
exit /b %result%

:failed
echo No se pudo preparar el instalador. Comprueba que descargaste las tres partes.
pause
exit /b 1
