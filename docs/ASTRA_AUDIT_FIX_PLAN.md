# ArcDeck Studio 全项目审查修复实施计划（圆桌终版）

> **生成时间**：2026-12-09 04:02 (UTC+8)  
> **参会签字**：`4n` High（主持/裁决）、`6.2sol` High（后端/固件/原生 C++）、`opus-h` High（前端/UI/单测）  
> **跳过项**：`P0-01`（PRIME 2.55 刷写兼容性）明确忽略。

---

## 一、前后端锁定协议与契约（唯一事实源）

### 1. 固件能力位与版本协商
- `cmd1`（设备信息）`capMask`：
  - `bit 0`：支持 `cmd9 [2]` 扩展 `0x40` 推流（携带 `seq/samples/valid/peak/range16`）与 `cmd30` 扩展 17B 故障码。
  - `bit 1`：支持 ITO 模式下 `threshold == 65535` 显式禁用分区 → 映射为前端 `connection.capabilities.curvaZoneDisable`（缺省 `false`）。
- 上位机版本号统一：`README.md` 与 `desktop/package.json` 统一为 **`0.1.0-alpha.13`**（固件维持独立 `0.2.0` 线）。

### 2. 坏通道、禁用哨兵与故障原因码（P1-02 / P2-02 / P2-03）
- **坏通道判据（P1-02）**：
  - `raw` 合法区间严格为 **`1..65534`**；16 帧窗口内任一帧出现 `raw == 0 || raw >= 65535` 即判坏通道，**禁止写入 Flash 参考**，且冷启动加载旧 Flash 参考时逐区校验（坏旧参考隔离不信任，待连续 16 帧合格后自动重建基线）。
- **禁用哨兵（P2-02）**：
  - `threshold[i] == 65535` 为 ITO 合法禁用哨兵。
  - `touch_config_valid()` 放行 `65535`；老 Flash 迁移保留 `65535`（不再改写为 `65534`）。
  - 禁用区行为：强制释放输出（永不触发）、跳过自动/手动校准与漂移检查、保存前保留禁用区旧参考、`cmd30` 故障码恒 `0 (OK)`、扩展推流中 `peak=0`、`range16=0`。
- **细化故障原因码（P2-03）**：
  - `cmd30`：参数 `bit 0` 照旧；参数 `bit 1` 请求追加 **17 字节**（34 个 4-bit 半字节，**偶区在低半字节 `byte[z>>1] & 0x0F`，奇区在高半字节 `byte[z>>1] >> 4`**）。老固件短包不带该 17B，宿主按 `null` 处理。
  - 故障码值域与优先级（**超时 > 坏值 > 极差 > 漂移 > 正常**）：
    - `0`：正常（禁用区恒为 `0`，前端先通过 `threshold === 65535` 判定禁用）
    - `1`：通信超时 / PSoC 掉线
    - `2`：坏通道（`raw == 0` 或 `raw >= 65535`）
    - `3`：16 帧极差超限（浮地 50Hz / 噪声过大）
    - `4`：漂移超限
  - JSON `curva-ito-status` 响应：保留原有 `faultZones` 字段，新增可选 `faultCodes`（长度 34 的整数数组 `0..4`，按逻辑区映射；老固件为 `null`）。

### 3. 高频 20ms 实时推流与 300Hz 峰值/极差（P1-03）
- **线协议**：
  - 宿主在维护/推流开启时，若固件支持 `capMask bit 0`，通过 `cmd9` 参数 `2` 开启扩展推流。
  - `0x40` 推流帧保留原有 **164B 前缀**（完全向后兼容），紧随其后追加 **143B**：
    - `seq: u32` (LE，每 20ms 窗口递增)
    - `samples: u16` (LE，本窗口内累计的 300Hz 原始样本数)
    - `valid: u8`（位 0 = 窗口数据有效，断流/刚切模式/禁用清零）
    - `peak[34]: u16` (LE，本 20ms 窗口内相对启窗基线的最大正差值，禁用区为 `0`)
    - `range16[34]: u16` (LE，本窗口内结束的连续 16 原始帧最大极差，断流作废为 `0`，禁用区为 `0`)
  - 总负载 `164 + 7 + 68 + 68 = 307B`（加 9B 帧头尾共 `316B`）。固件编码器/出帧缓冲区与宿主/JS 帧解析器按命令放行扩展长度（上限 ≥ 512B），响应回包优先级高于 `0x40` 推流（队列满丢旧推流保新，绝不阻塞管理应答）。
- **宿主 IPC (`snapshot`)**：
  - `snapshot.frames` 保持原有计数语义不变；
  - 新增 `snapshot.curvaStream`（老固件或未开扩展推流时为 `null`）：
    ```json
    {
      "generation": 1,
      "gap": false,
      "frames": [
        { "seq": 12, "samples": 6, "valid": true, "peak": [/*34 逻辑区*/], "range16": [/*34 逻辑区*/] }
      ]
    }
    ```
  - 单 CDC 读者按帧 ID 分流：管理应答进应答槽，`0x40` 进有界 FIFO 队列供 `StudioBackend::tick()` 批量映射到逻辑区并随 `snapshot` 下发（队列溢出置 `gap: true`，重连/断流递增 `generation`）。

### 4. ITO A 区触摸延迟生效（P2-01）
- 移除 `firmware/src/main.c` 中三处 `touch.mode != TOUCH_ITO` 延迟绕过（`delayed_touch_a`、`touch_pack5_delayed`、`curva_hid_input_get`）。
- `touch_delay_ms == 0` 时零延迟直通；`> 0` 时走 1ms 延迟环。
- 切换模式、进出维护态、修改延迟/配置或流重置时清空延迟环防鬼触。

### 5. 游戏 DLL 线程拆分与按键短脉冲锁存（P1-01）
- `io/mai2.cpp` + `io/core.cpp`：
  - 每玩家独立异步写线程 + 覆盖单槽（灯光只保留最新状态，250ms 心跳独立优先防饿死，控制帧禁被灯效覆写）；
  - 读写禁止共享阻塞 I/O 锁；热插拔/重连换代：停投递 → `CancelIoEx` → 等 I/O 完成 → 关句柄 → 清槽与锁存 → 推触摸零态 → 重连后重发灯态；保留模块 pin，不在 `DllMain` 阻塞 `join`；
  - 触摸输入：HID 逐包、PRIME 逐完整帧在每玩家单线程内按序回调边沿变化，不再吞掉中间帧；
  - 按键输入：同短锁内更新当前电平 `live` 与累计上升沿 `latched_rise`；`mai2_io_poll()` 原子返回 `live | latched_rise` 并清 `latched_rise`（单周期 `0→1` 锁存，无粘滞无连发，保留投币去重，断线归零）。

### 6. 文件选择框不阻塞心跳（P2-05）
- `io/studio_host.cpp` + `io/studio_platform.cpp`：
  - 将原生文件选择对话框从 `StudioBackend::tick()` 移出，通过 `PostMessage` 投递到 UI STA 线程单实例执行；
  - 携带 `requestId` 与 `connectionGeneration`；重入返回 `busy`，投递失败/窗口关闭释放锁，取消或完成均仅应答一次；后端复核代次后再续办，期间 `tick()` 心跳与实时流全程不中断。

### 7. 前端 Curva 全站 `1~999` 统一 + 独立禁用开关 + 诊断与打包（P2-02 / P2-03 / P2-04 / P2-06）
- **全站 `1~999` 统一**：
  - 消灭所有暴露原始阈值的地方：Curva 全屏 TEST（`curva-test-threshold` 输入框、顶部 `d / T_on / 释放` 读数、柱状图 tooltip、报错文案）、一键校准结果明细（`renderer.js:3396`）、`ui-model.js` 文案；
  - 释放线按 `thresholdDisplay(Math.round(T * 13 / 20))` 显示，实时 `d` 用 `intensity(raw, baseline)`（0~999）显示。
- **独立「禁用该分区」开关**：
  - 在 **设备概览（当前选中区）**、**参数与映射（每区）**、**Curva 全屏 TEST（当前区）** 三处提供统一开关，禁用时输入框置灰显示「已禁用」，后台写入 `65535`；取消禁用时从 `saveCurvaBase` 恢复原非 0 灵敏度（缺省 122）。
  - `saveCurvaBase` 改为**按分区局部 patch**：仅启用且校准成功的区写入新值；禁用区及校准失败区保留旧非 0 值，不覆盖新校准结果。
  - 若 `connection.capabilities.curvaZoneDisable` 为 `false`（老固件）且处于 ITO 模式，隐藏/禁用该开关并给出升级提示。
  - 严格遵循 Candy Pop + Cozy Candy Dark 双主题、9:16 竖屏安全区、`font:` 必须含 `"Microsoft YaHei"` 兜底。
- **P2-03 诊断细化**：
  - 先以 `threshold === 65535` 判禁用（不告警）；再按 `faultCodes` 区分通信超时（`1`）、坏通道（`2`）、极差超限/浮地（`3`）、漂移（`4`）；仅统计 code `3` 判定“浮地 50Hz”，出现 code `1` 或 `gap100ms > 0` 时不报浮地；无 `faultCodes` 时降级兼容旧 `faultZones`。
- **P2-04**：PRIME 重连状态文案增加保守提示（如“若刚修改过参数且未保存，请重新保存”）。
- **P2-06**：`README.md` 与 `desktop/package.json` 版本号统一为 `0.1.0-alpha.13`；`scripts/package-release.mjs` 增加 UF2 源码修改时间/过期校验，防止漏编固件。

---

## 二、分工与并行执行计划

| 负责方 | 范围 | 产出与自测 |
|---|---|---|
| **`6.2sol` High** | `firmware/src/{core.h,core.c,main.c}`, `firmware/tests/core_test.c`, `io/{mai2.cpp,core.cpp,device_io.cpp,studio_backend.cpp,studio_host.cpp,studio_platform.cpp,studio_config.cpp,...}` | P1-01, P1-02, P1-03(固件+C++), P2-01, P2-02(固件), P2-03(固件+C++), P2-05；编译 UF2 + `io/build.ps1` SELF TEST PASS |
| **`opus-h` High** | `desktop/src/{index.html,style.css,renderer.js,ui-model.js,mock-host.js}`, `tests/*.test.cjs`, `scripts/package-release.mjs`, `README.md`, `desktop/package.json` | P1-03(前端), P2-02(全站 1~999 + 独立禁用开关), P2-03(前端), P2-04, P2-06；全量 JS 单测 PASS |

**额度兜底**：任一方撞额度墙时，优先由另一方接棒；`4n` High 仅在双端同时撞墙时兜底，默认保留额度用于最终只读终审。
