param(
  [Parameter(Mandatory=$true)][ValidateSet('previous','toggle','next')][string]$Command,
  [string]$Aumid = ''
)
$ErrorActionPreference = 'Stop'
$stdout = [Console]::OpenStandardOutput()
$writer = New-Object System.IO.StreamWriter($stdout, (New-Object System.Text.UTF8Encoding($false)))
$writer.AutoFlush = $true
function Emit([object]$value) { $writer.WriteLine(($value | ConvertTo-Json -Compress -Depth 3)) }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function Await($op, $type, [int]$TimeoutMs = 3000) {
    $task = $script:asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait($TimeoutMs)) { throw [System.TimeoutException]::new('WinRT timeout') }
    return $task.Result
  }
  $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $sessions = @($manager.GetSessions())
  $session = $null
  if ($Aumid) { $session = $sessions | Where-Object { [string]$_.SourceAppUserModelId -eq $Aumid } | Select-Object -First 1 }
  if ($null -eq $session) { $session = $sessions | Where-Object { $pb = $_.GetPlaybackInfo(); $null -ne $pb -and $pb.PlaybackStatus.ToString() -eq 'Playing' } | Select-Object -First 1 }
  if ($null -eq $session) { $session = $sessions | Select-Object -First 1 }
  if ($null -eq $session) { Emit ([pscustomobject]@{ ok=$false; error='no-session' }); exit 0 }
  $result = $false
  switch ($Command) {
    'previous' { $result = Await ($session.TrySkipPreviousAsync()) ([bool]) }
    'next' { $result = Await ($session.TrySkipNextAsync()) ([bool]) }
    'toggle' {
      $pb = $session.GetPlaybackInfo()
      $status = if ($null -ne $pb) { $pb.PlaybackStatus.ToString() } else { '' }
      if ($status -eq 'Playing') { $result = Await ($session.TryPauseAsync()) ([bool]) }
      else { $result = Await ($session.TryPlayAsync()) ([bool]) }
    }
  }
  Emit ([pscustomobject]@{ ok=[bool]$result; command=$Command })
}
catch {
  Emit ([pscustomobject]@{ ok=$false; error=$_.Exception.Message })
  exit 1
}
$writer.Dispose()
