# Makes a GitHub-hosted Windows machine the PC the installer's checks need
# (docs/windows.md, "The checks"): no Git, no Visual C++ runtime, none of the
# image's developer tools on the search path, and a standard person signed in at a desktop of their own. Runs once a job, as the
# machine's administrator; person-step.ps1 then runs the job's steps as that
# person.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Set-Value([string]$Key, [string]$Name, $Value) {
  if (-not (Test-Path -LiteralPath $Key)) { New-Item -Path $Key -Force | Out-Null }
  New-ItemProperty -LiteralPath $Key -Name $Name -Value $Value -PropertyType DWord -Force | Out-Null
}

# Git's folder and its uninstall entry both go: Git's own installer reads the
# entry and would put the person's Git back where it names.
foreach ($dir in "$env:ProgramFiles\Git", "${env:ProgramFiles(x86)}\Git") {
  if (Test-Path -LiteralPath $dir) { Rename-Item -LiteralPath $dir -NewName 'Git-away' }
}
foreach ($root in 'HKLM:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node') {
  foreach ($key in 'GitForWindows', 'Microsoft\Windows\CurrentVersion\Uninstall\Git_is1') {
    if (Test-Path -LiteralPath "$root\$key") { Remove-Item -LiteralPath "$root\$key" -Recurse }
  }
}
# Renamed rather than deleted: Windows renames a library a program has loaded.
$runtime = 'vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'msvcp140_1.dll'
foreach ($file in $runtime) {
  $path = Join-Path $env:SystemRoot "System32\$file"
  if (Test-Path -LiteralPath $path) {
    & takeown.exe /F $path /A | Out-Null
    & icacls.exe $path /grant '*S-1-5-32-544:F' /Q | Out-Null
    Rename-Item -LiteralPath $path -NewName "$file.away"
  }
}
# The image's tools each put a folder on the machine's search path, and some
# carry a Visual C++ runtime of their own that any program would then load.
# The runner keeps the path it started with, so person-step.ps1 reads the
# list of what went.
$steps = Join-Path $env:SystemDrive 'person-step'
New-Item -ItemType Directory -Path $steps | Out-Null
$folders = [Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';' | Where-Object { $_ }
$away = @($folders | Where-Object { -not $_.StartsWith($env:SystemRoot, 'OrdinalIgnoreCase') })
[Environment]::SetEnvironmentVariable('Path', (@($folders | Where-Object { $away -notcontains $_ }) -join ';'), 'Machine')
Set-Content -LiteralPath (Join-Path $steps 'path-away.txt') -Value $away -Encoding UTF8
"Took off the machine's search path:"
foreach ($dir in $away) {
  $carries = @($runtime | Where-Object { Test-Path -LiteralPath (Join-Path $dir $_) })
  if ($carries) { "  $dir, which carries $($carries -join ', ')" } else { "  $dir" }
}
# Windows' question about a new listener takes no input a program sends.
Set-NetFirewallProfile -All -NotifyOnListen False

$name = 'person'
$bytes = New-Object byte[] 24
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$password = 'Aa1!' + [Convert]::ToBase64String($bytes).Replace('/', 'x').Replace('+', 'y')
Write-Host "::add-mask::$password"
New-LocalUser -Name $name -Password (ConvertTo-SecureString $password -AsPlainText -Force) -PasswordNeverExpires | Out-Null
# Users, and Remote Desktop Users for the sign-in below; never Administrators.
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $name
Add-LocalGroupMember -SID 'S-1-5-32-555' -Member $name

# The steps' files are the person's to read and write.
foreach ($dir in (Split-Path $env:GITHUB_WORKSPACE), $env:RUNNER_TEMP) {
  & icacls.exe $dir /grant "${name}:(OI)(CI)M" /Q | Out-Null
  if ($LASTEXITCODE) { throw "icacls $dir failed: $LASTEXITCODE" }
}
# The steps name their shell by this path, whatever folder they work in.
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'person-step.ps1') -Destination $steps

# A first sign-in goes straight to the desktop.
Set-Value 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' EnableFirstLogonAnimation 0
Set-Value 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE' DisablePrivacyExperience 1

# The runner's own session holds the console and cannot end, so the person
# signs in beside it, over Remote Desktop from the machine to itself. A
# minimized client would stop the desktop's drawing.
Set-Value 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server' fDenyTSConnections 0
Set-Value 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' UserAuthentication 0
Set-Value 'HKCU:\Software\Microsoft\Terminal Server Client' AuthenticationLevelOverride 0
Set-Value 'HKCU:\Software\Microsoft\Terminal Server Client' RemoteDesktop_SuppressWhenMinimized 2
Start-Service TermService
# mstsc refuses 127.0.0.1 as this same computer.
$here = '127.0.0.2'
& cmdkey.exe /generic:"TERMSRV/$here" /user:"$env:COMPUTERNAME\$name" /pass:"$password" | Out-Null
Start-Process mstsc.exe -ArgumentList "/v:$here", '/w:1600', '/h:1000'

$deadline = (Get-Date).AddMinutes(4)
do {
  Start-Sleep -Seconds 2
  $desktop = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" |
    Where-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User -eq $name }
} until ($desktop -or (Get-Date) -gt $deadline)
& cmdkey.exe /delete:"TERMSRV/$here" | Out-Null
if (-not $desktop) {
  & qwinsta.exe
  throw "no desktop for the standard person after 4 minutes"
}
"The standard person's desktop is in session $($desktop.SessionId)."
