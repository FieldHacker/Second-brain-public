@echo off
setlocal
rem Turns .pipeline\second-brain into a clone of github.com/fieldhacker/second-brain-public and installs the
rem Second Brain app (tray icon, own window, updates itself from new commits). Put this file in
rem "Downloads\Second Brain ChatGPT" and double-click it. Safe to run again.
cd /d "%~dp0"
set "SB=%~dp0.pipeline\second-brain"
set "URL=https://github.com/fieldhacker/second-brain-public.git"
if not exist "%SB%\package.json" ( echo Can't find .pipeline\second-brain next to this file. & pause & exit /b 1 )

where git >nul 2>nul
if errorlevel 1 (
  echo Installing Git for Windows with winget...
  winget install --id Git.Git -e --silent --accept-package-agreements --accept-source-agreements
  set "PATH=%ProgramFiles%\Git\cmd;%PATH%"
)
where git >nul 2>nul || ( echo Git is still missing. Install it from https://git-scm.com and run this again. & pause & exit /b 1 )

if not exist "%SB%\.git" (
  echo Backing up the current code to _to_delete...
  robocopy "%SB%" "%~dp0_to_delete\second-brain before git (%DATE:/=-%)" /E /XD node_modules /NFL /NDL /NJH /NJS >nul
  git -C "%SB%" init -q -b main
  git -C "%SB%" remote add origin "%URL%"
)
echo Fetching from GitHub (a sign-in window may open the first time)...
git -C "%SB%" fetch origin || ( echo Couldn't fetch. Check the GitHub sign-in and run this again. & pause & exit /b 1 )
git -C "%SB%" reset -q --hard origin/main
git -C "%SB%" branch -q -u origin/main
pushd "%SB%" & call npm ci --omit=dev --ignore-scripts --no-audit --no-fund & popd

set "VBS=%SB%\app\SecondBrainApp.vbs"
powershell -NoProfile -Command "$s=New-Object -ComObject WScript.Shell; $d=[Environment]::GetFolderPath('Desktop'); $u=[Environment]::GetFolderPath('Startup'); $l=$s.CreateShortcut($d+'\Second Brain.lnk'); $l.TargetPath='wscript.exe'; $l.Arguments='\"%VBS%\"'; $l.WorkingDirectory='%~dp0'; $l.IconLocation='%~dp0.pipeline\second-brain\app\icon.ico,0'; $l.Save(); $l=$s.CreateShortcut($u+'\Second Brain.lnk'); $l.TargetPath='wscript.exe'; $l.Arguments='\"%VBS%\" --no-window'; $l.WorkingDirectory='%~dp0'; $l.IconLocation='%~dp0.pipeline\second-brain\app\icon.ico,0'; $l.Save()"
echo.
echo Done. "Second Brain" is on your desktop, and it starts in the tray when you sign in.
start "" wscript.exe "%VBS%"
pause
