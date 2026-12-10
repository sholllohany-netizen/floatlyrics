<#
  Streams the Windows media session ("now playing") as NDJSON - one compact JSON
  object per line - read from WinRT's GlobalSystemMediaTransportControlsSessionManager.

  Any app that reports to the OS media session shows up here: YouTube Music in any
  browser tab (browsers populate it via the Web MediaSession API), the YT Music PWA,
  Spotify, etc. That is why this app needs no browser extension.

  MUST run under Windows PowerShell 5.1 (powershell.exe). PowerShell 7 removed the
  System.Runtime.WindowsRuntime assembly this script depends on.

  All sessions are emitted and Node picks one - session selection policy lives in
  src/main/services/session-picker.js where it can be unit tested, instead of here.
#>

param(
    [int]$TickMs = 800,
    [int]$ParentPid = 0,
    [switch]$Once
)

$ErrorActionPreference = 'Stop'

# --- stdout must be real UTF-8 -------------------------------------------------
# Windows PowerShell encodes Console.Out through the console/OEM codepage even when
# stdout is redirected to a pipe, which mangles non-ASCII titles (CJK, accents) by
# the time Node reads them. Writing straight to the raw stdout stream through an
# explicit UTF-8 (no BOM) encoder bypasses that entirely.
$stdout = [Console]::OpenStandardOutput()
$writer = New-Object System.IO.StreamWriter($stdout, (New-Object System.Text.UTF8Encoding($false)))
$writer.AutoFlush = $false

function Emit([string]$json) {
    $writer.WriteLine($json)
    $writer.Flush()   # one write + one flush per tick keeps each line atomic
}

function Emit-Error([string]$message, [bool]$fatal) {
    $obj = [pscustomobject]@{ kind = 'error'; message = $message; fatal = $fatal }
    Emit ($obj | ConvertTo-Json -Compress -Depth 3)
}

# --- WinRT plumbing -----------------------------------------------------------
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
    $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
    $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
}
catch {
    Emit-Error ("WinRT load failed: " + $_.Exception.Message) $true
    $writer.Flush(); $writer.Dispose()
    exit 1
}

# WinRT async ops are not awaitable from PowerShell directly; project them onto
# Task<T> through the AsTask extension method found by reflection.
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and
        $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

if ($null -eq $asTaskGeneric) {
    Emit-Error 'AsTask extension method not found' $true
    $writer.Flush(); $writer.Dispose()
    exit 1
}

function Await($WinRtTask, $ResultType, [int]$TimeoutMs = 3000) {
    $asTask = $script:asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    if (-not $netTask.Wait($TimeoutMs)) {
        throw [System.TimeoutException]::new("WinRT operation timed out after ${TimeoutMs}ms")
    }
    return $netTask.Result
}

function Read-ThumbnailData($properties) {
    $stream = $null
    $reader = $null
    try {
        if ($null -eq $properties.Thumbnail) { return $null }
        $stream = Await ($properties.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType]) 2500
        $rawSize = [uint64]$stream.Size
        if ($rawSize -eq 0 -or $rawSize -gt 2097152) { return $null }
        $length = [int]$rawSize
        $reader = New-Object Windows.Storage.Streams.DataReader($stream)
        $loaded = [int](Await ($reader.LoadAsync([uint32]$length)) ([uint32]) 2500)
        if ($loaded -le 0) { return $null }
        $bytes = New-Object byte[] $loaded
        $reader.ReadBytes($bytes)
        $contentType = [string]$stream.ContentType
        if (-not $contentType) { $contentType = 'image/jpeg' }
        return ('data:{0};base64,{1}' -f $contentType, [Convert]::ToBase64String($bytes))
    }
    catch { return $null }
    finally {
        if ($null -ne $reader) { try { $reader.Dispose() } catch { } }
        if ($null -ne $stream) { try { $stream.Dispose() } catch { } }
    }
}
try {
    $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
}
catch {
    Emit-Error ("SessionManager request failed: " + $_.Exception.Message) $true
    $writer.Flush(); $writer.Dispose()
    exit 1
}

if ($null -eq $manager) {
    Emit-Error 'SessionManager returned null' $true
    $writer.Flush(); $writer.Dispose()
    exit 1
}

# --- foreground window (best effort, never fatal) ------------------------------
# The overlay needs to know which app is in front (and whether it fills the
# screen) so "hide on fullscreen" and "remember position per app" can work.
# Windows exposes no managed API for that, so it is read straight from user32.
#
# This block is deliberately optional: if the C# compile or the WinForms load
# fails on a machine, Read-Foreground simply returns $null for the rest of the
# session and the media stream keeps working untouched. Reporting the
# foreground window must never be able to break the lyrics.
$fgProbe = $null
try {
    Add-Type -AssemblyName System.Windows.Forms | Out-Null
    $fgProbe = Add-Type -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
[DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
'@ -Name 'FgProbe' -Namespace 'FloatLyrics' -PassThru
}
catch { $fgProbe = $null }

$fgPid = 0
$fgName = ''

# Returns $null when unavailable. Process name is cached per pid because
# GetForegroundWindow is polled on every tick and resolving a pid is the
# expensive part.
function Read-Foreground {
    if ($null -eq $script:fgProbe) { return $null }
    try {
        $h = [FloatLyrics.FgProbe]::GetForegroundWindow()
        if ($h -eq [IntPtr]::Zero) { return $null }
        $wpid = [uint32]0
        [void][FloatLyrics.FgProbe]::GetWindowThreadProcessId($h, [ref]$wpid)
        if ($wpid -ne $script:fgPid) {
            $script:fgPid = $wpid
            $script:fgName = ''
            $proc = $null
            try {
                $proc = [System.Diagnostics.Process]::GetProcessById([int]$wpid)
                $script:fgName = [string]$proc.ProcessName
            }
            catch { $script:fgName = '' }
            finally { if ($null -ne $proc) { try { $proc.Dispose() } catch { } } }
        }
        $r = New-Object FloatLyrics.FgProbe+RECT
        if (-not [FloatLyrics.FgProbe]::GetWindowRect($h, [ref]$r)) { return $null }
        # Compared against the bounds of whichever monitor the window is on, so
        # a borderless fullscreen window is detected on a secondary display too.
        # Exclude ordinary maximized windows with a title bar (WS_CAPTION = 0x00C00000),
        # which otherwise trip fullscreen detection when the Windows taskbar is set to auto-hide.
        $full = $false
        try {
            $b = [System.Windows.Forms.Screen]::FromHandle($h).Bounds
            $covers = ($r.Left -le $b.Left) -and ($r.Top -le $b.Top) -and
                      ($r.Right -ge $b.Right) -and ($r.Bottom -ge $b.Bottom)
            if ($covers) {
                $style = [FloatLyrics.FgProbe]::GetWindowLong($h, -16)
                $hasCaption = (($style -band 0x00C00000) -eq 0x00C00000)
                $isMaximized = [FloatLyrics.FgProbe]::IsZoomed($h)
                $full = -not ($hasCaption -and $isMaximized)
            }
        }
        catch { $full = $false }
        return [pscustomobject]@{ process = $script:fgName; fullscreen = $full; hwnd = [int64]$h }
    }
    catch { return $null }
}

# --- tick loop ----------------------------------------------------------------
$tick = 0
$lastArtKeys = @{}
$parentStartTicks = [int64]0
if ($ParentPid -gt 0) {
    $initParent = $null
    try {
        $initParent = [System.Diagnostics.Process]::GetProcessById($ParentPid)
        $parentStartTicks = $initParent.StartTime.Ticks
    }
    catch { $parentStartTicks = [int64]0 }
    finally { if ($null -ne $initParent) { try { $initParent.Dispose() } catch { } } }
}
while ($true) {
    $parts = New-Object 'System.Collections.Generic.List[string]'

    try {
        $sessions = $manager.GetSessions()
        foreach ($session in $sessions) {
            try {
                $playback = $session.GetPlaybackInfo()
                if ($null -eq $playback) { continue }
                $status = $playback.PlaybackStatus.ToString()
                if ($status -eq 'Closed') { continue }

                $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
                $timeline = $session.GetTimelineProperties()

                # The stamp that belongs to the position. Windows does NOT keep
                # the timeline live: it changes only when the player pushes an
                # update, so Position can be identical for tens of seconds while
                # the song keeps playing (measured: one Chrome session reported
                # the same position for 46s, then jumped +60.1s in one step).
                # Node needs this stamp to reproject the position onto "now"
                # instead of presenting a stale value as the current playhead.
                #
                # Note this lives on TimelineProperties. PlaybackInfo has no
                # LastUpdatedTime member at all - reading it always yielded null,
                # which is how the staleness stayed invisible.
                $timelineUpdatedMs = $null
                try {
                    $tlTicks = $timeline.LastUpdatedTime.UtcDateTime.Ticks
                    if ($tlTicks -gt 0) {
                        $timelineUpdatedMs = [int64]($tlTicks / 10000 - 62135596800000)
                    }
                }
                catch { }

                $aumid = [string]$session.SourceAppUserModelId
                $artKey = '{0}|{1}|{2}' -f $aumid, [string]$props.Title, [string]$props.Artist
                $artData = $null
                if ($lastArtKeys[$aumid] -ne $artKey) {
                    $artData = Read-ThumbnailData $props
                    if ($lastArtKeys.Count -gt 64) { $lastArtKeys.Clear() }
                    $lastArtKeys[$aumid] = $artKey
                }
                $emitMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $obj = [pscustomobject]@{
                    id                = ('{0}:{1}' -f $parts.Count, $aumid)
                    aumid             = $aumid
                    title             = [string]$props.Title
                    artist            = [string]$props.Artist
                    album             = [string]$props.AlbumTitle
                    albumArtist       = [string]$props.AlbumArtist
                    positionSec       = [double]$timeline.Position.TotalSeconds
                    endTimeSec        = [double]$timeline.EndTime.TotalSeconds
                    status            = $status
                    timelineUpdatedMs = $timelineUpdatedMs
                    emitMs            = $emitMs
                    # Playback speed, when the player exposes it. Without this a
                    # 1.25x video drifted the lyric 25% further behind on every
                    # reprojection.
                    playbackRate      = [double]$playback.PlaybackRate
                    artData           = $artData
                }
                # Each session is serialized on its own and the array is joined by
                # hand: ConvertTo-Json unwraps single-element arrays into a bare
                # object on PS 5.1, which would break the "sessions is always an
                # array" contract Node relies on.
                $parts.Add(($obj | ConvertTo-Json -Compress -Depth 3))
            }
            catch {
                # One unreadable session must not take down the whole tick.
                continue
            }
        }
    }
    catch {
        Emit-Error ("tick failed: " + $_.Exception.Message) $false
    }

    # Header built by hand (all values are integers we control) so "sessions"
    # appears exactly once - serializing a placeholder object and appending the
    # real array would emit a duplicate key.
    $fg = Read-Foreground
    if ($null -eq $fg) { $fgJson = 'null' } else { $fgJson = ($fg | ConvertTo-Json -Compress -Depth 2) }
    $head = '{"kind":"smtc","tick":' + $tick + ',"foreground":' + $fgJson + ',"tsMs":' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Emit ($head + ',"sessions":[' + [string]::Join(',', $parts.ToArray()) + ']}')

    $tick++
    if ($Once) { break }

    # Exit if the supervising Node process is gone, so this script never lingers
    # as an orphan after a crash or a hard kill.
    #
    # "The PID exists" is not enough: Windows reuses PIDs, and a reused one made
    # this loop believe its parent was still alive after the app had been killed
    # during an install. Two samplers then ran side by side - double the CPU and
    # two writers on the same output - until they were killed by hand. The name
    # check is what tells a recycled PID from the real parent.
    if ($ParentPid -gt 0) {
        $alive = $true
        $p = $null
        try {
            $p = [System.Diagnostics.Process]::GetProcessById($ParentPid)
            if ($p.HasExited) {
                $alive = $false
            } elseif ($parentStartTicks -gt 0) {
                $alive = ($p.StartTime.Ticks -eq $parentStartTicks)
            } else {
                $alive = ($p.ProcessName -like 'FloatLyrics*' -or $p.ProcessName -like 'electron*')
            }
        }
        catch { $alive = $false }
        finally { if ($null -ne $p) { try { $p.Dispose() } catch { } } }
        if (-not $alive) { break }
    }

    Start-Sleep -Milliseconds $TickMs
}

$writer.Flush()
$writer.Dispose()






