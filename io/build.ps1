param(
    [string] $Zig = 'zig',
    [string] $Output = (Join-Path $PSScriptRoot 'out')
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$native = Join-Path $root 'desktop\native\bin'
New-Item -ItemType Directory -Force -Path $Output, $native | Out-Null
$buildFlags = @('c++', '-std=c++20', '-target', 'x86_64-windows-gnu', '-O2', '-Wall', '-Wextra', '-Werror', '-Wno-missing-field-initializers')
$common = @((Join-Path $PSScriptRoot 'core.cpp'), (Join-Path $PSScriptRoot 'windows.cpp'))
$libraries = @('-lsetupapi', '-lcfgmgr32', '-lhid', '-ladvapi32')
& $Zig @buildFlags @common (Join-Path $PSScriptRoot 'discover.cpp') @libraries '-o' (Join-Path $native 'ArcDeckDiscover.exe')
if ($LASTEXITCODE) { throw 'ArcDeckDiscover build failed' }
& $Zig @buildFlags '-shared' @common (Join-Path $PSScriptRoot 'mai2.cpp') (Join-Path $PSScriptRoot 'arcdeck_io.def') @libraries '-luser32' '-o' (Join-Path $Output 'arcdeck_io.dll')
if ($LASTEXITCODE) { throw 'ArcDeck IO build failed' }
& $Zig @buildFlags $common[0] (Join-Path $root 'tests\arcdeck_core_test.cpp') '-o' (Join-Path $Output 'arcdeck_core_test.exe')
if ($LASTEXITCODE) { throw 'ArcDeck IO core test build failed' }
& (Join-Path (Resolve-Path -LiteralPath $Output) 'arcdeck_core_test.exe')
if ($LASTEXITCODE) { throw 'ArcDeck IO core tests failed' }
