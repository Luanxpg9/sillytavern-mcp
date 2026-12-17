@echo off
rem SillyTavern MCP server: installs what it needs and checks the connection.
rem Claude starts the server itself (see README.md); this window does not need
rem to stay open. Start SillyTavern first.
pushd %~dp0
title SillyTavern MCP

where node >nul 2>nul
if errorlevel 1 (
    echo Node.js was not found. Install it from https://nodejs.org and try again.
    pause
    popd
    exit /b 1
)

echo Installing packages...
call npm install --no-audit --no-fund --loglevel=error --no-progress --omit=dev
echo.

echo Checking SillyTavern...
node index.js --check %*
set RESULT=%ERRORLEVEL%
echo.
if not "%RESULT%"=="0" (
    echo Is SillyTavern running? Start it with its Start.bat, then run this again.
) else (
    echo All good. Claude starts the MCP server on its own when it needs it.
)
pause
popd
