param(
  [Parameter(Mandatory=$true)][string]$SdkPath,
  [Parameter(Mandatory=$true)][string]$GccPath,
  [string]$CMake = 'cmake',
  [string]$Ninja = 'ninja',
  [string]$PioasmDir,
  [string]$PicotoolDir,
  [string]$BuildDir
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
if (!$BuildDir) { $BuildDir = Join-Path $projectRoot 'firmware/build' }
$env:PICO_SDK_PATH = (Resolve-Path -LiteralPath $SdkPath).Path
$env:PICO_TOOLCHAIN_PATH = (Resolve-Path -LiteralPath $GccPath).Path
$argsList = @('-S',(Join-Path $projectRoot 'firmware'),'-B',$BuildDir,'-G','Ninja','-DPICO_BOARD=waveshare_rp2040_zero','-DCMAKE_BUILD_TYPE=Release',"-DCMAKE_MAKE_PROGRAM=$Ninja")
if ($PioasmDir) { $argsList += "-Dpioasm_DIR=$PioasmDir" }
if ($PicotoolDir) { $argsList += "-Dpicotool_DIR=$PicotoolDir" }
& $CMake @argsList
if ($LASTEXITCODE -ne 0) { throw 'CMake configuration failed' }
& $CMake --build $BuildDir --parallel 8
if ($LASTEXITCODE -ne 0) { throw 'Firmware build failed' }
python (Join-Path $projectRoot 'tests/usb_layout_test.py') (Join-Path $BuildDir 'curva_rp2040.elf')
if ($LASTEXITCODE -ne 0) { throw 'USB descriptor verification failed' }
python (Join-Path $PSScriptRoot 'release-firmware.py') (Join-Path $BuildDir 'curva_rp2040.uf2') (Join-Path $projectRoot 'release/firmware')
if ($LASTEXITCODE -ne 0) { throw 'Firmware release packaging failed' }
