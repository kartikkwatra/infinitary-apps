# A job step's shell on a GitHub-hosted Windows machine (sign-in.ps1): runs the
# step as the standard person, at their desktop, and gives back its output and
# exit code. Task Scheduler starts it, since only it puts a program into
# another person's session with that person's own rights.
param([Parameter(Mandatory)][string]$Script)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$name = 'person'
$dir = Join-Path $env:RUNNER_TEMP ('person-step-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
Copy-Item -LiteralPath $Script -Destination (Join-Path $dir 'step.ps1')

# The job's variables go along, but what names the person and their folders
# stays theirs, and the folders sign-in.ps1 took off the machine's search path
# stay off.
$theirs = 'USERNAME', 'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME',
  'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'SESSIONNAME', 'CLIENTNAME', 'LOGONSERVER', 'PSModulePath'
$away = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'path-away.txt') -Encoding UTF8)
$env:Path = ($env:Path -split ';' | Where-Object { $_ -and $away -notcontains $_ -and -not $_.StartsWith($env:USERPROFILE, 'OrdinalIgnoreCase') }) -join ';'
$vars = @{}
Get-ChildItem Env: | Where-Object { $theirs -notcontains $_.Name } | ForEach-Object { $vars[$_.Name] = $_.Value }
@{ folder = (Get-Location).ProviderPath; vars = $vars } | ConvertTo-Json -Depth 3 |
  Set-Content -LiteralPath (Join-Path $dir 'start.json') -Encoding UTF8

@'
$code = 1
try {
  $start = Get-Content -LiteralPath "$PSScriptRoot\start.json" -Raw -Encoding UTF8 | ConvertFrom-Json
  # Windows' own call: .NET Framework's takes an empty value as none and drops the variable.
  Add-Type -Namespace Person -Name Native -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool SetEnvironmentVariable(string name, string value);'
  foreach ($var in $start.vars.PSObject.Properties) {
    if (-not [Person.Native]::SetEnvironmentVariable($var.Name, [string]$var.Value)) { throw "could not set $($var.Name)" }
  }
  Set-Location -LiteralPath $start.folder
  & cmd.exe /d /c "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSScriptRoot\step.ps1`" > `"$PSScriptRoot\output.log`" 2>&1"
  $code = $LASTEXITCODE
} finally {
  Set-Content -LiteralPath "$PSScriptRoot\code.part" $code
  Rename-Item -LiteralPath "$PSScriptRoot\code.part" 'code'
}
'@ | Set-Content -LiteralPath (Join-Path $dir 'start.ps1') -Encoding UTF8

$task = Split-Path $dir -Leaf
Register-ScheduledTask -TaskName $task `
  -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$dir\start.ps1`"") `
  -Principal (New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\$name" -LogonType Interactive -RunLevel Limited) `
  -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -Priority 4) | Out-Null
Start-ScheduledTask -TaskName $task

$output = Join-Path $dir 'output.log'
$codeFile = Join-Path $dir 'code'
$console = [Console]::OpenStandardOutput()
$shown = 0
function Show-Output {
  if (-not (Test-Path -LiteralPath $output)) { return }
  $file = [IO.File]::Open($output, 'Open', 'Read', 'ReadWrite,Delete')
  try {
    $null = $file.Seek($script:shown, 'Begin')
    $file.CopyTo($console)
    $console.Flush()
    $script:shown = $file.Position
  } finally { $file.Dispose() }
}
$idle = 0
while (-not (Test-Path -LiteralPath $codeFile)) {
  Show-Output
  Start-Sleep -Milliseconds 500
  # A task that ended, or never started, writes no code.
  if ((Get-ScheduledTask -TaskName $task).State -eq 'Running') { $idle = 0 } else { $idle++ }
  if ($idle -ge 40) {
    Show-Output
    "::error title=The step never ran as the standard person::Task Scheduler answered $((Get-ScheduledTaskInfo -TaskName $task).LastTaskResult)."
    exit 1
  }
}
Show-Output
exit [int](Get-Content -LiteralPath $codeFile)
