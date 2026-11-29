# Keep-awake helper for the dev-team pipeline (zero dependencies).
#
# Holds the Windows "system required" power request for as long as this
# process lives, so the machine never enters standby while the pipeline is
# running. Seen live 2026-11-07: Windows put the PC into standby at ~04:19
# and the pipeline sat frozen for 5h25m until the human returned.
#
# Safety properties:
# - ES_CONTINUOUS is bound to this thread; the OS clears the request
#   automatically when the process exits — a crashed orchestrator can never
#   leave the machine stuck awake.
# - The display may still turn off (ES_DISPLAY_REQUIRED is NOT set).
# - Self-defense against a leaked helper (orchestrator killed hard): if the
#   orchestrator's heartbeat goes stale for 15 min while the machine is
#   awake, this helper exits and lets the OS sleep normally. 15 min is safe:
#   the pipeline refreshes its heartbeat at least every ~4 min while alive.
# - During system sleep all timers freeze, so a stale heartbeat while asleep
#   causes no false exit.

Add-Type -Namespace Win32 -Name Power -MemberDefinition `
  '[DllImport("kernel32.dll", SetLastError = true)] public static extern uint SetThreadExecutionState(uint esFlags);'

$ES_CONTINUOUS = 0x80000000
$ES_SYSTEM_REQUIRED = 0x00000001

$heart = Join-Path $PSScriptRoot "..\state\heartbeat.json"

[void][Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)

while ($true) {
  Start-Sleep -Seconds 60
  # Refresh the request (harmless; covers any OS-side reset).
  [void][Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)
  try {
    if (Test-Path $heart) {
      $hb = Get-Content $heart -Raw | ConvertFrom-Json
      if ($hb.at) {
        $ageSec = ([DateTimeOffset]::UtcNow - [DateTimeOffset]::Parse($hb.at)).TotalSeconds
        if ($ageSec -gt 900) { exit 0 }  # orchestrator gone — release the machine
      }
    } else {
      exit 0  # no heartbeat file — orchestrator state was reset/wiped
    }
  } catch {
    # Never die on a heartbeat read problem; sleep prevention is the priority.
  }
}
