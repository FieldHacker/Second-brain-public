# Second Brain app for Windows: a tray icon, the brain in its own window, and updates from GitHub.
# Every few minutes it checks the repository for new commits. When there is one it pulls it, installs
# packages, runs the tests (a failing update is rolled back), restarts the server and rebuilds the page.
# Started by SecondBrainApp.vbs (no console window) at sign-in. Log: .pipeline\app.log
$ErrorActionPreference = 'Continue'
# started from PowerShell 7, Windows PowerShell inherits 7's module path and can't load some of its own commands
if ($env:PSModulePath -match 'PowerShell[\\/]7') {
  $env:PSModulePath = (@("$env:USERPROFILE\Documents\WindowsPowerShell\Modules", "$env:ProgramFiles\WindowsPowerShell\Modules",
    "$env:SystemRoot\System32\WindowsPowerShell\v1.0\Modules") -join ';')
}
# a hash of this script, to notice when an update changed the app itself (plain .NET, no module needed)
function Get-SelfHash { [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($PSCommandPath))) }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
# be DPI aware, or Windows stretches the 16 px tray icon and it looks blurry
try {
  Add-Type -Namespace SB -Name Dpi -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
  [void][SB.Dpi]::SetProcessDPIAware()
} catch {}

$Repo     = Split-Path $PSScriptRoot -Parent          # ...\.pipeline\second-brain
$Pipeline = Split-Path $Repo -Parent                  # ...\.pipeline
$Base     = Split-Path $Pipeline -Parent              # ...\Second Brain ChatGPT
$Port = 8742
$CheckMinutes = 5
$Log = Join-Path $Pipeline 'app.log'
$ServerOut = Join-Path $Pipeline 'app-server.log'
$script:AppUrl = "http://127.0.0.1:$Port/"
$script:Server = $null

function Log($m) { Add-Content -Path $Log -Value ('{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $m) }
function Open-Window { Start-Process 'msedge.exe' -ArgumentList "--app=$script:AppUrl" }

# one copy at a time: a second start just opens the window
$mutex = New-Object System.Threading.Mutex($false, 'Local\SecondBrainApp')
# already running: a start from the desktop shortcut opens the window; one with --no-window (the watchdog, an update) just leaves
if (-not $mutex.WaitOne(0)) { if ($args -notcontains '--no-window') { Open-Window }; exit }

function Run($exe, [string[]]$argv) {
  $out = & $exe @argv 2>&1 | Out-String
  $script:LastOk = ($LASTEXITCODE -eq 0)
  if ($out.Trim()) { Log ("{0} {1}: {2}" -f $exe, ($argv -join ' '), $out.Trim()) }
  return $out.Trim()
}
# named Invoke-Git, not Git: PowerShell ignores case, so a function called Git would call itself instead of git.exe
function Invoke-Git([string[]]$argv) { $env:GIT_TERMINAL_PROMPT = '0'; $o = & git.exe -C $Repo @argv 2>&1 | ForEach-Object { "$_" } | Out-String; $script:LastOk = ($LASTEXITCODE -eq 0); return $o.Trim() }

function Stop-Server {
  if ($script:Server -and -not $script:Server.HasExited) { Stop-Process -Id $script:Server.Id -Force -ErrorAction SilentlyContinue; $script:Server.WaitForExit(5000) | Out-Null }
  $script:Server = $null
}
function Start-Server {
  Stop-Server
  Remove-Item $ServerOut, "$ServerOut.err" -ErrorAction SilentlyContinue
  $serve = Join-Path $Repo 'scripts\serve.mjs'
  $script:Server = Start-Process node -PassThru -WindowStyle Hidden -WorkingDirectory $Base `
    -ArgumentList "`"$serve`" `"ChatGPT Brain.html`" --inbox Inbox --upcoming `".pipeline\upcoming.json`" --notes `"ChatGPT notes`" --no-open --port $Port" `
    -RedirectStandardOutput $ServerOut -RedirectStandardError "$ServerOut.err"
  for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 200
    try {   # the server holds the file open, so read it with sharing allowed
      $fs = [IO.File]::Open($ServerOut, 'Open', 'Read', 'ReadWrite'); $sr = New-Object IO.StreamReader($fs); $text = $sr.ReadToEnd(); $sr.Close()
      $m = [regex]::Match($text, 'http://127\.0\.0\.1:\d+/')
    } catch { continue }
    if ($m.Success) { $script:AppUrl = $m.Value; Log "server at $script:AppUrl"; return }
  }
  Log 'the server did not say where it is listening; see app-server.log'
}

# the Mac app's own copy of the brain: scripts\mac-sync.mjs hands the notes, the page and the upcoming list, read-only,
# to the Mac alone, over Tailscale. Windows asks once to let the Mac through the firewall (tray menu: "Let my Mac sync").
# Sharing with other devices is off until you name them: set SB_MAC_IP (your Mac's Tailscale address) and, for the
# spoken texts, SB_PI_IP. Updating from GitHub by itself is off until you set SB_AUTO_UPDATE=1.
$MacIp = $env:SB_MAC_IP
$PiIp = $env:SB_PI_IP
$SyncPort = 8767
$SyncRule = 'SecondBrainMacSync'
$script:Sync = $null
function Stop-MacSync {
  if ($script:Sync -and -not $script:Sync.HasExited) { Stop-Process -Id $script:Sync.Id -Force -ErrorAction SilentlyContinue; $script:Sync.WaitForExit(5000) | Out-Null }
  $script:Sync = $null
}
function Start-MacSync {
  Stop-MacSync
  if (-not $MacIp) { return }
  $sync = Join-Path $Repo 'scripts\mac-sync.mjs'
  $script:Sync = Start-Process node -PassThru -WindowStyle Hidden -WorkingDirectory $Base `
    -ArgumentList "`"$sync`" --vault `"ChatGPT notes`" --page `"ChatGPT Brain.html`" --upcoming `".pipeline\upcoming.json`" --allow $MacIp --port $SyncPort" `
    -RedirectStandardOutput (Join-Path $Pipeline 'mac-sync.log') -RedirectStandardError (Join-Path $Pipeline 'mac-sync.err.log')
}
# the calendar feed (scripts\calendar-feed.mjs): an .ics of what's coming up for Google and Apple Calendar to subscribe to.
# It listens on this computer only; Tailscale Funnel makes its secret path public (see the README note in the script).
$script:Feed = $null
function Stop-CalFeed {
  if ($script:Feed -and -not $script:Feed.HasExited) { Stop-Process -Id $script:Feed.Id -Force -ErrorAction SilentlyContinue }
  $script:Feed = $null
}
function Start-CalFeed {
  Stop-CalFeed
  $feed = Join-Path $Repo 'scripts\calendar-feed.mjs'
  $script:Feed = Start-Process node -PassThru -WindowStyle Hidden -WorkingDirectory $Base `
    -ArgumentList "`"$feed`" --store `".pipeline\upcoming.json`"" `
    -RedirectStandardOutput (Join-Path $Pipeline 'calendar-feed.log') -RedirectStandardError (Join-Path $Pipeline 'calendar-feed.err.log')
}
# the live text feed (scripts\text-feed.mjs): the Mac posts new texts within seconds, the local model picks the ones worth
# saying, and the Atlas Pi speaks them. Texts stay in memory. Asks once to let the Mac and the Pi through the firewall.
$FeedRule = 'AtlasTextFeed'
$script:TextFeed = $null
function Stop-TextFeed {
  if ($script:TextFeed -and -not $script:TextFeed.HasExited) { Stop-Process -Id $script:TextFeed.Id -Force -ErrorAction SilentlyContinue }
  $script:TextFeed = $null
}
function Start-TextFeed {
  Stop-TextFeed
  if (-not $MacIp) { return }
  $tf = Join-Path $Repo 'scripts\text-feed.mjs'
  $script:TextFeed = Start-Process node -PassThru -WindowStyle Hidden -WorkingDirectory $Base `
    -ArgumentList "`"$tf`" --config `".pipeline\text-feed.json`"" `
    -RedirectStandardOutput (Join-Path $Pipeline 'text-feed.log') -RedirectStandardError (Join-Path $Pipeline 'text-feed.err.log')
  & netsh.exe advfirewall firewall show rule name=$FeedRule *> $null
  $asked = Join-Path $Pipeline 'text-feed-asked.txt'
  if ($LASTEXITCODE -ne 0 -and -not (Test-Path $asked)) {
    Set-Content -Path $asked -Value (Get-Date -Format s)
    try { Start-Process netsh.exe -Verb RunAs -WindowStyle Hidden -ArgumentList "advfirewall firewall add rule name=$FeedRule dir=in action=allow protocol=TCP localport=8769 remoteip=$((@($MacIp, $PiIp) | Where-Object { $_ }) -join ',')"; Log 'asked Windows to let the Mac and the Pi reach the text feed' }
    catch { Log "the text feed's firewall rule wasn't added: $_" }
  }
}
function Allow-Mac([bool]$manual) {
  if (-not $MacIp) { if ($manual) { Notify 'Set SB_MAC_IP to your Mac''s address first.' }; return }
  & netsh.exe advfirewall firewall show rule name=$SyncRule *> $null
  if ($LASTEXITCODE -eq 0) { if ($manual) { Notify 'Your Mac can already sync.' }; return }
  $asked = Join-Path $Pipeline 'mac-sync-asked.txt'
  if (-not $manual -and (Test-Path $asked)) { return }   # asked once already: the tray menu asks again
  Set-Content -Path $asked -Value (Get-Date -Format s)
  try {
    Start-Process netsh.exe -Verb RunAs -WindowStyle Hidden -ArgumentList "advfirewall firewall add rule name=$SyncRule dir=in action=allow protocol=TCP localport=$SyncPort remoteip=$MacIp"
    Log 'asked Windows to let the Mac through the firewall'
  } catch { Log "the Mac's firewall rule wasn't added: $_" }
}

# what's coming up (Canvas, new notes and transcripts, read by the local model) into .pipeline\upcoming.json and the
# Upcoming note, with a copy in Documents\Atlas for the daily check-in, and makes a study pack for each new lecture recording. Every 15 minutes, in the background.
$UpcomingMinutes = 15
function Update-Upcoming {
  $up = Join-Path $Repo 'scripts\upcoming.mjs'
  $docs = [Environment]::GetFolderPath('MyDocuments')
  $argv = "`"$up`" --vault `"$(Join-Path $Base 'ChatGPT notes')`" --store `"$(Join-Path $Pipeline 'upcoming.json')`" " +
          "--canvas-index `"$(Join-Path $Pipeline 'canvas\canvas-index.json')`" --mirror `"$(Join-Path $docs 'Atlas\upcoming.json')`""
  Start-Process node -WindowStyle Hidden -WorkingDirectory $Pipeline -ArgumentList $argv `
    -RedirectStandardOutput (Join-Path $Pipeline 'upcoming.log') -RedirectStandardError (Join-Path $Pipeline 'upcoming.err.log')
}

function Notify($text) { $tray.ShowBalloonTip(5000, 'Second Brain', $text, 'Info') }

# The ChatGPT link (scheduled task "Second Brain ChatGPT Link": a loop that starts tunnel-client.exe again about 20 s after
# it stops) starts the brain's MCP server once, when it starts. When that server's code is newer than the running link,
# stop the link so it comes back with the new tools. Claude's connector starts a fresh server per session, so it needs nothing.
$McpCode = @('brain-mcp.mjs', 'brain-core.mjs', 'upcoming-core.mjs', 'delegate.mjs', 'board.mjs', 'texts-tools.mjs')
$script:LinkRefreshedFor = $null
function Refresh-ChatGPTLink {
  $code = $McpCode | ForEach-Object { Join-Path $Repo "scripts\$_" } | Where-Object { Test-Path -LiteralPath $_ } |
    ForEach-Object { (Get-Item -LiteralPath $_).LastWriteTime } | Sort-Object | Select-Object -Last 1
  if (-not $code -or $script:LinkRefreshedFor -eq $code) { return }   # once per change, whatever the clocks say
  foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='tunnel-client.exe'" -ErrorAction SilentlyContinue)) {
    if ($p.CreationDate -and $p.CreationDate -lt $code) {
      $script:LinkRefreshedFor = $code
      & taskkill.exe /PID $p.ProcessId /T /F 2>&1 | Out-Null
      Log "restarted the ChatGPT link (it started $($p.CreationDate), before the brain tools changed at $code)"
    }
  }
}

function Check-Update([bool]$manual) {
  if (-not $manual -and $env:SB_AUTO_UPDATE -ne '1') { return }
  $fetchOut = Invoke-Git @('fetch', '--quiet', 'origin')
  if (-not $script:LastOk) { Log "fetch failed (offline, or GitHub sign-in needed): $fetchOut"; if ($manual) { Notify "Couldn't reach GitHub. See app.log." }; return }
  $old = Invoke-Git @('rev-parse', 'HEAD'); $new = Invoke-Git @('rev-parse', '@{u}')
  Log "checked: here $($old.Substring(0,7)), GitHub $($new.Substring(0,7))"
  if ($old -eq $new) { if ($manual) { Notify 'Second Brain is up to date.' }; return }
  $selfBefore = (Get-SelfHash)
  $msg = Invoke-Git @('merge', '--ff-only', '@{u}')
  if (-not $script:LastOk) { Log "can't fast-forward: $msg"; Notify 'An update is waiting, but local changes are in the way. See app.log.'; return }
  Push-Location $Repo
  Run 'npm.cmd' @('ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund') | Out-Null
  $testOut = Run 'npm.cmd' @('test')
  $tested = $script:LastOk
  if (-not $tested) {
    Invoke-Git @('reset', '--hard', $old) | Out-Null
    Run 'npm.cmd' @('ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund') | Out-Null
    Pop-Location
    Log "update $new failed its tests; stayed on $old"
    Notify 'An update failed its tests, so Second Brain kept the version you had. See app.log.'
    return
  }
  Pop-Location
  $subject = Invoke-Git @('log', '-1', '--format=%s')
  Log "updated $old -> $new ($subject)"
  # rebuild the page with the new code, in the background (the server serves it at the next reload)
  Start-Process node -WindowStyle Hidden -WorkingDirectory $Pipeline -ArgumentList '"update.mjs" --no-ai' `
    -RedirectStandardOutput (Join-Path $Pipeline 'app-rebuild.log') -RedirectStandardError (Join-Path $Pipeline 'app-rebuild.err.log')
  if ((Get-SelfHash) -ne $selfBefore) {
    Log 'the app itself changed; restarting it'
    Stop-Server; Stop-MacSync; Stop-CalFeed; Stop-TextFeed; $tray.Visible = $false; $mutex.ReleaseMutex()
    Start-Process 'wscript.exe' -ArgumentList "`"$(Join-Path $PSScriptRoot 'SecondBrainApp.vbs')`" --no-window"
    [System.Windows.Forms.Application]::Exit(); return
  }
  Start-Server
  Start-MacSync
  Start-CalFeed
  Start-TextFeed
  Notify "Updated: $subject. Reload the window to see it."
}

# tray icon: the black hole in icon.ico (a small drawn disc if the file is missing)
$IconFile = Join-Path $PSScriptRoot 'icon.ico'
$tray = New-Object System.Windows.Forms.NotifyIcon
if (Test-Path $IconFile) {
  $tray.Icon = New-Object System.Drawing.Icon($IconFile, [System.Windows.Forms.SystemInformation]::SmallIconSize)
} else {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'
  $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 170, 70))), 2, 2, 28, 28)
  $g.FillEllipse([System.Drawing.Brushes]::Black, 9, 9, 14, 14); $g.Dispose()
  $tray.Icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
# shortcuts made by an older installer show a generic globe: point them at the black hole instead
function Update-ShortcutIcons {
  if (-not (Test-Path $IconFile)) { return }
  $shell = New-Object -ComObject WScript.Shell
  foreach ($dir in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Startup'))) {
    $path = Join-Path $dir 'Second Brain.lnk'
    if (-not (Test-Path $path)) { continue }
    $lnk = $shell.CreateShortcut($path)
    if ($lnk.IconLocation -ne "$IconFile,0") { $lnk.IconLocation = "$IconFile,0"; $lnk.Save(); Log "set the icon of $path" }
  }
}
try { Update-ShortcutIcons } catch { Log "couldn't update the shortcut icons: $_" }
$tray.Text = 'Second Brain'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.Items.Add('Open Second Brain', $null, { Open-Window }) | Out-Null
$menu.Items.Add('Check for updates now', $null, { try { Check-Update $true } catch { Log "check failed: $_" } }) | Out-Null
$menu.Items.Add('Update my notes', $null, { Start-Process (Join-Path $Base 'Update Second Brain.cmd') -WorkingDirectory $Base }) | Out-Null
$menu.Items.Add("What's coming up", $null, { Update-Upcoming; Start-Process notepad.exe (Join-Path $Base 'ChatGPT notes\Upcoming.md') }) | Out-Null
$menu.Items.Add('Let my Mac sync', $null, { try { Allow-Mac $true } catch { Log "allow failed: $_" } }) | Out-Null
$menu.Items.Add('Show log', $null, { Start-Process notepad.exe $Log }) | Out-Null
$menu.Items.Add('-') | Out-Null
$menu.Items.Add('Quit', $null, { Stop-Server; Stop-MacSync; Stop-CalFeed; Stop-TextFeed; $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() }) | Out-Null
$tray.ContextMenuStrip = $menu
$tray.add_DoubleClick({ Open-Window })
$tray.Visible = $true

Log 'started'
Start-Server
Start-MacSync
Start-CalFeed
Start-TextFeed
try { Allow-Mac $false } catch { Log "allow failed: $_" }
if ($args -notcontains '--no-window') { Open-Window }
try { Check-Update $false } catch { Log "check failed: $_" }
try { Refresh-ChatGPTLink } catch { Log "ChatGPT link refresh failed: $_" }
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = $CheckMinutes * 60 * 1000
$timer.add_Tick({
  try { Check-Update $false } catch { Log "check failed: $_" }
  try { Refresh-ChatGPTLink } catch { Log "ChatGPT link refresh failed: $_" }
})
$timer.Start()
Update-Upcoming
$upTimer = New-Object System.Windows.Forms.Timer
$upTimer.Interval = $UpcomingMinutes * 60 * 1000
$upTimer.add_Tick({ Update-Upcoming })
$upTimer.Start()
# watchdog: the window's timers once stopped ticking after an update and nothing noticed. The tray beats a heartbeat file
# every minute; a small hidden helper restarts the app (through the same .vbs the Startup shortcut runs) if it goes stale.
$Heartbeat = Join-Path $Pipeline 'app.heartbeat'
# the heartbeat names the app that wrote it, so a watchdog can tell its app was replaced (an update) from its app dying
function Beat { try { Set-Content -Path $Heartbeat -Value "$PID $(Get-Date -Format s)" } catch {} }
Beat
$beatTimer = New-Object System.Windows.Forms.Timer
$beatTimer.Interval = 60 * 1000
$beatTimer.add_Tick({ Beat })
$beatTimer.Start()
$watch = @'
param($ParentId, $Beat, $Vbs, $Log)
while ($true) {
  Start-Sleep -Seconds 60
  if (-not (Get-Process -Id $ParentId -ErrorAction SilentlyContinue)) {
    # a normal quit deletes the heartbeat; if it is still there the app died, so bring it back, unless a newer app wrote
    # it (an update restarted the app, and that app has its own watchdog)
    $owner = "$(Get-Content $Beat -TotalCount 1 -ErrorAction SilentlyContinue)".Split(' ')[0]
    if ((Test-Path $Beat) -and (-not $owner -or $owner -eq "$ParentId" -or $owner -notmatch '^\d+$')) {
      Add-Content $Log ('{0:yyyy-MM-dd HH:mm:ss} the app is gone without quitting; restarting it' -f (Get-Date))
      Remove-Item $Beat -Force -ErrorAction SilentlyContinue
      Start-Process wscript.exe -ArgumentList ('"' + $Vbs + '" --no-window')
    }
    exit
  }
  $item = Get-Item $Beat -ErrorAction SilentlyContinue
  if (-not $item -or ((Get-Date) - $item.LastWriteTime).TotalMinutes -lt 12) { continue }
  # game mode suspends the app on purpose; a suspended app is not a stalled one, so leave it alone
  $th = @((Get-Process -Id $ParentId -ErrorAction SilentlyContinue).Threads)
  if ($th.Count -gt 0 -and -not ($th | Where-Object { $_.WaitReason -ne 'Suspended' })) { continue }
  Add-Content $Log ('{0:yyyy-MM-dd HH:mm:ss} the app stopped responding (no heartbeat for 12 minutes); restarting it' -f (Get-Date))
  Get-CimInstance Win32_Process -Filter "ParentProcessId=$ParentId" | Where-Object Name -eq 'node.exe' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Stop-Process -Id $ParentId -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
  Start-Process wscript.exe -ArgumentList ('"' + $Vbs + '" --no-window')
  exit
}
'@
$watchFile = Join-Path $env:TEMP 'second-brain-watchdog.ps1'
Set-Content -Path $watchFile -Value $watch
# started through WMI so it is not a child of the app: game mode suspends the app's children, which froze the watchdog too
$watchCmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" {1} "{2}" "{3}" "{4}"' -f $watchFile, $PID, $Heartbeat, (Join-Path $PSScriptRoot 'SecondBrainApp.vbs'), $Log
$made = $null
try { $made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $watchCmd } } catch {}
if (-not $made -or $made.ReturnValue -ne 0) { Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $watchFile + '"'), $PID, ('"' + $Heartbeat + '"'), ('"' + (Join-Path $PSScriptRoot 'SecondBrainApp.vbs') + '"'), ('"' + $Log + '"') }
[System.Windows.Forms.Application]::Run()
Remove-Item $Heartbeat -Force -ErrorAction SilentlyContinue
Stop-Server
Stop-MacSync
Stop-CalFeed
Stop-TextFeed
$tray.Dispose()
