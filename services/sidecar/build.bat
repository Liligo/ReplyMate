@echo off
REM ============================================================
REM  ReplyMate Sidecar 构建脚本
REM  将 Python FastAPI 服务打包为独立可执行文件
REM ============================================================
echo [sidecar] Building ReplyMate Sidecar...

cd /d "%~dp0"

REM 确认 Python 环境 — 优先使用 conda env，回退到系统 python
set "PYTHON="
if exist "%USERPROFILE%\.conda\envs\ReplyMate\python.exe" (
    set "PYTHON=%USERPROFILE%\.conda\envs\ReplyMate\python.exe"
) else if exist "%USERPROFILE%\anaconda3\envs\ReplyMate\python.exe" (
    set "PYTHON=%USERPROFILE%\anaconda3\envs\ReplyMate\python.exe"
) else if exist "%USERPROFILE%\miniconda3\envs\ReplyMate\python.exe" (
    set "PYTHON=%USERPROFILE%\miniconda3\envs\ReplyMate\python.exe"
)

if defined PYTHON (
    echo [sidecar] Using conda env: %PYTHON%
) else (
    set "PYTHON=python"
    where python >nul 2>nul
    if %errorlevel% neq 0 (
        echo [ERROR] Python not found. Please install Python or create conda env "ReplyMate"
        exit /b 1
    )
    echo [sidecar] Using system python
)

REM 安装 PyInstaller（如果未安装）
"%PYTHON%" -m pip show pyinstaller >nul 2>nul
if %errorlevel% neq 0 (
    echo [sidecar] Installing PyInstaller...
    "%PYTHON%" -m pip install pyinstaller
)

REM 安装 sidecar 依赖
echo [sidecar] Installing dependencies...
"%PYTHON%" -m pip install -r requirements.txt

REM 执行 PyInstaller 打包
echo [sidecar] Running PyInstaller...
"%PYTHON%" -m PyInstaller --clean --noconfirm sidecar.spec

if %errorlevel% neq 0 (
    echo [ERROR] PyInstaller build failed
    exit /b 1
)

echo [sidecar] ✓ Build complete: dist\replymate-sidecar\replymate-sidecar.exe
echo [sidecar] Copy this folder to apps\desktop-app\resources\sidecar\

REM 自动复制到 desktop-app 资源目录
set TARGET=..\..\apps\desktop-app\resources\sidecar
if exist "%TARGET%" rmdir /s /q "%TARGET%"
mkdir "%TARGET%"
xcopy /e /y dist\replymate-sidecar\* "%TARGET%\"

echo [sidecar] ✓ Copied to %TARGET%

