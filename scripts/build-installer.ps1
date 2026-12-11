$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$release = Join-Path $root 'release'
$payload = Join-Path $release 'ArcDeckStudio-win64'
if (!(Test-Path -LiteralPath $payload -PathType Container) -or
    !(Test-Path -LiteralPath (Join-Path $payload 'ArcDeckStudio.exe') -PathType Leaf)) {
    throw 'Missing release/ArcDeckStudio-win64/ArcDeckStudio.exe. Run node scripts/package-release.mjs first.'
}

$package = Get-Content -LiteralPath (Join-Path $root 'desktop\package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$version = $package.version
if ($version -notmatch '^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$') {
    throw 'Invalid or missing version in desktop/package.json.'
}

$iscc = @(
    (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe')
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
    (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe')
) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$iscc) {
    $iscc = (Get-Command ISCC.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
}
if (!$iscc) {
    throw 'Inno Setup 6 was not found. Install it with: winget install -e --id JRSoftware.InnoSetup --silent --accept-package-agreements --accept-source-agreements'
}

$script = Join-Path $root 'installer\ArcDeckStudio.iss'
& $iscc "/DStudioVersion=$version" $script
if ($LASTEXITCODE -ne 0) {
    throw "ISCC failed with exit code $LASTEXITCODE."
}

$output = Get-Item -LiteralPath (Join-Path $release "ArcDeckStudio-Setup-$version.exe")
Write-Host "[installer] $($output.FullName) ($($output.Length) bytes)"
