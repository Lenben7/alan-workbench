@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0.."
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   没有找到 Node.js。请先安装 Node.js 24（https://nodejs.org），再双击本文件。
  echo.
  pause
  exit /b 1
)
node "bin\studio.mjs" %*
if errorlevel 1 (
  echo.
  echo   工作台异常退出，请保留上面的报错信息。
  pause
)
endlocal
