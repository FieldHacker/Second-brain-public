@echo off
rem Double-click to build Second Brain from a folder of Markdown notes. Your notes are only read, never changed.
rem Adapted from Second Brain Black Hole 0.1.3 (MIT, williamwasen).
setlocal
chcp 65001 >nul
title Build My Second Brain
cd /d "%~dp0"

echo.
echo  Second Brain: turn your notes into a galaxy
echo  -------------------------------------------
echo.

where node >nul 2>nul
if errorlevel 1 goto :nonode
node -e "process.exit(+process.versions.node.split('.')[0] >= 18 ? 0 : 1)"
if errorlevel 1 goto :oldnode

if not exist "node_modules\markdown-it\" (
  echo First run: installing the one library the builder needs, exactly as locked, with install scripts off...
  call npm ci --omit=dev --ignore-scripts --no-audit --no-fund
  if errorlevel 1 goto :failed
  echo.
)

set "NOTES="
if exist "last-notes-folder.txt" set /p NOTES=<"last-notes-folder.txt"
if defined NOTES (
  echo Last time you used: "%NOTES%"
  set "ANSWER="
  set /p "ANSWER=Press Enter to rebuild from it, or type N to pick another folder: "
)
if defined ANSWER set "NOTES="
if not defined NOTES (
  echo Pick your notes folder in the window that opens. It may be behind this one.
  for /f "usebackq delims=" %%I in (`powershell -NoProfile -STA -Command "[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; Add-Type -AssemblyName System.Windows.Forms; $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }; $dialog = New-Object System.Windows.Forms.FolderBrowserDialog; $dialog.Description = 'Pick the folder that holds your .md notes'; if ($dialog.ShowDialog($owner) -eq 'OK') { $dialog.SelectedPath }"`) do set "NOTES=%%I"
)
if not defined NOTES (
  echo No folder was picked.
  set /p "NOTES=Type or paste the full path to your notes folder, or just press Enter to quit: "
)
if not defined NOTES goto :nofolder
set "NOTES=%NOTES:"=%"
rem A path ending in \ would escape the closing quote, so end it with \. instead
if "%NOTES:~-1%"=="\" set "NOTES=%NOTES%."
> "last-notes-folder.txt" echo %NOTES%
echo Notes folder: "%NOTES%"
echo.

set "OWNER="
set /p "OWNER=Name to show in the header (press Enter for 'Me'): "
if not defined OWNER set "OWNER=Me"
set "OWNER=%OWNER:"=%"

echo.
echo Building...
echo.
node scripts\build-brain.mjs "%NOTES%" --owner "%OWNER%" --out "%~dp0my-brain.html" --open
if errorlevel 1 goto :failed
echo.
echo Done: my-brain.html in this folder. Double-click this file again whenever your notes change.
echo It holds the full text of your notes, so keep it private.
goto :end

:nonode
echo Node.js is not installed, or Windows can't find it yet.
echo   1. Go to https://nodejs.org and download the LTS version.
echo   2. Install it with the default options.
echo   3. Close this window and double-click this file again.
echo If you just installed it, sign out of Windows and back in, then try again.
goto :end

:oldnode
echo Your Node.js is too old. Install the LTS version from https://nodejs.org, then try again.
goto :end

:nofolder
echo Nothing to build. Double-click this file again when you're ready.
goto :end

:failed
echo.
echo Something went wrong. The message above says what. Nothing in your notes folder was changed.

:end
echo.
pause
