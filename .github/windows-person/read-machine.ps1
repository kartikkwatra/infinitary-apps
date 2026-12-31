# Read as the standard person: the machine is the one the installer's checks
# need, or the job stops before it installs anything (sign-in.ps1).
$ErrorActionPreference = 'Stop'
$wrong = @()
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
# The group itself, not only this process's rights: an administrator's
# unelevated process carries it for deny only.
if ((& whoami.exe /groups) -match 'S-1-5-32-544') { $wrong += "$env:USERNAME is an administrator" }
$session = (Get-Process -Id $PID).SessionId
if (-not (Get-Process explorer | Where-Object SessionId -eq $session)) { $wrong += "no Explorer in session $session" }
$machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
foreach ($dir in $machinePath -split ';' | Where-Object { $_ }) {
  if (Test-Path -LiteralPath (Join-Path ([Environment]::ExpandEnvironmentVariables($dir)) 'git.exe') -ErrorAction SilentlyContinue) { $wrong += "Git in $dir" }
}
foreach ($dir in "$env:ProgramFiles\Git", "${env:ProgramFiles(x86)}\Git", "$env:LOCALAPPDATA\Programs\Git") {
  if (Test-Path -LiteralPath $dir) { $wrong += "Git in $dir" }
}
# Windows looks for a program's library in System32 and then along this path.
$reached = @(Join-Path $env:SystemRoot 'System32') + ("$machinePath;$env:Path" -split ';' | Where-Object { $_ })
foreach ($dir in $reached | Select-Object -Unique) {
  foreach ($file in 'vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'msvcp140_1.dll') {
    if (Test-Path -LiteralPath (Join-Path ([Environment]::ExpandEnvironmentVariables($dir)) $file) -ErrorAction SilentlyContinue) { $wrong += "$file in $dir" }
  }
}
$os = Get-CimInstance Win32_OperatingSystem
"$($me.Identity.Name), a standard person in session $session on $($os.Caption) $($os.Version), $env:PROCESSOR_ARCHITECTURE"
if ($wrong) { throw ($wrong -join '; ') }
