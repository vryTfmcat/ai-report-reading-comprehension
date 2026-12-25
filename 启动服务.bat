@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion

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
  echo [错误] 未找到 node.exe，请先安装 Node.js 或检查 WorkBuddy / CodeBuddy 目录。
  echo 提示：也可以直接双击打开 index.html 使用纯离线内置试卷模式。
  pause
  exit /b 1
)

if not defined PORT set "PORT=4318"
echo 正在使用 Node: "%NODE_EXE%"
echo 即将打开 http://127.0.0.1:%PORT% ...

start /b cmd /c "timeout /t 1 /nobreak >nul & start "" http://127.0.0.1:%PORT%"
"%NODE_EXE%" "%~dp0server.js"
pause
