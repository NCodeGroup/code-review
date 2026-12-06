# Copyright (c) 2026 Marcin Polewski
# SPDX-License-Identifier: MIT

<#
.SYNOPSIS
    Installs the project's tools and packages in its dev container, as .github/workflows/copilot-setup-steps.yml does
    for the Copilot cloud agent.

.DESCRIPTION
    From the project template; template updates replace this file. .devcontainer/devcontainer.json runs it once, when
    the container is created, from the repository root: in a GitHub Codespace or VS Code's Dev Containers. It runs the
    steps the Copilot setup runs for the stack, in the same order, each run line as that workflow writes it and under
    the same hashFiles() condition, which Test-HashFiles applies here (the template's ADR-0062, in
    docs/decisions/project-template/). The template's tests fail when the two drift apart.
    The workflow's Node.js setup has a stand-in here: .template/Initialize-Nvs.ps1 installs the .node-version release
    with nvs and sets up the bash and PowerShell profiles to use it.
    The workflow's pnpm setup has one too: pnpm comes from npm.
    A step the project adds to copilot-setup-steps.yml doesn't reach this script: add it to devcontainer.json's
    postCreateCommand, which is the project's.

.EXAMPLE
    pwsh -NoProfile -File .template/Initialize-DevContainer.ps1
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)

# True when a file matches one of the patterns, as GitHub's hashFiles() finds one: a pattern that starts with **/
# matches the rest in any folder but .git and node_modules, and any other pattern matches at the repository root.
function Test-HashFiles([string[]]$Pattern) {
    foreach ($p in $Pattern) {
        $found = if ($p.StartsWith('**/')) {
            Get-ChildItem -Recurse -File -Force -Filter $p.Substring(3) -ErrorAction Ignore | Where-Object { $_.FullName -notmatch '[\\/](\.git|node_modules)[\\/]' }
        }
        else {
            Get-ChildItem -File -Force -Path $p -ErrorAction Ignore
        }
        if ($found) { return $true }
    }
    $false
}

# The Node.js .node-version names, with nvs, on PATH here and in every shell the container opens. nvs runs commands
# that fail on purpose, such as a check for a release it hasn't installed yet, so their exit codes are left to it.
& {
    $PSNativeCommandUseErrorActionPreference = $false
    ./.template/Initialize-Nvs.ps1
    . ./.template/Use-Node.ps1
}
# The pnpm version package.json's packageManager field names, else the latest (ADR-0202).
if (Test-HashFiles 'package.json') {
    $packageManager = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).packageManager
    $pnpm = if ("$packageManager" -cmatch '^pnpm@([^+\s]+)') { "pnpm@$($Matches[1])" } else { 'pnpm' }
    npm install --global $pnpm
}
if (Test-HashFiles 'pnpm-lock.yaml') {
    pnpm install --frozen-lockfile
}
