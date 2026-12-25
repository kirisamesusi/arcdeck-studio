<#
.SYNOPSIS
  ArcDeck 交互式一键发版（Windows PowerShell 5.1 / PowerShell 7）。

.DESCRIPTION
  1. 读取 desktop/package.json、firmware/CMakeLists.txt 当前版本，拉取线上
     https://update.baka.moe/manifest.json 的 seq（新 seq = max(线上, 本地更新仓库) + 1）；
  2. 交互询问：新上位机版本号、是否重编并递增固件版本号、本次更新日志；
  3. 同步版本号：desktop/package.json(+lock)、README.md、desktop/src/index.html、
     desktop/src/ui-model.js、desktop/src/mock-host.js、io/update_manifest.hpp、
     tests/capabilities.test.cjs，以及（可选）firmware/CMakeLists.txt；
  4. 固件 UF2（可选）→ io/build.ps1 → 全量 JS 单测 → package-release.mjs（组装 + --verify）
     → build-installer.ps1 → sign-release.mjs → 推送 arcdeck-studio 与 arcdeck-update
     → （可选 -Deploy）直传更新服务器 → 校验 https://update.baka.moe/manifest.json 已上线。
  任意一步失败立即中止并给出中文提示。

  防呆：正式发布在签名前会自动对比线上清单，同版本号但 SHA-256 不同（上位机安装包或
  固件 UF2）直接中止，需先递增版本号；sign-release.mjs 对本地更新仓库也有同样的硬拒绝。

  -TestChannel：测试发布。产物写入独立目录（默认 release\update-test，可用 -TestOut 指定），
  以 --allow-prerelease 签名（允许 0.2.2-test.1 之类的测试固件 UF2），不克隆/不读写/不推送
  正式 arcdeck-update 仓库，不对比线上清单，不允许 -Deploy。-TestOut 目录名必须含独立的
  test 单词（如 update-test）。-FirmwareVersion 在测试通道可用 x.y.z-test.N（不要求大于当前
  正式版本），UF2 写入独立的 release\firmware-test\（不污染 release\firmware\），构建后会还原
  firmware\CMakeLists.txt 的 FW_VERSION。

  -Deploy 直传：每次（含同步中断后的同版重跑）都完整上传 studio/ 与 firmware/
  （rsync --ignore-times，无 rsync 时 scp -r 全量），再原子替换 index.html、
  chmod -R a+rX（Nginx www-data 可读），最后原子替换 manifest.json；
  从不按“已存在/大小相同”跳过任何文件。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\release.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\release.ps1 -StudioVersion 0.1.0-alpha.15 -NoFirmware -Changelog "修复 A;新增 B" -SkipPush
#>
[CmdletBinding()]
param(
    # 新上位机版本号；省略则交互询问（回车保持不变）
    [string] $StudioVersion,
    # 新固件版本号；给出即重编固件（必须大于当前版本）；省略则交互询问
    [string] $FirmwareVersion,
    # 本次更新日志，多条用 ";" 或换行分隔；省略则交互输入
    [string] $Changelog,
    # 可选：Curva Zero 固件专属更新日志（省略则沿用 $Changelog）
    [string] $CurvaChangelog,
    # 可选：Prime Keys 固件专属更新日志（省略则使用独立精简基线文案，不再把 Curva/Studio 日志抄给 Prime）
    [string] $PrimeChangelog,
    # 只在本地完成构建与签名，不提交/推送、不校验线上
    [switch] $SkipPush,
    # 不重编固件（非交互时使用）
    [switch] $NoFirmware,
    # 跳过所有 [Y/n] 确认
    [switch] $Yes,
    # arcdeck-update 仓库本地克隆目录（默认与本仓库同级）
    [string] $UpdateRepo,
    [string] $UpdateRepoUrl = 'https://github.com/kirisamesusi/arcdeck-update.git',
    [string] $ManifestUrl = 'https://update.baka.moe/manifest.json',
    # Ed25519 签名私钥（默认沿用 sign-release.mjs 的默认路径）
    [string] $SigningKey = 'C:\Users\admin\.arcdeck-signing\ed25519-private.pem',
    # 固件工具链根目录（pico-sdk / arm-gcc / cmake / ninja / pioasm / picotool）
    [string] $FirmwareTools = 'C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work',
    # 线上校验最长等待分钟数（GitHub Actions 同步需要时间）
    [int] $VerifyTimeoutMinutes = 15,
    # 推送后由本机直接完整同步到更新服务器（不依赖 GitHub Actions）
    [switch] $Deploy,
    [string] $DeployTarget = 'ubuntu@129.203.186.63',
    [string] $DeployDir = '/var/www/arcdeck-update',
    # 直传用 SSH 私钥（省略则用 ssh 默认配置 / ~/.ssh/config）
    [string] $DeployKey,
    # 测试通道：产物写入独立目录（-TestOut），以 --allow-prerelease 签名，
    # 绝不触碰正式 arcdeck-update 仓库 / manifest.json；隐含 -SkipPush，禁止 -Deploy
    [switch] $TestChannel,
    [string] $TestOut
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
# PS 5.1 默认不启用 TLS 1.2
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$root = Split-Path -Parent $PSScriptRoot
if (!$UpdateRepo) { $UpdateRepo = Join-Path (Split-Path -Parent $root) 'arcdeck-update' }
$formalRepo = $UpdateRepo
if ($TestChannel) {
    if (!$TestOut) { $TestOut = Join-Path $root 'release\update-test' }
    $TestOut = [IO.Path]::GetFullPath($TestOut)
    $UpdateRepo = $TestOut
    $SkipPush = $true
}
$psExe = (Get-Process -Id $PID).Path
$utf8NoBom = New-Object System.Text.UTF8Encoding $false
$script:touched = New-Object System.Collections.Generic.List[string]
$script:stepNo = 0

# ---------------------------------------------------------------------------
# 输出与流程控制
function Write-Info([string] $msg) { Write-Host "  $msg" }
function Write-Ok([string] $msg) { Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-Warn2([string] $msg) { Write-Host "  [注意] $msg" -ForegroundColor Yellow }

function Stop-Release([string] $msg) {
    Write-Host ''
    Write-Host "[发版中止] $msg" -ForegroundColor Red
    if ($script:touched.Count) {
        Write-Host '已修改的版本号文件（如需撤销可执行）：' -ForegroundColor Yellow
        $rel = $script:touched | ForEach-Object { $_.Substring($root.Length + 1) -replace '\\', '/' }
        Write-Host ("  git checkout -- " + (($rel | ForEach-Object { "`"$_`"" }) -join ' ')) -ForegroundColor Yellow
    }
    exit 1
}

function Invoke-Step([string] $title, [scriptblock] $body) {
    $script:stepNo++
    Write-Host ''
    Write-Host "==> [$($script:stepNo)] $title" -ForegroundColor Cyan
    $sw = [Diagnostics.Stopwatch]::StartNew()
    try {
        & $body
    } catch {
        Stop-Release "第 $($script:stepNo) 步「$title」失败：$($_.Exception.Message)"
    }
    Write-Ok ("{0} 完成（{1:N0} 秒）" -f $title, $sw.Elapsed.TotalSeconds)
}

# 运行外部程序，非零退出码即抛错
function Invoke-Native([string] $what, [string] $exe, [string[]] $argv, [string] $cwd) {
    if ($cwd) { Push-Location -LiteralPath $cwd }
    try {
        & $exe @argv
        $code = $LASTEXITCODE
    } finally {
        if ($cwd) { Pop-Location }
    }
    if ($code -ne 0) { throw "$what 失败（退出码 $code）" }
}

# 在独立 PowerShell 进程里跑子脚本，避免其 $ErrorActionPreference/作用域影响本脚本
function Invoke-PsScript([string] $what, [string] $file, [string[]] $argv) {
    Invoke-Native $what $psExe (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $file) + $argv) $root
}

function Read-Answer([string] $prompt, [string] $default) {
    $a = Read-Host $prompt
    if ($null -eq $a) { return $default }
    $a = $a.Trim()
    if ($a -eq '') { return $default }
    return $a
}

function Confirm-Yes([string] $prompt, [bool] $defaultYes = $true) {
    if ($Yes) { return $true }
    $hint = if ($defaultYes) { '[Y/n]' } else { '[y/N]' }
    $a = Read-Host "$prompt $hint"
    if ([string]::IsNullOrWhiteSpace($a)) { return $defaultYes }
    return $a.Trim() -match '^(y|yes|是|好)$'
}

# ---------------------------------------------------------------------------
# 版本号工具（SemVer 2.0 优先级，与 desktop/src/ui-model.js compareVersions 一致）
$semverRe = '^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$'
$fwRe = '^\d{1,9}\.\d{1,9}\.\d{1,9}$'
# -TestChannel 固件：x.y.z 或 x.y.z-test.N（须 ≤15 字符以放入 ArcDeckFwMeta，见 release-firmware.py）
$fwTestRe = '^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-test\.\d{1,5})?$'
# 测试输出目录名必须含独立的 test 单词（与 sign-release.mjs 的 isTestDir 一致）
$testDirRe = '(^|[-_.])test([-_.]|$)'

function ConvertTo-SemVer([string] $v) {
    $m = [regex]::Match("$v", $semverRe)
    if (!$m.Success) { return $null }
    $pre = @()
    if ($m.Groups[4].Success) { $pre = $m.Groups[4].Value.Split('.') }
    return @{ core = @([int64]$m.Groups[1].Value, [int64]$m.Groups[2].Value, [int64]$m.Groups[3].Value); pre = $pre }
}

function Compare-SemVer([string] $a, [string] $b) {
    $x = ConvertTo-SemVer $a; $y = ConvertTo-SemVer $b
    if (!$x -or !$y) { throw "无效版本号：$a / $b" }
    for ($i = 0; $i -lt 3; $i++) {
        if ($x.core[$i] -ne $y.core[$i]) { if ($x.core[$i] -lt $y.core[$i]) { return -1 } else { return 1 } }
    }
    $xp = @($x.pre); $yp = @($y.pre)
    if (!$xp.Count -or !$yp.Count) {
        if ($xp.Count -eq $yp.Count) { return 0 }
        if ($xp.Count) { return -1 } else { return 1 }
    }
    $n = [Math]::Max($xp.Count, $yp.Count)
    for ($i = 0; $i -lt $n; $i++) {
        if ($i -ge $xp.Count) { return -1 }
        if ($i -ge $yp.Count) { return 1 }
        $p = $xp[$i]; $q = $yp[$i]
        $pn = $p -match '^\d+$'; $qn = $q -match '^\d+$'
        if ($pn -and $qn) {
            if ([int64]$p -ne [int64]$q) { if ([int64]$p -lt [int64]$q) { return -1 } else { return 1 } }
        } elseif ($pn -ne $qn) {
            if ($pn) { return -1 } else { return 1 }
        } elseif ($p -cne $q) {
            if ([string]::CompareOrdinal($p, $q) -lt 0) { return -1 } else { return 1 }
        }
    }
    return 0
}

# 0.1.0-alpha.14 -> 0.1.0-alpha.15；1.0.0-rc -> 1.0.0-rc.1；1.2.3 -> 1.2.4
function Get-NextVersion([string] $v) {
    $s = ConvertTo-SemVer $v
    if (!$s) { throw "无效版本号：$v" }
    $core = "$($s.core[0]).$($s.core[1])"
    $pre = @($s.pre)
    if ($pre.Count) {
        $last = $pre[$pre.Count - 1]
        if ($last -match '^\d+$') { $pre[$pre.Count - 1] = [string]([int64]$last + 1) } else { $pre += '1' }
        return "$core.$($s.core[2])-" + ($pre -join '.')
    }
    return "$core.$($s.core[2] + 1)"
}

# Header badge：0.1.0-alpha.14 -> "ALPHA 14"；正式版 -> "v1.0.0"（同 ui-model.js versionBadge）
function Get-VersionBadge([string] $v) {
    $s = ConvertTo-SemVer $v
    $pre = @($s.pre)
    if ($pre.Count -and $pre[0] -match '^(alpha|beta|rc)$') {
        if ($pre.Count -gt 1) { return $pre[0].ToUpperInvariant() + ' ' + $pre[1] }
        return $pre[0].ToUpperInvariant()
    }
    return "v$v"
}

# JS 正则字面量里的版本号写法（只需转义 . 和 +）
function ConvertTo-JsRegex([string] $s) { return ($s -replace '([.+])', '\$1') }

# ---------------------------------------------------------------------------
# 文件改写（UTF-8 无 BOM，保留原换行）
function Read-Text([string] $path) { return [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) }

function Update-File([string] $rel, [scriptblock] $transform) {
    $path = Join-Path $root $rel
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "找不到文件 $rel" }
    $before = Read-Text $path
    $after = & $transform $before
    if ($after -cne $before) {
        [IO.File]::WriteAllText($path, $after, $utf8NoBom)
        if (!$script:touched.Contains($path)) { $script:touched.Add($path) }
        Write-Info "已更新 $rel"
    } else {
        Write-Info "无需修改 $rel"
    }
}

# 字面量替换；$required 时找不到即报错（防止文件结构变化后静默漏改）
function Set-Literal([string] $text, [string] $old, [string] $new, [string] $rel, [bool] $required = $true) {
    if (!$text.Contains($old)) {
        if ($required) { throw "$rel 中未找到「$old」，无法同步版本号" }
        return $text
    }
    return $text.Replace($old, $new)
}

function Set-Pattern([string] $text, [string] $pattern, [scriptblock] $evaluator, [string] $rel) {
    $re = New-Object System.Text.RegularExpressions.Regex $pattern
    if (!$re.IsMatch($text)) { throw "$rel 中未匹配到 /$pattern/，无法同步版本号" }
    return $re.Replace($text, [System.Text.RegularExpressions.MatchEvaluator] $evaluator)
}

# ---------------------------------------------------------------------------
# 线上 manifest
function Get-RemoteManifestFile([string] $dest) {
    $url = $ManifestUrl + '?t=' + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing -TimeoutSec 20 -Headers @{ 'Cache-Control' = 'no-cache' }
}

function Get-ManifestSeq([string] $file) {
    $m = (Read-Text $file) | ConvertFrom-Json
    $seq = $m.payload.seq
    if ($null -eq $seq) { throw "$file 中没有 payload.seq" }
    return [int64]$seq
}

function Test-GitClean([string] $dir) {
    $s = & git -C $dir status --porcelain
    if ($LASTEXITCODE -ne 0) { throw "无法读取 $dir 的 git 状态" }
    return [string]::IsNullOrWhiteSpace(($s | Out-String))
}

# StrictMode 下安全读取可能不存在的属性
function Get-Prop($obj, [string] $name) {
    if ($null -eq $obj) { return $null }
    $p = $obj.PSObject.Properties[$name]
    if ($null -eq $p) { return $null }
    return $p.Value
}

# release/firmware 中某 target 版本最高的 UF2（含 -test 等预发布）；没有则返回 $null
function Get-HighestFirmware([string] $target) {
    $dir = Join-Path $root 'release\firmware'
    if (!(Test-Path -LiteralPath $dir -PathType Container)) { return $null }
    $re = '^arcdeck-' + [regex]::Escape($target) + '-v1-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.uf2$'
    $best = $null
    foreach ($f in @(Get-ChildItem -LiteralPath $dir -Filter '*.uf2' -File)) {
        $m = [regex]::Match($f.Name, $re)
        if (!$m.Success) { continue }
        $ver = $m.Groups[1].Value
        if (!(ConvertTo-SemVer $ver)) { continue }
        if ($null -eq $best -or (Compare-SemVer $ver $best.version) -gt 0) {
            $best = @{ version = $ver; file = $f.FullName; name = $f.Name }
        }
    }
    return $best
}

# 线上清单里同版本号但 SHA-256 不同的条目；返回描述字符串数组（空数组 = 无冲突）
# $items: @{ kind = 'studio'|'firmware'; target; version; sha256 }
function Find-RemoteConflicts([string] $manifestFile, $items) {
    $m = (Read-Text $manifestFile) | ConvertFrom-Json
    $payload = Get-Prop $m 'payload'
    $conflicts = New-Object System.Collections.Generic.List[string]
    foreach ($it in $items) {
        if ($it.kind -eq 'studio') {
            $list = @(Get-Prop (Get-Prop $payload 'studio') 'releases')
        } else {
            $list = @(Get-Prop (Get-Prop $payload 'firmware') $it.target)
        }
        foreach ($r in $list) {
            if ($null -eq $r) { continue }
            $v = Get-Prop $r 'version'
            $s = Get-Prop $r 'sha256'
            if ($null -eq $v -or $null -eq $s) { continue }
            if (("$v" -ceq $it.version) -and ("$s" -ine $it.sha256)) {
                $label = if ($it.kind -eq 'studio') { 'studio' } else { $it.target }
                $conflicts.Add("${label}@$($it.version)：线上 ${s}，本地 $($it.sha256)")
            }
        }
    }
    return $conflicts.ToArray()
}

# ===========================================================================
Write-Host ''
Write-Host '================  ArcDeck 一键发版  ================' -ForegroundColor Cyan

# ---- 0. 预检 ----------------------------------------------------------------
foreach ($tool in 'node', 'git') {
    if (!(Get-Command $tool -ErrorAction SilentlyContinue)) { Stop-Release "未找到 $tool，请先安装并加入 PATH" }
}
if (!(Test-Path -LiteralPath $SigningKey -PathType Leaf)) { Stop-Release "未找到签名私钥 $SigningKey（可用 -SigningKey 指定）" }
if ($TestChannel) {
    if ($Deploy) { Stop-Release '-TestChannel 不允许与 -Deploy 同时使用（测试产物绝不上线）' }
    $fullFormal = [IO.Path]::GetFullPath($formalRepo).TrimEnd('\')
    if ($TestOut.TrimEnd('\') -ieq $fullFormal) { Stop-Release "-TestOut 不能指向正式更新仓库 $formalRepo" }
    if (Test-Path -LiteralPath (Join-Path $TestOut '.git')) { Stop-Release "-TestOut 不能是 git 仓库（$TestOut）" }
    if ((Split-Path -Leaf $TestOut) -notmatch $testDirRe) { Stop-Release "-TestOut 目录名必须含独立的 test 单词（如 update-test），避免与正式目录混淆：$TestOut" }
}
if ($Deploy -and !$SkipPush) {
    foreach ($tool in 'ssh', 'scp') {
        if (!(Get-Command $tool -ErrorAction SilentlyContinue)) { Stop-Release "-Deploy 需要 $tool（Windows 可启用 OpenSSH 客户端）" }
    }
    if ($DeployKey -and !(Test-Path -LiteralPath $DeployKey -PathType Leaf)) { Stop-Release "未找到直传 SSH 私钥 $DeployKey" }
    if ($DeployDir -notmatch '^/[0-9A-Za-z._/-]+$') { Stop-Release "-DeployDir 必须是不含空格/引号的绝对路径：$DeployDir" }
}

$pkgPath = Join-Path $root 'desktop\package.json'
$cmakePath = Join-Path $root 'firmware\CMakeLists.txt'
$curStudio = ((Read-Text $pkgPath) | ConvertFrom-Json).version
if (!(ConvertTo-SemVer $curStudio)) { Stop-Release "desktop/package.json 版本号无效：$curStudio" }
$fwMatch = [regex]::Match((Read-Text $cmakePath), 'set\(FW_VERSION "(\d+\.\d+\.\d+)"\)')
if (!$fwMatch.Success) { Stop-Release 'firmware/CMakeLists.txt 中找不到 set(FW_VERSION "x.y.z")' }
$curFw = $fwMatch.Groups[1].Value

# 线上 seq
$remoteSeq = $null
$tmpManifest = Join-Path ([IO.Path]::GetTempPath()) ("arcdeck-manifest-{0}.json" -f [Guid]::NewGuid().ToString('N'))
if (!$TestChannel) {
    try {
        Get-RemoteManifestFile $tmpManifest
        $remoteSeq = Get-ManifestSeq $tmpManifest
    } catch {
        Write-Warn2 "拉取线上 manifest 失败：$($_.Exception.Message)"
    } finally {
        Remove-Item -LiteralPath $tmpManifest -Force -ErrorAction SilentlyContinue
    }
}

# 本地 arcdeck-update 克隆（测试通道使用独立目录，不克隆）
if ($TestChannel) {
    Write-Warn2 "测试通道：产物写入 $TestOut，不触碰正式 manifest.json / arcdeck-update"
} elseif (!(Test-Path -LiteralPath (Join-Path $UpdateRepo '.git'))) {
    Write-Warn2 "未找到更新仓库 $UpdateRepo"
    if (!(Confirm-Yes "从 $UpdateRepoUrl 克隆到该目录？")) { Stop-Release '缺少 arcdeck-update 仓库（可用 -UpdateRepo 指定路径）' }
    & git clone $UpdateRepoUrl $UpdateRepo
    if ($LASTEXITCODE -ne 0) { Stop-Release "克隆 $UpdateRepoUrl 失败" }
}
$localSeq = $null
$localManifest = Join-Path $UpdateRepo 'manifest.json'
if (Test-Path -LiteralPath $localManifest) {
    try { $localSeq = Get-ManifestSeq $localManifest } catch { Write-Warn2 "本地更新仓库 manifest.json 无法解析：$($_.Exception.Message)" }
}
if ($TestChannel -and $null -eq $localSeq) {
    $newSeq = [int64]1
} elseif ($null -eq $remoteSeq -and $null -eq $localSeq) {
    if ($Yes) { Stop-Release '无法确定当前 seq（线上与本地 manifest 均不可用）' }
    $ans = Read-Host '无法获取当前 seq，请手动输入本次发布使用的 seq（直接回车中止）'
    if ($ans -notmatch '^\s*\d+\s*$') { Stop-Release '未提供 seq' }
    $newSeq = [int64]$ans.Trim()
} else {
    $base = [int64]0
    if ($null -ne $remoteSeq) { $base = [Math]::Max($base, $remoteSeq) }
    if ($null -ne $localSeq) { $base = [Math]::Max($base, $localSeq) }
    $newSeq = $base + 1
}
if ($newSeq -lt 1) { Stop-Release "seq 无效：$newSeq" }

Write-Host ''
Write-Info "当前上位机版本：$curStudio"
Write-Info "当前固件版本：  $curFw"
Write-Info ("线上 seq：      {0}" -f $(if ($null -ne $remoteSeq) { $remoteSeq } else { '（未获取）' }))
Write-Info ("本地更新仓库 seq：{0}" -f $(if ($null -ne $localSeq) { $localSeq } else { '（无）' }))
Write-Info "本次 seq：      $newSeq"

# ---- 1. 交互参数 ---------------------------------------------------------------
Write-Host ''
if (!$StudioVersion) {
    $suggest = Get-NextVersion $curStudio
    $StudioVersion = Read-Answer "新上位机版本号（回车保持 $curStudio，输入 + 使用 $suggest）" $curStudio
    if ($StudioVersion -eq '+') { $StudioVersion = $suggest }
}
$StudioVersion = $StudioVersion.Trim() -replace '^v', ''
if (!(ConvertTo-SemVer $StudioVersion)) { Stop-Release "上位机版本号格式无效：$StudioVersion（示例 0.1.0-alpha.15）" }
$cmpStudio = Compare-SemVer $StudioVersion $curStudio
if ($cmpStudio -lt 0) { Stop-Release "新上位机版本 $StudioVersion 低于当前 $curStudio" }
if ($cmpStudio -eq 0) { Write-Warn2 "上位机版本保持 $curStudio 不变（若线上已发布该版本且安装包哈希不同，签名前会被拦截，需递增版本号）" }

$buildFw = $false
$newFw = $curFw
if ($FirmwareVersion) {
    $buildFw = $true
    $newFw = $FirmwareVersion.Trim() -replace '^v', ''
} elseif (!$NoFirmware -and !$Yes) {
    if (Confirm-Yes "是否重编并递增固件版本号（当前 $curFw）？" $false) {
        $buildFw = $true
        $suggestFw = Get-NextVersion $curFw
        $newFw = Read-Answer "新固件版本号（回车使用 $suggestFw）" $suggestFw
        $newFw = $newFw -replace '^v', ''
    }
}
if ($buildFw) {
    if ($TestChannel) {
        # 测试通道：允许 x.y.z-test.N，产物进独立目录，故不要求大于当前正式版本
        if ($newFw -notmatch $fwTestRe) { Stop-Release "测试固件版本号必须是 x.y.z 或 x.y.z-test.N：$newFw" }
    } else {
        if ($newFw -notmatch $fwRe) { Stop-Release "固件版本号必须是 x.y.z：$newFw（-test.N 仅限 -TestChannel）" }
        if ((Compare-SemVer $newFw $curFw) -le 0) { Stop-Release "新固件版本 $newFw 必须大于当前 $curFw" }
    }
}
# 固件 UF2 目录：测试通道重编的固件写入独立的 release\firmware-test，绝不污染正式 release\firmware
$fwOutDir = if ($TestChannel -and $buildFw) { Join-Path $root 'release\firmware-test' } else { Join-Path $root 'release\firmware' }

if (!$Changelog) {
    Write-Host '本次更新日志（每行一条，空行结束）：'
    $lines = New-Object System.Collections.Generic.List[string]
    while ($true) {
        $l = Read-Host '  -'
        if ([string]::IsNullOrWhiteSpace($l)) { break }
        $lines.Add($l.Trim())
    }
    $Changelog = $lines -join ';'
}
# PS 5.1 向原生程序传参时内嵌双引号会被拆坏，统一换成中文引号
$changelogItems = @($Changelog -split "\r?\n|;" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if (!$changelogItems.Count) { Stop-Release '更新日志不能为空' }
$changelogArg = ($changelogItems | ForEach-Object { $_ -replace '"', '”' }) -join ';'

$curvaChangelogArg = $null
$primeChangelogArg = $null
if ($buildFw) {
    $cleanJoin = {
        param([string]$raw, [string[]]$fallback)
        $items = @(("$raw") -split "\r?\n|;" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        if (!$items.Count) { $items = $fallback }
        return ($items | ForEach-Object { $_ -replace '"', '”' }) -join ';'
    }
    $curvaChangelogArg = & $cleanJoin $CurvaChangelog $changelogItems
    $primeFallback = @("同步 $newFw 公共固件基线与按键/灯光稳定维护")
    $primeChangelogArg = & $cleanJoin $PrimeChangelog $primeFallback
}

# 固件工具链
$fwArgs = $null
if ($buildFw) {
    $sdk = Join-Path $FirmwareTools 'pico-sdk'
    $gcc = Join-Path $FirmwareTools 'toolchain\xpack-arm-none-eabi-gcc-15.2.1-1.1\bin'
    foreach ($p in $sdk, $gcc) {
        if (!(Test-Path -LiteralPath $p)) { Stop-Release "固件工具链缺失：$p（可用 -FirmwareTools 指定根目录）" }
    }
    $fwArgs = @('-SdkPath', $sdk, '-GccPath', $gcc)
    $cmakeExe = Join-Path $FirmwareTools 'build-python\cmake\data\bin\cmake.exe'
    $ninjaExe = Join-Path $FirmwareTools 'build-python\bin\ninja.exe'
    $pioasm = Join-Path $FirmwareTools 'pico-tools\pioasm'
    $picotool = Join-Path $FirmwareTools 'picotool\picotool'
    if (Test-Path -LiteralPath $cmakeExe) { $fwArgs += @('-CMake', $cmakeExe) }
    if (Test-Path -LiteralPath $ninjaExe) { $fwArgs += @('-Ninja', $ninjaExe) }
    if (Test-Path -LiteralPath $pioasm) { $fwArgs += @('-PioasmDir', $pioasm) }
    if (Test-Path -LiteralPath $picotool) { $fwArgs += @('-PicotoolDir', $picotool) }
}

# 更新仓库必须干净且与远端同步（manifest.json 历史固件依赖它）
if (!$SkipPush) {
    if (!(Test-GitClean $UpdateRepo)) { Stop-Release "更新仓库 $UpdateRepo 有未提交改动，请先处理" }
}

Write-Host ''
Write-Host '---------------- 发版计划 ----------------' -ForegroundColor Cyan
Write-Info "上位机：$curStudio -> $StudioVersion"
Write-Info ("固件：  {0}" -f $(if ($buildFw) { "$curFw -> $newFw（重编 curva-zero + prime-keys）" } else { "$curFw（不重编，沿用 release/firmware 中的 UF2）" }))
Write-Info "seq：   $newSeq"
Write-Info "日志：  $($changelogItems -join ' / ')"
if ($curvaChangelogArg) { Write-Info "Curva 固件日志：$($curvaChangelogArg -replace ';', ' / ')" }
if ($primeChangelogArg) { Write-Info "Prime 固件日志：$($primeChangelogArg -replace ';', ' / ')" }
Write-Info "更新仓库：$UpdateRepo"
if ($TestChannel) { Write-Info "通道：  测试（输出 $TestOut，固件目录 $fwOutDir，--allow-prerelease）" }
Write-Info ("推送：  {0}" -f $(if ($SkipPush) { '跳过（-SkipPush）' } else { 'arcdeck-studio + arcdeck-update，并校验线上' }))
if ($Deploy -and !$SkipPush) { Write-Info "直传：  ${DeployTarget}:$DeployDir（完整同步 + chmod -R a+rX）" }
if (!$SkipPush -and !(Test-GitClean $root)) {
    Write-Warn2 '本仓库有未提交改动，发版提交会包含全部改动（git add -A）：'
    & git -C $root status --short | Select-Object -First 30 | ForEach-Object { Write-Host "      $_" }
}
if (!(Confirm-Yes '确认开始发版？')) { Stop-Release '已取消' }

# ---- 2. 同步版本号 -----------------------------------------------------------
Invoke-Step '同步版本号' {
    $old = $curStudio; $new = $StudioVersion
    if ($old -ne $new) {
        $oldBadge = Get-VersionBadge $old; $newBadge = Get-VersionBadge $new
        $oldRe = ConvertTo-JsRegex $old; $newRe = ConvertTo-JsRegex $new

        Update-File 'desktop\package.json' { param($t) Set-Literal $t "`"version`": `"$old`"" "`"version`": `"$new`"" 'desktop/package.json' }
        if (Test-Path -LiteralPath (Join-Path $root 'desktop\package-lock.json')) {
            Update-File 'desktop\package-lock.json' { param($t) Set-Literal $t "`"version`": `"$old`"" "`"version`": `"$new`"" 'desktop/package-lock.json' $false }
        }
        Update-File 'README.md' { param($t) Set-Literal $t "``$old``" "``$new``" 'README.md' }
        Update-File 'desktop\src\index.html' {
            param($t)
            $t = Set-Literal $t $old $new 'desktop/src/index.html'
            Set-Pattern $t '(id="update-badge-text">)[^<]*' { param($m) $m.Groups[1].Value + $newBadge } 'desktop/src/index.html'
        }
        Update-File 'desktop\src\ui-model.js' { param($t) Set-Literal $t "STUDIO_VERSION = `"$old`"" "STUDIO_VERSION = `"$new`"" 'desktop/src/ui-model.js' }
        Update-File 'desktop\src\mock-host.js' {
            param($t)
            $t = Set-Literal $t "minStudioVersion: `"$old`"" "minStudioVersion: `"$new`"" 'desktop/src/mock-host.js'
            # 演练用的“更新版本”必须始终高于当前版本（capabilities.test.cjs 校验）
            Set-Pattern $t 'DRILL_STUDIO_NEXT = "([^"]+)"' {
                param($m)
                $next = $m.Groups[1].Value
                if ((ConvertTo-SemVer $next) -and (Compare-SemVer $next $new) -gt 0) { return $m.Value }
                return "DRILL_STUDIO_NEXT = `"$(Get-NextVersion $new)`""
            } 'desktop/src/mock-host.js'
        }
        Update-File 'io\update_manifest.hpp' { param($t) Set-Literal $t "studio_version[] = `"$old`"" "studio_version[] = `"$new`"" 'io/update_manifest.hpp' }
        Update-File 'tests\capabilities.test.cjs' {
            param($t)
            $t = Set-Literal $t $old $new 'tests/capabilities.test.cjs'
            $t = Set-Literal $t $oldRe $newRe 'tests/capabilities.test.cjs'
            if ($oldBadge -cne $newBadge) { $t = Set-Literal $t $oldBadge $newBadge 'tests/capabilities.test.cjs' }
            # 防回退断言：index.html 中不得残留上一版本号 / 徽章
            $stale = $oldRe
            if ($oldBadge -cne $newBadge) { $stale += '|' + (ConvertTo-JsRegex $oldBadge) + '<' }
            Set-Pattern $t 'assert\.doesNotMatch\(html, /[^\r\n]*?/, "no stale [^"\r\n]* strings in index\.html"\)' {
                param($m) "assert.doesNotMatch(html, /$stale/, `"no stale $old strings in index.html`")"
            } 'tests/capabilities.test.cjs'
        }
    } else {
        Write-Info '上位机版本未变，跳过上位机版本号同步'
    }
    if ($buildFw) {
        Update-File 'firmware\CMakeLists.txt' {
            param($t) Set-Literal $t "set(FW_VERSION `"$curFw`")" "set(FW_VERSION `"$newFw`")" 'firmware/CMakeLists.txt'
        }
    }
    # 回读确认
    $check = ((Read-Text $pkgPath) | ConvertFrom-Json).version
    if ($check -ne $new) { throw "desktop/package.json 回读版本为 $check，期望 $new" }
}

# ---- 3. 固件 ---------------------------------------------------------------------
if ($buildFw) {
    Invoke-Step "编译固件 UF2 $newFw（curva-zero + prime-keys）" {
        $fwScript = Join-Path $PSScriptRoot 'build-firmware.ps1'
        $stepFwArgs = @($fwArgs) + @('-ReleaseDir', $fwOutDir)
        try {
            Invoke-PsScript '编译 Curva Zero 固件' $fwScript ($stepFwArgs + @('-Variant', 'curva'))
            Invoke-PsScript '编译 Prime Keys 固件' $fwScript ($stepFwArgs + @('-Variant', 'prime-keys'))
        } finally {
            # 测试固件版本（x.y.z-test.N）只用于本次构建，还原 CMakeLists.txt 以免污染正式版本号
            if ($TestChannel) {
                Update-File 'firmware\CMakeLists.txt' {
                    param($t) Set-Literal $t "set(FW_VERSION `"$newFw`")" "set(FW_VERSION `"$curFw`")" 'firmware/CMakeLists.txt'
                }
            }
        }
        foreach ($t in 'curva-zero', 'prime-keys') {
            $uf2 = Join-Path $fwOutDir "arcdeck-$t-v1-$newFw.uf2"
            if (!(Test-Path -LiteralPath $uf2)) { throw "未生成 $uf2" }
            Write-Info "已生成 $uf2"
        }
    }
}

# ---- 4. 原生构建 + 单测 + 打包 ------------------------------------------------------
Invoke-Step '原生构建 io/build.ps1（含 C++ 单测）' {
    Invoke-PsScript 'io/build.ps1' (Join-Path $root 'io\build.ps1') @()
}

Invoke-Step '全量 JS 单测' {
    $tests = @(Get-ChildItem -LiteralPath (Join-Path $root 'tests') -Filter '*.test.cjs' -File | Sort-Object Name | ForEach-Object { $_.FullName })
    if (!$tests.Count) { throw 'tests/ 下没有 *.test.cjs' }
    Write-Info "共 $($tests.Count) 个测试文件"
    Invoke-Native 'JS 单元测试' 'node' (@('--test') + $tests) $root
}

Invoke-Step '组装绿色版 package-release.mjs 并 --verify' {
    $pkgScript = Join-Path $root 'scripts\package-release.mjs'
    Invoke-Native '组装绿色版' 'node' @($pkgScript) $root
    Invoke-Native '绿色版校验 (--verify)' 'node' @($pkgScript, '--verify') $root
}

Invoke-Step '生成安装包 build-installer.ps1' {
    Invoke-PsScript 'build-installer.ps1' (Join-Path $root 'scripts\build-installer.ps1') @()
    $exe = Join-Path $root "release\ArcDeckStudio-Setup-$StudioVersion.exe"
    if (!(Test-Path -LiteralPath $exe)) { throw "未生成 $exe" }
}

# ---- 5. 签名 ---------------------------------------------------------------------
if (!$TestChannel) {
    Invoke-Step '对比线上清单（拦截同版本异哈希）' {
        $exe = Join-Path $root "release\ArcDeckStudio-Setup-$StudioVersion.exe"
        $items = @(@{ kind = 'studio'; target = ''; version = $StudioVersion; sha256 = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash })
        foreach ($t in 'curva-zero', 'prime-keys') {
            $fw = Get-HighestFirmware $t
            if ($null -ne $fw) {
                $items += @{ kind = 'firmware'; target = $t; version = $fw.version; sha256 = (Get-FileHash -LiteralPath $fw.file -Algorithm SHA256).Hash }
            }
        }
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ("arcdeck-manifest-{0}.json" -f [Guid]::NewGuid().ToString('N'))
        $fetched = $false
        try {
            try {
                Get-RemoteManifestFile $tmp
                $fetched = $true
            } catch {
                Write-Warn2 "拉取线上 manifest 失败：$($_.Exception.Message)"
            }
            if (!$fetched) {
                if ($SkipPush) { Write-Warn2 '无法对比线上清单（-SkipPush，仅本地产物），继续'; return }
                if ($Yes) { throw '无法获取线上 manifest，不能确认没有同版本异哈希（-Yes 模式下中止）' }
                if (!(Confirm-Yes '无法对比线上清单，仍要继续发布？' $false)) { throw '已取消：未能对比线上清单' }
                return
            }
            $conflicts = @(Find-RemoteConflicts $tmp $items)
            if ($conflicts.Count) {
                foreach ($c in $conflicts) { Write-Host "  [冲突] $c" -ForegroundColor Red }
                throw '线上已发布的同版本号构建与本地 SHA-256 不一致，禁止覆写；请递增上位机/固件版本号后重新构建（测试构建请用 -TestChannel）'
            }
            Write-Info "与线上清单无同版本异哈希冲突（已检查 $($items.Count) 项）"
        } finally {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        }
    }
}

Invoke-Step "签名 manifest（seq=$newSeq）" {
    if (!$SkipPush) {
        Invoke-Native '更新仓库 git pull' 'git' @('-C', $UpdateRepo, 'pull', '--ff-only') $null
        $pulledSeq = $null
        if (Test-Path -LiteralPath $localManifest) { $pulledSeq = Get-ManifestSeq $localManifest }
        if ($null -ne $pulledSeq -and $pulledSeq -ge $newSeq) {
            throw "拉取后更新仓库 seq 已是 $pulledSeq（≥ 本次 $newSeq），可能有人刚发过版，请重新运行"
        }
    }
    $argv = @((Join-Path $root 'scripts\sign-release.mjs'), '--out', $UpdateRepo, '--seq', "$newSeq",
        '--key', $SigningKey, '--changelog', $changelogArg,
        '--studio-installer', (Join-Path $root "release\ArcDeckStudio-Setup-$StudioVersion.exe"))
    if ($curvaChangelogArg) { $argv += @('--curva-changelog', $curvaChangelogArg) }
    if ($primeChangelogArg) { $argv += @('--prime-changelog', $primeChangelogArg) }
    if ($TestChannel) { $argv += @('--allow-prerelease', '--fw-dir', $fwOutDir) }
    Invoke-Native 'sign-release.mjs' 'node' $argv $root
    $signedSeq = Get-ManifestSeq $localManifest
    if ($signedSeq -ne $newSeq) { throw "签名后 manifest seq=$signedSeq，期望 $newSeq" }
    if (!(Test-Path -LiteralPath (Join-Path $UpdateRepo 'index.html'))) { Write-Warn2 '更新仓库中没有 index.html（web/update-portal/index.html 不存在？）' }
}

if ($SkipPush) {
    Write-Host ''
    if ($TestChannel) {
        Write-Host "[完成] 测试通道产物已就绪（未碰正式 manifest.json，未推送）：Studio $StudioVersion / FW $newFw / seq $newSeq" -ForegroundColor Green
        Write-Info "测试输出目录：$TestOut"
    } else {
        Write-Host "[完成] 本地发版产物已就绪（-SkipPush，未提交/推送）：Studio $StudioVersion / FW $newFw / seq $newSeq" -ForegroundColor Green
        Write-Info "更新仓库目录：$UpdateRepo"
    }
    exit 0
}

# ---- 6. 推送 ---------------------------------------------------------------------
$commitMsg = "release: ArcDeck Studio $StudioVersion / firmware $newFw (seq $newSeq)"
if (!(Confirm-Yes "即将提交并推送 arcdeck-studio 与 arcdeck-update（$commitMsg），继续？")) {
    Stop-Release '已在推送前取消；构建与签名产物保留在本地'
}

Invoke-Step '推送 arcdeck-studio' {
    $branch = (& git -C $root rev-parse --abbrev-ref HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or $branch -eq 'HEAD') { throw '本仓库处于 detached HEAD，无法推送' }
    Invoke-Native 'git add' 'git' @('-C', $root, 'add', '-A') $null
    & git -C $root diff --cached --quiet
    if ($LASTEXITCODE -eq 1) {
        Invoke-Native 'git commit' 'git' @('-C', $root, 'commit', '-m', $commitMsg) $null
    } elseif ($LASTEXITCODE -ne 0) {
        throw 'git diff --cached 执行失败'
    } else {
        Write-Info '没有需要提交的改动'
    }
    Invoke-Native "git push origin $branch" 'git' @('-C', $root, 'push', 'origin', $branch) $null
}

Invoke-Step '推送 arcdeck-update' {
    Invoke-Native 'git add' 'git' @('-C', $UpdateRepo, 'add', '-A') $null
    & git -C $UpdateRepo diff --cached --quiet
    if ($LASTEXITCODE -eq 0) { throw '更新仓库没有任何变化（签名未生效？）' }
    if ($LASTEXITCODE -ne 1) { throw 'git diff --cached 执行失败' }
    Invoke-Native 'git commit' 'git' @('-C', $UpdateRepo, 'commit', '-m', $commitMsg) $null
    Invoke-Native 'git push' 'git' @('-C', $UpdateRepo, 'push') $null
}

if ($Deploy) {
    # 永远全量：不按目标端已存在/大小/时间跳过，所以中断后同版重跑也会补齐全部文件。
    Invoke-Step "直传更新服务器 ${DeployTarget}:$DeployDir（完整同步）" {
        $sshOpts = @('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20')
        if ($DeployKey) { $sshOpts += @('-i', $DeployKey, '-o', 'IdentitiesOnly=yes') }
        $remote = "${DeployTarget}:$DeployDir"
        $ssh = { param([string] $what, [string] $cmd) Invoke-Native $what 'ssh' ($sshOpts + @($DeployTarget, $cmd)) $null }
        foreach ($d in 'studio', 'firmware') {
            if (!(Test-Path -LiteralPath (Join-Path $UpdateRepo $d) -PathType Container)) { throw "更新仓库缺少 $d/ 目录" }
        }
        & $ssh '创建远端目录' "mkdir -p '$DeployDir/studio' '$DeployDir/firmware'"

        # 1) 制品：studio/ + firmware/（manifest 最后发布，客户端不会看到指向缺失文件的清单）
        if (Get-Command rsync -ErrorAction SilentlyContinue) {
            $e = 'ssh -o BatchMode=yes -o ConnectTimeout=20'
            if ($DeployKey) { $e += " -i '" + ($DeployKey -replace '\\', '/') + "' -o IdentitiesOnly=yes" }
            foreach ($d in 'studio', 'firmware') {
                # --ignore-times：每个文件都重传（增量校验仍省流量），临时文件 + rename 不留半包
                Invoke-Native "rsync $d/" 'rsync' @('-rlptz', '--ignore-times', '--human-readable', '--exclude', 'manifest.json',
                    '-e', $e, "$d/", "$remote/$d/") $UpdateRepo
            }
        } else {
            Write-Info '未找到 rsync，改用 scp -r 全量上传'
            foreach ($d in 'studio', 'firmware') {
                Invoke-Native "scp -r $d/" 'scp' ($sshOpts + @('-r', $d, "$remote/")) $UpdateRepo
            }
        }

        # 2) 首页 index.html（原子替换）
        $perms = "'$DeployDir/studio' '$DeployDir/firmware'"
        if (Test-Path -LiteralPath (Join-Path $UpdateRepo 'index.html') -PathType Leaf) {
            Invoke-Native 'scp index.html' 'scp' ($sshOpts + @('index.html', "$remote/.index.html.tmp")) $UpdateRepo
            & $ssh '发布 index.html' "mv -f '$DeployDir/.index.html.tmp' '$DeployDir/index.html'"
            $perms += " '$DeployDir/index.html'"
        } else {
            Write-Warn2 '更新仓库中没有 index.html，首页未更新'
        }

        # 3) 权限：Nginx 以 www-data 运行，必须全员可读、目录可进入，否则 403
        & $ssh 'chmod -R a+rX' "chmod -R a+rX $perms"

        # 4) manifest.json 最后、原子发布
        Invoke-Native 'scp manifest.json' 'scp' ($sshOpts + @('manifest.json', "$remote/.manifest.json.tmp")) $UpdateRepo
        & $ssh '发布 manifest.json' "chmod 644 '$DeployDir/.manifest.json.tmp' && mv -f '$DeployDir/.manifest.json.tmp' '$DeployDir/manifest.json'"
    }
}

# ---- 7. 线上校验 -----------------------------------------------------------------
Invoke-Step "校验 $ManifestUrl 已上线" {
    $want = (Get-FileHash -LiteralPath $localManifest -Algorithm SHA256).Hash
    $deadline = (Get-Date).AddMinutes($VerifyTimeoutMinutes)
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("arcdeck-manifest-{0}.json" -f [Guid]::NewGuid().ToString('N'))
    try {
        while ($true) {
            $seen = '（未获取）'
            try {
                Get-RemoteManifestFile $tmp
                if ((Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash -eq $want) {
                    Write-Info "线上 manifest 与本地签名文件一致（seq=$newSeq）"
                    return
                }
                $seen = "seq=$(Get-ManifestSeq $tmp)"
            } catch {
                $seen = "请求失败：$($_.Exception.Message)"
            }
            if ((Get-Date) -gt $deadline) {
                throw "等待 $VerifyTimeoutMinutes 分钟后线上仍未更新（最后一次：$seen）。请检查 arcdeck-update 的 GitHub Actions「sync-to-server」"
            }
            Write-Info "线上尚未更新（$seen），15 秒后重试…"
            Start-Sleep -Seconds 15
        }
    } finally {
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ''
Write-Host "[发版成功] ArcDeck Studio $StudioVersion / 固件 $newFw / seq $newSeq 已上线：$ManifestUrl" -ForegroundColor Green
exit 0
