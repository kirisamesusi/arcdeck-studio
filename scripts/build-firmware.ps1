param(
  [Parameter(Mandatory=$true)][string]$SdkPath,
  [Parameter(Mandatory=$true)][string]$GccPath,
  [ValidateSet('curva', 'prime-keys')][string]$Variant = 'curva',
  [string]$CMake = 'cmake',
  [string]$Ninja = 'ninja',
  [string]$PioasmDir,
  [string]$PicotoolDir,
  [string]$BuildDir,
  [string]$ReleaseDir
)
# Builds one RP2040 target and publishes it to release/firmware as
# <target_id>-<version>.uf2 (identity read from the embedded ArcDeckFwMeta).
#   curva      -> CURVA_RP2040_MAIN  (target_kind 1)
#   prime-keys -> PRIME_RP2040_KEYS  (target_kind 2, -DARCDECK_PRIME_KEYS=ON)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
if (!$ReleaseDir) {
  $ReleaseDir = Join-Path $projectRoot 'release/firmware'
}
if (!$BuildDir) {
  $dir = if ($Variant -eq 'curva') { 'curva-zero' } else { 'prime-keys' }
  $BuildDir = Join-Path $projectRoot "firmware/build/$dir"
}
$env:PICO_SDK_PATH = (Resolve-Path -LiteralPath $SdkPath).Path
$env:PICO_TOOLCHAIN_PATH = (Resolve-Path -LiteralPath $GccPath).Path
$primeKeys = if ($Variant -eq 'prime-keys') { 'ON' } else { 'OFF' }
$argsList = @('-S',(Join-Path $projectRoot 'firmware'),'-B',$BuildDir,'-G','Ninja','-DPICO_BOARD=waveshare_rp2040_zero','-DCMAKE_BUILD_TYPE=Release',"-DCMAKE_MAKE_PROGRAM=$Ninja","-DARCDECK_PRIME_KEYS=$primeKeys")
if ($PioasmDir) { $argsList += "-Dpioasm_DIR=$PioasmDir" }
if ($PicotoolDir) { $argsList += "-Dpicotool_DIR=$PicotoolDir" }
& $CMake @argsList
if ($LASTEXITCODE -ne 0) { throw 'CMake configuration failed' }
& $CMake --build $BuildDir --parallel 8
if ($LASTEXITCODE -ne 0) { throw 'Firmware build failed' }
python (Join-Path $projectRoot 'tests/usb_layout_test.py') (Join-Path $BuildDir 'curva_rp2040.elf')
if ($LASTEXITCODE -ne 0) { throw 'USB descriptor verification failed' }
python (Join-Path $PSScriptRoot 'release-firmware.py') (Join-Path $BuildDir 'curva_rp2040.uf2') $ReleaseDir $Variant
if ($LASTEXITCODE -ne 0) { throw 'Firmware release packaging failed' }
