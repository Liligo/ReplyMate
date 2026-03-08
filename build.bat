@echo off
REM ============================================================
REM  ReplyMate 完整构建脚本
REM  步骤：① 打包 sidecar → ② electron-vite build → ③ electron-builder
REM ============================================================
echo.
echo  ╔══════════════════════════════════════╗
echo  ║    ReplyMate 产品构建                ║
echo  ╚══════════════════════════════════════╝
echo.

set ROOT=%~dp0
set SIDECAR_DIR=%ROOT%services\sidecar
set APP_DIR=%ROOT%apps\desktop-app

REM ── Step 1: 构建 Sidecar (PyInstaller) ──
echo [1/3] Building Sidecar...
cd /d "%SIDECAR_DIR%"
if not exist "sidecar.spec" (
    echo [ERROR] sidecar.spec not found
    exit /b 1
)
call build.bat
if %errorlevel% neq 0 (
    echo [ERROR] Sidecar build failed
    exit /b 1
)
echo [1/3] ✓ Sidecar built
echo.

REM ── Step 2: electron-vite build ──
echo [2/3] Building Electron app...
cd /d "%APP_DIR%"
call npx electron-vite build
if %errorlevel% neq 0 (
    echo [ERROR] electron-vite build failed
    exit /b 1
)
echo [2/3] ✓ Electron app built
echo.

REM ── Step 3: electron-builder ──
echo [3/3] Packaging installer...
call npx electron-builder --win
if %errorlevel% neq 0 (
    echo [ERROR] electron-builder failed
    exit /b 1
)
echo [3/3] ✓ Installer created
echo.

echo ╔══════════════════════════════════════╗
echo ║  ✓ 构建完成！                        ║
echo ║  安装包位于: apps\desktop-app\release ║
echo ╚══════════════════════════════════════╝
echo.
dir /b "%APP_DIR%\release\*.exe" 2>nul
