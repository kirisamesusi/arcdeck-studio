# PRIME Touch V9（8.25.2-6）/ FW 2.55 接入 ArcDeck Studio 集成方案

> **关联文档**：完整逆向分析、固件二进制结构、HID 命令表、刷机协议与说明书规范见 [PRIME_TOUCH_V9_FW255_ANALYSIS.md](./PRIME_TOUCH_V9_FW255_ANALYSIS.md)。
> **审计基线**：基于 ArcDeck Studio 当前源码 `io/prime.hpp`、`io/prime.cpp`、`io/studio_prime.hpp`、`io/studio_prime.cpp`、`io/firmware_image.cpp`、`desktop/src/prime-model.js` 逐行比对得出。

---

## 一、现状差距矩阵（ArcDeck 现有 2.47 实现 vs PRIME V9 / FW 2.55）

ArcDeck Studio 已经具备了相当完整的 PRIME Touch 2.47 基础能力（HID 通道、34 区参数读写、高级参数、ISP 刷机、2.47 版 `ZoneOptimiser`），但对照本次 V9（`8.25.2-6`）与 `PrimeTouch2.55.bin` 更新，存在 **4 处必须优先修复的兼容性/阻断项** 与 **5 项核心新功能缺口**：

| 分类 | 能力项 | ArcDeck 现状（代码位置） | V9 / FW 2.55 要求 | 状态 |
|---|---|---|---|---|
| **阻断 / 兼容** | 固件白名单清单 | `io/firmware_image.cpp:321-326` 与 `desktop/src/prime-model.js:89-103` 仅内置 `PrimeTouch2.47正式版.bin` | 需加入 `PrimeTouch2.55.bin`（`size=83428`, `md5=bcef69603ab6313e8b3ba6265f5cb828`, `sha256=14d7bb0bd25ca314493dbdb61ff436ca17c71da8a2818c1bd6c0a49a9394054e`） | **阻断，必改** |
| **阻断 / 兼容** | `CMD_TP_SET_GATE (0x48)` 回包长度 | `io/prime.cpp:21` 写死 `return 6;`，`io/prime.cpp:172` 严格判等 | V9 中 `REPLY_LENGTHS[0x48] = 4` 且兼容 **4 或 6 字节**；若 FW 2.55 返回 4 字节将直接抛 `PRIME 命令应答长度不匹配` | **高危，必改** |
| **阻断 / 兼容** | ISP 擦除 `memory_class` 分档 | `io/prime.cpp:314` 用 `<=`：83,428 B → **档 5** | V9 `flash.py` `_memory_class` 用 `>`（`[FLD]` L715-732）：83,428 B → **档 4**（需结合实机确认 BL 擦除行为） | **需核验** |
| **阻断 / 兼容** | A 区延迟 `aDelay` 版本门槛 | `io/studio_prime.cpp:94,120` 与 `prime-model.js:132` 设为 `4.28+` | V9 实测与固件 `TPMAP` 注释表明 `A_DELAY` 需 **`4.68+`**，`BASE_TUNE` 需 **`4.69+`**（低版本读 `0x5B`/`0x59` 可能返回 `0x82 UNNO`） | **需升级** |
| **核心新功能** | **一键自动优化（V9 固定增益 + A/B 边缘二次校准 + 串扰约束）** | `prime-model.js:151-351` 仅有 2.47 版 `solve()`（自动求 gate+gain），无分区固定增益、无分区余量、无 A/B 边缘二次校准、无串扰约束、无校准预设 | 需完整支持 V9 流程：5s 倒计时 → 写校准 ACC/平滑（不改写 34 区 ACC 表）→ 8s 空载噪声 → 34 区 A1→E8 单指中心按压（每区 5s）→ A/B 16 区边缘二次校准（10% 余量）→ 分区固定增益（默认 A–E 1.0x）+ 分区余量（A55/B35/C15/D50/E40）+ 串扰约束 → 写 Flash 并回读验证 | **缺失（P0）** |
| **核心新功能** | **全屏 TEST 调试模式（`DebugScreen`）** | 仅主窗口内嵌触摸盘视图，无全屏仿游戏 TEST 实时调参视图 | 无边框置顶全屏：上半区 34 区实时触摸盘（30 Hz，`0xC1` 实时电平+位图），下半区区块切换（‹ ›）+ 阈值/死区/增益实时调节 + 一键应用本区 + `Esc` 退出 | **缺失（P1）** |
| **核心新功能** | **保存后回读校验与安全重试** | `io/studio_prime.cpp:82-85,184` 执行 `run(0x44)` 后直接返回，**未回读校验** | V9 在 `CMD_TP_SAVE (0x44)` 后回读 7 类参数（阈值/死区/增益/ACC/平滑/基线/AGC），不一致自动重写 1 轮，最多 `3` 次（间隔 3.5s / 单次超时 9s），仍失败中止擦写防坏块 | **缺失（P0）** |
| **核心新功能** | **上电 / 重连 / 烧录后 10 秒禁触保护锁** | 枚举/烧录完成后未做 10s 禁触倒计时锁 | 说明书红线：上电、重连、烧录重启后 10 秒内严禁触碰面板及发起校准 | **缺失（P0）** |
| **参数与预设** | 出厂默认预设 & 分组偏移 & 校准预设导入导出 | `prime-model.js:25-46` 为 2.47 版 `FACTORY`；无分组批量偏移；无 `PRIME一键校准预设` 导入/导出 | 同步 V9 `DEFAULT_AUTO_TUNE_PRESET`（2026-12-04 版）、更新 `FACTORY.accLut`（如 B/C/E 避让窗口）、支持分组偏移（gate −31..+59 / gain −24..+24 / filter −8..+8） | **部分缺失（P1/P2）** |

---

## 二、底层 C++ 驱动与后端改造方案

### 2.1 `io/firmware_image.cpp` — 固件白名单更新
- 在 `prime_manifest()`（`io/firmware_image.cpp:321-326`）的 `releases` 数组中追加 `2.55` 条目：
  ```cpp
  Object{
    {"version", "2.55"},
    {"internalVer", ""}, // 待首次实机烧录后用 CMD_GET_FWVER (0x21) 读回真实 "4.xx" 并补填
    {"filename", "PrimeTouch2.55.bin"},
    {"size", 83428},
    {"md5", "bcef69603ab6313e8b3ba6265f5cb828"},
    {"sha256", "14d7bb0bd25ca314493dbdb61ff436ca17c71da8a2818c1bd6c0a49a9394054e"}
  }
  ```
- **注意**：`check_prime_internal_version()`（`io/firmware_image.cpp:312-319`）在 `internalVer` 为空串时会自动跳过强比对并给出提示，不会阻断首次实机验证；实机刷完读出 `CMD_GET_FWVER (0x21)` 返回的 `major.minor` 后，再将 `internalVer` 固化进白名单。

### 2.2 `io/prime.cpp` — HID 协议兼容性与刷机修复
1. **`CMD_TP_SET_GATE (0x48)` 回包长度兼容（必改）**：
   - 当前 `io/prime.cpp:21` 返回 `6`，`io/prime.cpp:172` 仅对 `0x5b` 放宽了 `16 || 17`。
   - 改为对 `0x48` 同样放宽：接受 **`data.size() == 4 || data.size() == 6`**（与 V9 一致，兼顾旧 2.47 与新 2.55 固件）。
2. **`memory_class` 擦除分档核验（`io/prime.cpp:314`）**：
   - 当前：`size <= 65536 ? 4 : 5` → 对 83,428 B 发 `0x8a, 0x05, 0x77`。
   - V9 `flash.py`：`size > 65536` 为 4（具体分界为 `>8K / >16K / >32K / >64K` 对应不同档位，83,428 B 实测走档 4）。
   - **建议**：先用现有 2.47 刷机日志或 1 台测试板验证 Bootloader `0x77` 对档 4 与档 5 的实际擦除范围（是否档 4=128KB、档 5=256KB），与 V9 `flash.py` 对齐后再锁定，避免过度擦除覆盖参数页。
3. **烧录后 10 秒禁触事件**：
   - `PrimeChannel::flash()` 末尾读回新版本发送 `stage: "done"` 时，附带 `coolDownSec: 10`，通知前端进入 10 秒禁触倒计时锁。

### 2.3 `io/studio_prime.cpp` — 保存回读校验、版本门控与校准支撑
1. **保存后回读校验与安全重试（`prime-save` / `set_zones`）**：
   - 新增 `PrimeControls::save_and_verify()`：
     1. 发送 `CMD_TP_SAVE (0x44)`（超时 5000 ms）；
     2. 等待设备写入完成后，回读阈值(`0x41`)、死区(`0x49`)、增益(`0x4A`)、AGC(`0x4D`)、基线(`0x4B`)、单区滤波(`0x54`，若支持)、ACC LUT(`0x57`，若支持)；
     3. 与目标快照比对，不一致则间隔 `3500 ms` 重写受影响项并再 `0x44`，最多 `3` 轮；
     4. 3 轮仍失败则立即中止擦写，返回结构化错误 `{ok: false, reason: "verify-mismatch", diff: ...}`，严禁无限重试损坏 Flash。
2. **精细化版本门控**：
   - 在 `PrimeControls::advanced()` 中，对 `0x59 (BASE_TUNE)` 和 `0x5B (A_DELAY_ALL)` 捕获 `0x82 (UNNO)` 降级为 `null`，避免旧固件打开高级页整体报错（替代目前统一按 `supports(28)` 一刀切）。
3. **校准期临时参数接口**：
   - 支持一键优化流程下发“校准期临时 ACC 范围（`0–8`）与平滑（A8/B16/C8/D8/E16）”以及“校准期关闭/切低 RCP 1x(19)”；注意按说明书要求，校准期临时 ACC 范围**不得覆盖用户 34 区 ACC 表**。
4. **并发与防冲突（复用现有机制）**：
   - ArcDeck 在 `io/prime.cpp:199-201, 227-229, 279-287` 已有 `prime_game_active()`、`prime_flash_active()`、`prime_monitor_active()` 三重互斥锁，已经比 V9 原生程序更安全，**保持并复用于全屏 TEST 模式与一键自动优化**；进入刷机前确保 `PrimeChannel::stream(false)` 释放 HID 句柄（`io/prime.cpp:297` 已具备）。

---

## 三、前端模型与 UI 集成方案

### 3.1 `desktop/src/prime-model.js` — 算法与数据模型升级
1. **同步 `BUILTIN_MANIFEST`**：与 `io/firmware_image.cpp` 同步加入 `PrimeTouch2.55.bin` 的 `size / md5 / sha256`。
2. **新增 V9 默认校准预设 `DEFAULT_AUTO_TUNE_PRESET`**：
   - `calibrationSeconds: 5`
   - `marginPctByGroup: { A: 55, B: 35, C: 15, D: 50, E: 40 }`
   - `edgeRecheck: true`, `edgeMarginPct: 10`
   - `baselineTarget: { step: 1, idleDiv: 200, touchDiv: 5000 }`
   - `rcpLevel: 19`（低 1x）
   - `uniform: false`, `uniformThreshold: 60`
   - `fixedGains: { A: { enabled: true, gain: 10 }, B: ..., C: ..., D: ..., E: ... }`（默认全部 1.0x）
   - `accRanges: { A: [0, 8], B: [0, 8], C: [0, 8], D: [0, 8], E: [0, 8] }`
   - `filterShifts: { A: 3, B: 4, C: 3, D: 3, E: 4 }`（8/16/8/8/16 帧）
   - `autoApply: true`, `saveToFlash: true`
3. **新增 V9 核心纯函数（便于单元测试）**：
   - `thresholdFromMargin(pressMean, marginPct)`：
     $$\text{threshold} = \text{clamp}\left(1,\, 255,\, \text{pyRound}\left(\max(0, \text{pressMean}) \times \frac{100 - \text{clamp}(0, 99, \text{marginPct})}{100}\right)\right)$$
   - `solveWithFixedGain(idleSamples, pressSamples, fixedGain, options)`：死区仍按空载噪声求解（不受固定增益影响），增益锁定为 `fixedGain`（×10 定点，10..255），重新计算 `pressOut` 与 `idleOut`。
   - `crosstalkSustainedLevel(frames)`：计算非目标区在 5 帧滚动中位数序列上的 95% 分位数（`CROSSTALK_SUSTAIN_FRAMES=5`, `CROSSTALK_PERCENTILE=0.95`）。
   - `constrainThresholdToCrosstalk(threshold, crosstalkLevel, pressOutput)`：
     $$\text{required} = \text{level} + \max(2,\, \text{pyRound}(\text{level} \times 0.15))$$
     $$\text{safeLimit} = \text{pressOutput} \times 0.50$$
     $$\text{threshold}' = \max(\text{threshold},\, \min(\text{required},\, \text{safeLimit}))$$
   - `validateAutoTunePreset(json)` / `exportAutoTunePreset(preset)`：兼容 V9 `format: "PRIME一键校准预设", version: 1` 格式（导入仅回填前提设置，不写设备）。
   - `applyGroupOffset(params, group, { gateDelta, gainDelta, filterDelta }, fwVersion)`：支持分组偏移（gate −31..+59，gain −24..+24，filter −8..+8）并做边界截断。
4. **更新 `features(fwVersion)`**：细分 `gateMax`（4.22+）、`zoneFilter`（4.20+）、`accLut`（4.28+）、`aDelay`（4.68+，兼容 4.28 探针）、`baseTune`（4.69+，兼容探针）。

### 3.2 一键自动优化向导 UI（`desktop/src/renderer.js` / `index.html`）
升级现有 PRIME 校准向导为 **V9 全流程状态机**（对应官方“34 个区块单指按一轮半”）：
1. **10 秒禁触红线守卫**：设备刚连接、重连或刷机重启后，界面顶部显示醒目红条倒计时 `10s`，倒计时未结束时禁用「开始一键自动优化」按钮。
2. **前提设置折叠面板**：默认加载 `DEFAULT_AUTO_TUNE_PRESET`（用户可直接点开始），支持展开修改：
   - A–E 分区阈值余量、A–E 固定增益勾选与倍率（「恢复当前值」取各区当前增益中位数且不自动勾选）、A/B 边缘二次校准开关、校准 RCP/平滑/基线目标、预设导入/导出。
3. **8 步交互向导**：
   - Step 1：前置检查（HID 已连接、34 区读取非全 0/无超时、提示戴好常用手套）；
   - Step 2：双手离开 5 秒倒计时；
   - Step 3：下发校准期临时参数 + 8 秒空载噪声采集（进度条 + 实时底噪）；
   - Step 4：**第一轮（34 区中心按压）**：高亮当前目标区（A1→E8），单指指腹轻按中心每区 5 秒，复用 `classifyOptimiserFrame()` 拦截误按邻区，同时记录非目标区串扰样本；
   - Step 5：**半轮（A/B 16 区边缘二次校准）**：对 A1–A8、B1–B8 逐一提示按压外缘/交界敏感点，按 10% 二次余量收紧阈值；
   - Step 6：计算最终 34 区 `threshold / gate / gain`（应用固定增益与串扰约束），展示变更摘要表（旧值 vs 新值 + SNR/串扰预警）；
   - Step 7：批量下发并执行 `save_and_verify()`（写 Flash + 回读 7 类参数 + 最多重试 3 轮，期间显示「请勿拔线或断电」）；
   - Step 8：完成页（「参数已保存」或明确中止原因与排查指引，提供「进入全屏 TEST 验证」快捷入口）。

### 3.3 全屏 TEST 调试模式 UI（对标 V9 `DebugScreen`）
在 PRIME 页面新增「全屏 TEST 模式」按钮（并在一键优化完成后提供入口）：
- **窗口形态**：利用 Electron / WebView2 全屏 API（`requestFullscreen()` + 桌面宿主窗口置顶/无边框切换），按 `Esc` 或点击右上角退出按钮恢复原窗口并自动关闭未保存的临时流（或保持当前连接）。
- **上半区（约 70% 高度）**：高对比度 34 区圆形触摸盘（类似游戏 TEST 界面），由 `prime-levels` 事件（`0xC1` 实时流，30 Hz，节流 `>=30 ms` 已在 `io/prime.cpp:146` 实现）驱动：
  - 实时高亮已触发区块、显示各区实时整形电平与阈值进度、点击任意区块即选中为当前调参目标。
- **下半区（约 30% 高度）**：单区快速调参栏：
  - 区块切换器（`‹` / `›` 及当前区块名 `A1..E8`，支持键盘左右方向键切换）；
  - 三个即时调节器：阈值（`0..255`）、死区（`0..gateMax`）、增益（`1.0x..25.5x`，步进 `0.1`）；
  - 「应用本区块」按钮（即时下发 `0x43` + `0x48`）与「保存到设备」按钮（触发 `save_and_verify()`）；
  - 状态指示：若检测到游戏串口启动（`fault` 事件），自动退出流并弹出醒目提示。

### 3.4 高级参数页补齐与 COM 协同
- 在现有高级参数页中补充：**批量分组偏移（A–E 组级 gate / gain / filter 相对调整）**、**出厂预设一键回填**（区分 2.47 / 2.55 对应 ACC 表）。
- **COM 口协同**：ArcDeck 已有 `desktop/native/ArcDeckPortHelper.cs` 负责 PRIME COM 口固定（`VID_0416&PID_1100&MI_01`），无需重复移植 V9 的 `comport.py` 注册表逻辑；只需确认 PortHelper 提示文案与 1P=COM3 / 2P=COM4 约定保持一致即可。

---

## 四、兼容性门控、风险防护与测试验证清单

### 4.1 风险防护清单
1. **Flash 擦写安全**：写入与回读期间锁定 UI 并提示「切勿拔线/断电」；回读不一致最多自动重写 1 轮（总计 3 次尝试），失败即停并提示换线/换口，防止重复擦写损坏 Flash 或触发 `Invalid Params configuration !`。
2. **双端白名单一致**：`io/firmware_image.cpp` 与 `desktop/src/prime-model.js` 的 `BUILTIN_MANIFEST` 必须保持字段完全一致，严禁绕过 MD5 + SHA-256 校验。
3. **10 秒禁触锁**：连接/重连/烧录重启后强制 10 秒冷却期，防止基线未收敛时误校准导致“按不触发”。
4. **游戏冲突保护**：保持 `prime_game_active()` 轮询，游戏启动时自动停止全屏 TEST 实时流与禁止刷机/写参。

### 4.2 测试验证清单
- **单元测试（`tests/` & `desktop/src/smoke.cjs`）**：
  - `prime-model.js`：`verifyFirmware()` 校验 `PrimeTouch2.55.bin` 通过、篡改 1 字节拦截；
  - `thresholdFromMargin()`、`solveWithFixedGain()`、`crosstalkSustainedLevel()`、`constrainThresholdToCrosstalk()` 数值与 Python 3 `pyRound` 语义完全对齐；
  - `DEFAULT_AUTO_TUNE_PRESET` 导入/导出与旧版缺 `fixedGains` 预设向后兼容。
- **Mock 集成测试（`desktop/src/mock-host.js`）**：
  - 模拟 `0x48` 返回 4 字节与 6 字节两种应答；
  - 模拟 `save_and_verify()` 第 1 次回读不一致自动重写成功、连续 3 次失败中止擦写；
  - 模拟 10 秒禁触倒计时、一键自动优化（34 区 + A/B 16 区边缘）、全屏 TEST 模式打开/调参/`Esc` 退出。
- **实机回归测试（需实体 PRIME 主控板）**：
  1. 刷写 `PrimeTouch2.55.bin` → 记录 `CMD_GET_FWVER (0x21)` 真实 `major.minor` 并回填 `internalVer`；核实 `memory_class` 档 4 与档 5 行为；
  2. 上电 10 秒静置后执行完整一键自动优化（34 区 + A/B 边缘）→ 验证保存回读通过、断电重连参数保留；
  3. 进入全屏 TEST 模式测试 30 Hz 流畅度、单区实时调参生效与 `Esc` 退出；
  4. 启动游戏验证 `prime_game_active()` 自动让出 HID 通道、无串口冲突。

---

## 五、分阶段实施路线图与改动文件清单

| 阶段 | 目标 | 建议改动文件 |
|---|---|---|
| **P0（立即可用 + 兼容 2.55）** | 1. 白名单加入 `PrimeTouch2.55.bin`；<br>2. 修复 `0x48` 4/6 字节回包兼容与核验 `memory_class`；<br>3. 实现 `save_and_verify()` 保存回读校验；<br>4. 上电/刷机后 10 秒禁触倒计时锁；<br>5. `prime-model.js` 补齐 V9 固定增益 / 余量 / 串扰约束 / 默认预设算法。 | `io/firmware_image.cpp`<br>`io/prime.cpp`<br>`io/studio_prime.hpp`<br>`io/studio_prime.cpp`<br>`desktop/src/prime-model.js` |
| **P1（核心体验对齐 V9）** | 1. 升级一键自动优化向导 UI（5s 倒计时 + 8s 空载 + 34 区 + A/B 16 区边缘二次校准 + 固定增益面板）；<br>2. 新增全屏 TEST 调试模式（`DebugScreen` 对标）；<br>3. `mock-host.js` 与 `smoke.cjs` 补齐自动化测试。 | `desktop/src/renderer.js`<br>`desktop/src/index.html`<br>`desktop/src/style.css`<br>`desktop/src/mock-host.js`<br>`desktop/src/smoke.cjs` |
| **P2（精细调参增强）** | 1. 批量分组偏移（gate/gain/filter）；<br>2. 校准预设 JSON 导入/导出（兼容 V9 格式）；<br>3. 高级页按固件版本细粒度降级（`4.68+` / `4.69+`）。 | `desktop/src/prime-model.js`<br>`desktop/src/renderer.js`<br>`io/studio_prime.cpp` |
