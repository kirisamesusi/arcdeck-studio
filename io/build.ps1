param(
    [string] $Zig = 'zig',
    [string] $Output = (Join-Path $PSScriptRoot 'out')
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$native = Join-Path $root 'desktop\native\bin'
$sdk = Join-Path $root 'third_party\webview2\build\native'
$localZig = Join-Path $root '..\Codex\2026-10-26\new-chat\work\zig\zig-x86_64-windows-0.15.2\zig.exe'
if ($Zig -eq 'zig' -and !(Get-Command zig -ErrorAction SilentlyContinue) -and (Test-Path -LiteralPath $localZig)) {
    $Zig = (Resolve-Path -LiteralPath $localZig).Path
}
New-Item -ItemType Directory -Force -Path $Output, $native | Out-Null
$buildFlags = @('c++', '-std=c++20', '-target', 'x86_64-windows-gnu', '-O2', '-Wall', '-Wextra', '-Werror')
$common = @('core.cpp', 'windows.cpp', 'device_io.cpp', 'json.cpp' | ForEach-Object { Join-Path $PSScriptRoot $_ })
$services = @('firmware_image.cpp', 'prime.cpp' | ForEach-Object { Join-Path $PSScriptRoot $_ })
$libraries = @('-lsetupapi', '-lcfgmgr32', '-lhid', '-ladvapi32')
$serviceLibraries = $libraries + @('-lbcrypt', '-lwinhttp', '-luser32')
& $Zig @buildFlags '-municode' @common @services (Join-Path $PSScriptRoot 'discover.cpp') @serviceLibraries '-o' (Join-Path $native 'ArcDeckDiscover.exe')
if ($LASTEXITCODE) { throw 'ArcDeckDiscover build failed' }
& $Zig @buildFlags '-shared' @common (Join-Path $PSScriptRoot 'mai2.cpp') (Join-Path $PSScriptRoot 'arcdeck_io.def') @libraries '-luser32' '-o' (Join-Path $Output 'arcdeck_io.dll')
if ($LASTEXITCODE) { throw 'ArcDeck IO build failed' }
& $Zig @buildFlags $common[0] (Join-Path $root 'tests\arcdeck_core_test.cpp') '-o' (Join-Path $Output 'arcdeck_core_test.exe')
if ($LASTEXITCODE) { throw 'ArcDeck IO core test build failed' }
& (Join-Path (Resolve-Path -LiteralPath $Output) 'arcdeck_core_test.exe')
if ($LASTEXITCODE) { throw 'ArcDeck IO core tests failed' }

$studio = @('studio_host.cpp', 'studio_backend.cpp', 'studio_config.cpp', 'studio_platform.cpp', 'studio_prime.cpp' |
    ForEach-Object { Join-Path $PSScriptRoot $_ })
$resource = Join-Path (Resolve-Path -LiteralPath $Output) 'studio.res'
& $Zig rc "/I$PSScriptRoot" "/fo$resource" (Join-Path $PSScriptRoot 'studio.rc')
if ($LASTEXITCODE) { throw 'ArcDeck Studio resource build failed' }
$studioFlags = @('-municode', '-Wl,--subsystem,windows', '-fms-extensions', '-fexperimental-library',
    '-isystem', (Join-Path $sdk 'include'), '-I', (Join-Path $PSScriptRoot 'webview2_compat'))
$studioLibraries = $serviceLibraries + @('-lole32', '-luuid', '-lcomctl32', '-lshell32')
& $Zig @buildFlags @studioFlags @common @services @studio $resource @studioLibraries '-o' (Join-Path $Output 'ArcDeckStudio.exe')
if ($LASTEXITCODE) { throw 'ArcDeck Studio build failed' }
& $Zig @buildFlags @common @services (Join-Path $PSScriptRoot 'studio_config.cpp') (Join-Path $root 'tests\arcdeck_native_test.cpp') @serviceLibraries '-o' (Join-Path $Output 'arcdeck_native_test.exe')
if ($LASTEXITCODE) { throw 'ArcDeck native test build failed' }
& (Join-Path (Resolve-Path -LiteralPath $Output) 'arcdeck_native_test.exe')
if ($LASTEXITCODE) { throw 'ArcDeck native tests failed' }

$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$helper = Join-Path $native 'ArcDeckPortHelper.exe'
$helperFiles = @('ArcDeckPortHelper.cs', 'HelperTests.cs' | ForEach-Object { Join-Path $root "desktop\native\$_" })
$newestHelperSrc = ($helperFiles | ForEach-Object { (Get-Item -LiteralPath $_).LastWriteTimeUtc } | Measure-Object -Maximum).Maximum
$needHelperBuild = !(Test-Path -LiteralPath $helper) -or ((Get-Item -LiteralPath $helper).LastWriteTimeUtc -lt $newestHelperSrc)
if ($needHelperBuild) {
    & $framework /nologo /target:exe /platform:x64 /optimize+ /reference:System.Web.Extensions.dll "/out:$helper" @helperFiles
    if ($LASTEXITCODE) { throw 'ArcDeck Port Helper build failed' }
}
& $helper --self-test
if ($LASTEXITCODE) { throw 'ArcDeck Port Helper self-test failed' }

$web = Join-Path $Output 'app'
$front = Join-Path $root 'desktop\src'
New-Item -ItemType Directory -Force -Path $web | Out-Null
# mock-host.js is copied too: the DEV_PREVIEW header buttons load it on demand
# (same temporary asset list as scripts/package-release.mjs).
Get-ChildItem -LiteralPath $front -File | Where-Object {
    $_.Extension -in '.html', '.css', '.js'
} | Copy-Item -Destination $web -Force
if (Test-Path -LiteralPath (Join-Path $front 'icon.png')) {
    Copy-Item -LiteralPath (Join-Path $front 'icon.png') -Destination $web -Force
}
Copy-Item -LiteralPath (Join-Path $front 'fonts') -Destination $web -Recurse -Force
if (Test-Path -LiteralPath (Join-Path $front 'cards')) {
    Copy-Item -LiteralPath (Join-Path $front 'cards') -Destination $web -Recurse -Force
}
Copy-Item -LiteralPath $helper, (Join-Path $sdk 'x64\WebView2Loader.dll') -Destination $Output -Force
