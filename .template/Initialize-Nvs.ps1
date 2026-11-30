# Copyright (c) 2026 Marcin Polewski
# SPDX-License-Identifier: MIT

<#
.SYNOPSIS
    Sets up the Node.js version selector nvs in the bash and PowerShell profiles, once per PC.

.DESCRIPTION
    From the project template; template updates replace this file. First makes sure nvs is installed: when the nvs
    home holds no nvs.ps1, it runs install-nvs.sh in this folder on Linux and macOS, which installs nvs pinned to a
    release's commit, and on Windows it throws the winget command for the same release (winget install --id
    jasongin.nvs -e --version 1.7.1). Then adds a block, between the markers
    "# >>> nvs (project-template) >>>" and "# <<< nvs (project-template) <<<", to ~/.bashrc (bash, including Git Bash)
    and to the PowerShell profile for all hosts. The bash block loads nvs.sh; the PowerShell block makes nvs.ps1 the nvs
    command, never dot-sourcing it, since nvs.ps1 takes nvs's arguments and, run without any, opens nvs's interactive
    menu. In a file that holds both markers, it replaces the lines between them with the block's when they differ; a
    file that holds only the first marker, and a PowerShell profile that names nvs.ps1 outside the markers (the Windows
    installer's own line), are left alone, so running it again changes nothing. Last, it installs the Node.js version
    named in the project's .node-version, through nvs.ps1 as the nvs command, and links it as the default.
    Each step prints one line saying what it did or that it was already set up.
    Use-Node.ps1, use-node.sh and install-nvs.sh in this folder share the nvs home lookup, because each script runs on
    its own; change them together. The winget --version and install-nvs.sh's NVS_TAG name the same nvs release.

.PARAMETER NvsHome
    The nvs home. Defaults to $env:NVS_HOME when set, else $env:LOCALAPPDATA\nvs on Windows, else ~/.nvs.

.PARAMETER HomeDirectory
    The folder holding .bashrc. Defaults to the user's home.

.PARAMETER ProfilePath
    The PowerShell profile to change. Defaults to $PROFILE.CurrentUserAllHosts; where $PROFILE is null, as in some
    non-interactive hosts, Documents/PowerShell/profile.ps1 under -HomeDirectory on Windows, else
    .config/powershell/profile.ps1 under it.

.PARAMETER SkipNode
    Sets up the profiles only; installs no Node.js version.

.EXAMPLE
    ./.template/Initialize-Nvs.ps1
#>
[CmdletBinding()]
param([string]$NvsHome, [string]$HomeDirectory = $HOME, [string]$ProfilePath, [switch]$SkipNode)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $NvsHome) {
    $NvsHome = if ($env:NVS_HOME) { $env:NVS_HOME }
    elseif ($IsWindows) { Join-Path $env:LOCALAPPDATA 'nvs' }
    else { Join-Path $HOME '.nvs' }
}
if (-not $ProfilePath) {
    # $PROFILE is null in some non-interactive hosts.
    $ProfilePath = if ($PROFILE) { $PROFILE.CurrentUserAllHosts }
    elseif ($IsWindows) { Join-Path $HomeDirectory 'Documents/PowerShell/profile.ps1' }
    else { Join-Path $HomeDirectory '.config/powershell/profile.ps1' }
}

$marker = '# >>> nvs (project-template) >>>'
$markerEnd = '# <<< nvs (project-template) <<<'
$nvsScript = Join-Path $NvsHome 'nvs.ps1'

# 1. nvs itself: install-nvs.sh installs it, pinned to a release's commit, on Linux and macOS; on Windows, winget does.
if (-not (Test-Path -LiteralPath $nvsScript)) {
    if ($IsWindows) {
        throw "nvs is not installed: $nvsScript does not exist. Install it with: winget install --id jasongin.nvs -e --version 1.7.1"
    }
    $installer = Join-Path $PSScriptRoot 'install-nvs.sh'
    $env:NVS_HOME = $NvsHome
    bash $installer
    if ($LASTEXITCODE -or -not (Test-Path -LiteralPath $nvsScript)) {
        $global:LASTEXITCODE = 0
        throw "nvs is not installed: $nvsScript does not exist, and $installer could not install it."
    }
    "Installed nvs in $NvsHome."
}

# 2. Appends a block to a file; in a file that holds both markers, replaces the lines between them with the block's when
# they differ, and leaves a file that holds only the first marker alone; says which.
function Add-Block {
    param([string]$Path, [string]$Text)
    $current = if (Test-Path -LiteralPath $Path) { [IO.File]::ReadAllText($Path) } else { '' }
    $start = $current.IndexOf($marker)
    $end = if ($start -ge 0) { $current.IndexOf($markerEnd, $start) } else { -1 }
    if ($end -ge 0) {
        $end += $markerEnd.Length
        if (($current.Substring($start, $end - $start) -replace '\r\n', "`n") -ceq $Text) {
            "Already set up: $Path"
            return
        }
        [IO.File]::WriteAllText($Path, $current.Substring(0, $start) + $Text + $current.Substring($end), [Text.UTF8Encoding]::new($false))
        "Updated the nvs block in $Path"
        return
    }
    if ($start -ge 0) {
        "Already set up: $Path"
        return
    }
    $folder = Split-Path -Parent $Path
    if ($folder -and -not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Path $folder -Force | Out-Null }
    [IO.File]::AppendAllText($Path, "`n$Text`n", [Text.UTF8Encoding]::new($false))
    "Added the nvs block to $Path"
}

# 3. bash, including Git Bash.
$bashBlock = @(
    $marker
    'export NVS_HOME="' + ($NvsHome -replace '\\', '/') + '"'
    '[ -s "$NVS_HOME/nvs.sh" ] && . "$NVS_HOME/nvs.sh"'
    $markerEnd
) -join "`n"
Add-Block -Path (Join-Path $HomeDirectory '.bashrc') -Text $bashBlock

# 4. PowerShell, unless the profile already loads nvs.ps1 (the Windows installer's own line).
$profileText = if (Test-Path -LiteralPath $ProfilePath) { [IO.File]::ReadAllText($ProfilePath) } else { '' }
if ($profileText -match 'nvs\.ps1' -and -not $profileText.Contains($marker)) {
    "Already set up: $ProfilePath names nvs.ps1"
}
else {
    $profileBlock = @(
        $marker
        '$env:NVS_HOME = ''' + ($NvsHome -replace "'", "''") + ''''
        'if (Test-Path "$env:NVS_HOME/nvs.ps1") { Set-Alias nvs "$env:NVS_HOME/nvs.ps1" }'
        $markerEnd
    ) -join "`n"
    Add-Block -Path $ProfilePath -Text $profileBlock
}

# 5. The project's Node.js version.
if ($SkipNode) { 'Skipped installing Node.js (-SkipNode).'; return }
$versionFile = Join-Path $PSScriptRoot '../.node-version'
if (-not (Test-Path -LiteralPath $versionFile)) { "No .node-version at $versionFile; installed no Node.js."; return }
$version = ([IO.File]::ReadAllLines($versionFile) | Select-Object -First 1).Trim()
$env:NVS_HOME = $NvsHome
# nvs.ps1 takes nvs's arguments, and run without any it opens nvs's interactive menu: it is the nvs command here.
Set-Alias -Name nvs -Value $nvsScript
$global:LASTEXITCODE = 0
nvs add $version
if (-not $? -or $LASTEXITCODE) { throw "nvs add $version failed." }
$global:LASTEXITCODE = 0
nvs link $version
if (-not $? -or $LASTEXITCODE) { throw "nvs link $version failed." }
"Installed Node.js $version with nvs and linked it as the default."
