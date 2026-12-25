@echo off
chcp 65001 >nul
setlocal EnableExtensions

cd /d "%~dp0"

set "NODE_EXE="
for /f "delims=" %%i in ('where node 2^>nul') do (
  if not defined NODE_EXE set "NODE_EXE=%%i"
)

if not defined NODE_EXE (
  if exist "%USERPROFILE%\.workbuddy\binaries\node\versions\current\node.exe" (
    set "NODE_EXE=%USERPROFILE%\.workbuddy\binaries\node\versions\current\node.exe"
  )
)

if not defined NODE_EXE (
  for /d %%d in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
    if /i not "%%~nxd"==".locks" (
      if exist "%%d\node.exe" set "NODE_EXE=%%d\node.exe"
    )
  )
)

if not defined NODE_EXE (
  echo [ERROR] node.exe not found. Please install Node.js or open index.html directly.
  pause
  exit /b 1
)

if not defined PORT set "PORT=4318"
echo [INFO] Node: "%NODE_EXE%"
echo [INFO] Starting local bridge at http://127.0.0.1:%PORT% ...

"%NODE_EXE%" "%~dp0server.js" --open
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo [ERROR] Server exited with code %EXIT_CODE%.
  pause
)
exit /b %EXIT_CODE%
