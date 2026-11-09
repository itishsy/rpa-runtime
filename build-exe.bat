@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title RPA Runtime - Build Windows EXE

set "BUILD_EXIT_CODE=1"
set "BUILD_NO_PAUSE="
set "BUILD_SKIP_INSTALL="
set "BUILD_PUSHED="

:parse_args
if "%~1"=="" goto begin
if /i "%~1"=="--no-pause" (
    set "BUILD_NO_PAUSE=1"
    shift
    goto parse_args
)
if /i "%~1"=="--skip-install" (
    set "BUILD_SKIP_INSTALL=1"
    shift
    goto parse_args
)
echo ERROR: Unknown argument "%~1".
echo Usage: build-exe.bat [--skip-install] [--no-pause]
set "BUILD_EXIT_CODE=2"
goto finish

:begin
pushd "%~dp0"
if errorlevel 1 goto failed
set "BUILD_PUSHED=1"

echo ============================================================
echo   RPA Runtime - Windows x64 EXE Build
echo ============================================================
echo.

echo [1/4] Checking Node.js and npm...
where node >nul 2>&1
if errorlevel 1 (
    echo ERROR: Node.js was not found. Install Node.js 22.12 or later.
    goto failed
)
where npm >nul 2>&1
if errorlevel 1 (
    echo ERROR: npm was not found. Check your Node.js installation.
    goto failed
)
node -e "const [major,minor]=process.versions.node.split('.').map(Number);process.exit(major>22||(major===22&&minor>=12)?0:1)"
if errorlevel 1 (
    echo ERROR: Node.js 22.12 or later is required.
    goto failed
)
if not exist "package-lock.json" (
    echo ERROR: package-lock.json is missing.
    goto failed
)

echo.
echo [2/4] Preparing dependencies...
if defined BUILD_SKIP_INSTALL goto check_dependencies
call npm ci --include=dev --cache "%CD%\.npm-cache"
if errorlevel 1 goto failed

:check_dependencies
if not exist "node_modules\.bin\electron-builder.cmd" (
    echo ERROR: Build dependencies are missing. Run again without --skip-install.
    goto failed
)

echo.
echo [3/4] Checking source code and running tests...
call npm run check
if errorlevel 1 goto failed
call npm test
if errorlevel 1 goto failed

echo.
echo [4/4] Building Windows x64 installer...
call npm run dist
if errorlevel 1 goto failed

set "BUILD_VERSION="
for /f "delims=" %%V in ('node -p "require('./package.json').version"') do set "BUILD_VERSION=%%V"
if not defined BUILD_VERSION goto failed
if not exist "dist\rpa-runtime-%BUILD_VERSION%-setup.exe" (
    echo ERROR: The build finished without the expected EXE file.
    goto failed
)

echo.
echo ============================================================
echo   BUILD SUCCEEDED
echo   Installer: "%CD%\dist\rpa-runtime-%BUILD_VERSION%-setup.exe"
echo   App folder: "%CD%\dist\win-unpacked"
echo ============================================================
set "BUILD_EXIT_CODE=0"
goto finish

:failed
echo.
echo BUILD FAILED. Check the error messages above.

:finish
if defined BUILD_PUSHED popd
if not defined BUILD_NO_PAUSE (
    echo.
    pause
)
endlocal & exit /b %BUILD_EXIT_CODE%
