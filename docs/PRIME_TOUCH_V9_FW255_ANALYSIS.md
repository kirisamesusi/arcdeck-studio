# PRIME Touch V9 / FW 2.55 逆向分析报告

> **分析对象**：固件 `PrimeTouch2.55.bin`、控制中心 Python 字节码反汇编（`prime_center` 主模块顶层、`comport`、`flash`）、随附说明书。
> **证据目录**：`.trimind/prime_v9_extract/`。Part 1 只使用下面 5 个文件（行号均为该文件内的行号）：
>
> | 缩写 | 文件 | 内容 |
> |---|---|---|
> | `[MAN]` | `manual_text.txt` | 说明书全文 |
> | `[FW]` | `fw_255_summary.txt` | 固件向量表、ASCII 字符串、USB 描述符扫描（偏移为**文件偏移**，括号内为映射地址） |
> | `[TOP]` | `sec_module_top.txt` | 主程序 `<module>` 顶层反汇编：常量、命令字、预设、类定义 |
> | `[COM]` | `comport_dis.txt` | `comport.py` 完整反汇编 |
> | `[FLD]` | `flash_dis.txt` | `flash.py` 完整反汇编 |
>
> **标注约定**：**「实测」** = 直接读自反汇编常量或指令；**「推断」** = 由多处证据组合得出；**「未见」** = 在上述 5 个文件中找不到依据。
> Python 3.13 `COMPARE_OP` 的 oparg 解码规则：`oparg>>5` → `< <= == != > >=`（例如 18 为 `<`，88 为 `==`，119 为 `!=`，148 为 `>`，188 为 `>=`）。下文涉及比较方向的结论都按这个规则解读。

---

## 一、更新概览与版本信息

### 1.1 版本标识（实测）

| 项 | 值 | 出处 |
|---|---|---|
| 控制中心程序版本 | `PROGRAM_VERSION = '8.25.2-6'` | `[TOP]` L799-800 |
| 说明书版本 | 「V8.25.2-6 · 一键校准固定增益分支」 | `[MAN]` L4 |
| 默认启动预设 | 「随附的 2026-12-04 版」；导入旧预设时缺少固定增益字段也能读 | `[MAN]` L102 |
| 预设格式标识 | `format='PRIME一键校准预设'`，`version=1` | `[TOP]` L843-847 |
| 固件文件 | `PrimeTouch2.55.bin`，**83,428 B（0x145E4）** | `[FW]` L1 |
| 固件内结构体注释 | `V8.25.2: runtime tuning parameters…`、`V2.42: runtime-adjustable baseline walker…`、`V2.44: per-zone report delay for A1..A8` | `[FW]` L710、L724、L729 |
| 控制中心的固件功能门槛 | `ZONE_FILTER_MIN_VERSION=(4,20)`、`GATE60_MIN_VERSION=(4,22)`、`ACC_LUT_MIN_VERSION=(4,28)` | `[TOP]` L335-336、L365-366、L801-802 |

### 1.2 「V9」与 V8.25.2-6 分支的关系

- **字符串 “V9” 在 5 个证据文件里都没有出现（未见）。** 程序和说明书内部的版本号都是 `8.25.2-6`。因此“V9”应理解为对外发布代号或安装包名，代码仍属于 **V8.25.2 分支的第 6 个修订**。说明书把它称为“一键校准固定增益分支”（`[MAN]` L4）。
- **“2.55” 只出现在文件名里。** 固件字符串中没有 `2.55`（未见）。设备运行时自报的版本按 `(major, minor)` 比较，门槛值是 `(4,20)/(4,22)/(4,28)`，属于 **4.x 编号体系**（推断：设备读回的版本号是 4.x，与文件名 2.55 不是同一套编号）。设备读版本的方法见 §3.3.6。
- 固件结构体注释同时出现了 `V8.25.2` 和 `V2.42/V2.44`（`[FW]` L710/L724/L729）。推断：`V2.xx` 是固件参数页布局的修订号，`V8.25.2` 对应控制中心分支，两者都按“追加字段、不改旧偏移”的方式演进。

### 1.3 本次官方更新核心亮点：证据核对

| # | 亮点 | 证据状态 | 依据 |
|---|---|---|---|
| H1 | **扫描避开 ITO 走线对 B/C/E 区的干扰** | **未见直接证据**（5 个文件中没有 `ITO`、`走线` 字样，也没有以 B/C/E 命名的抗干扰函数）。有间接载体，见 §2.6 | `[FW]` `ACC_lut[34]`、`rxbg/txbg`、`unch`、CDMA；`[TOP]` 出厂 ACC 表中 B 区的行窗口整体后移 |
| H2 | **一键自动优化 + 分区固定增益** | **实测** | `[MAN]` L41-66；`[TOP]` `DEFAULT_AUTO_TUNE_PRESET.fixed_gains` A–E 全部 `{enabled: True, gain: 10}`（L892-915），`GAIN_SCALE=10` → 1.0x（L833-834） |
| H3 | **全屏 TEST 调参模式** | **Part 1 文件中未见**（`[MAN]` 没有提及；`[TOP]` 只能看到类名 `DebugScreen`（L1357-1362）和 `CalibrationScreen`（L1349-1354））。细节留给 Part 2（§3.6），上一版草稿内容见附录 A.4 | — |

其它可以从 Part 1 证据直接确认的更新：

| 更新 | 依据 |
|---|---|
| A/B 边缘二次校准（`edge_recheck=True`，`edge_margin_pct=10`） | `[TOP]` L861-866；`[MAN]` L50 |
| 分区阈值余量 A55/B35/C15/D50/E40 | `[TOP]` L852-859；`[MAN]` L49 |
| 保存后回读校验：最多 3 次，单次超时 9 s，重试间隔 3.5 s | `[TOP]` L503-510（`SAVE_VERIFY_MAX_ATTEMPTS/TIMEOUT_MS`、`SAVE_RETRY_DELAY_MS`）；`[MAN]` L103-108 |
| 原生 HID 固件烧录（flash 模块的 docstring 写着 “recovered from the v…”，后半截断） | `[FLD]` L4 |
| 一键将 CDC 口固定为 1P=COM3 / 2P=COM4 | `[COM]` L38-39 |

---

## 二、固件 `PrimeTouch2.55.bin` 逆向与代码特征分析

### 2.1 映像布局与向量表（实测，`[FW]` L1-27）

| 向量 | 偏移 | 值 | 说明 |
|---|---|---|---|
| 初始 SP | 0x00 | `0x20007D58` | SRAM 栈顶 |
| Reset | 0x04 | `0x08004185` | Thumb 位为 1，实际入口 `0x08004184` |
| NMI | 0x08 | `0x08009115` | |
| HardFault | 0x0C | `0x080078AD` | |
| MemManage | 0x10 | `0x080090B1` | |
| BusFault | 0x14 | `0x08005CB9` | |
| UsageFault | 0x18 | `0x0800A885` | |
| 保留 | 0x1C-0x28 | `0` | |
| SVCall | 0x2C | `0x08009585` | |
| DebugMon | 0x30 | `0x08007321` | |
| PendSV | 0x38 | `0x0800921D` | |
| SysTick | 0x3C | `0x0800A171` | |
| IRQ0-7 | 0x40-0x5C | `0x0800419F` | 公共默认处理（Default_Handler） |

**推断：**
- **应用基址为 `0x08004000`**：全部向量都在 `0x0800_4xxx` 以上，`[FW]` 的地址映射也是“文件偏移 + 0x08004000”。所以 `0x08000000-0x08003FFF`（**16 KB**）归 Bootloader 使用，`.bin` 里只有 APP。这与 flash 模块“AP ↔ BL 两种 PID”的设计吻合（§3.3）。
- 镜像结束地址为 `0x08004000 + 0x145E4 = 0x080185E4`。
- SP = `0x20007D58`，在 `0x20008000`（32 KB SRAM 上界）之下，说明 MCU 至少有 32 KB SRAM。
- 尾部型号串（文件偏移 0x14408）`APXnnnA0AP8457--F415CBT7AP8457--P` 中有 `F415CBT7`，形似 **AT32F415CBT7 类 Cortex-M4（128 KB Flash / 32 KB SRAM）**。`AP8457` 是触控 AFE 型号，厂商串为 `Anapex`。MCU 型号属于推断，没有核对外设寄存器。

### 2.2 USB 设备描述符与字符串（实测）

| 项 | 值 | 出处 |
|---|---|---|
| 设备描述符（文件偏移 0x0B3B4） | `bcdUSB=0x0200 class=0xEF VID=0x0416 PID=0x1100 bcdDevice=0x0200 iMfg=1 iProd=2 iSer=0 cfgs=1` | `[FW]` L752 |
| class `0xEF` | Miscellaneous / IAD 复合设备，对应 HID + CDC（推断） | — |
| 厂商串 | `Anapex`（0x07CBB） | `[FW]` L383 |
| 产品串 | `AP8457 HID + Virtual COM`（0x07CE7） | `[FW]` L384 |
| 配置 / 接口串 | `Touch HID Config`（0x07C3B）、`Touch HID Interface`（0x07C7F） | `[FW]` L381-382 |
| UTF-16LE 串描述符 | **扫描结果为空**（`[FW]` L749-750）。推断字符串以 ASCII 存储，运行时再展开 | — |
| 设备 UUID 串 | `PrimeTouch------05e498d8-5ca7-11ea-bc55-0800200c9a66`（0x0AEA8） | `[FW]` L545 |

主机侧对应常量（实测）：

| 用途 | 值 | 出处 |
|---|---|---|
| 应用模式（AP） | VID `0x0416`(1046) / PID `0x1100`(4352) | `[TOP]` L283-286；`[FLD]` L74-77；`[COM]` L18-21 |
| Bootloader 模式（BL） | PID `0x2101`(8449) | `[FLD]` L78-79 |
| HID 厂商集合 | `usage_page == 255`，`usage == 1` | `[FLD]` L80-83、`find_path` L345-380 |
| CDC 接口实例键 | `VID_0416&PID_1100&MI_01` | `[COM]` L22-27 |

### 2.3 固件内的关键字符串（实测，文件偏移）

| 偏移（映射地址） | 字符串 | 含义 |
|---|---|---|
| 0x010A7（0x080050A7） | ` cali.. ` | 硬件校准开始的日志 |
| 0x010C3（0x080050C3） | ` cali done.` | 校准完成 |
| 0x0484F（0x0800884F） | ` {RSET}` | CDC 侧命令：复位 |
| 0x0485B（0x0800885B） | ` {HALT}` | CDC 侧命令：暂停上报 / 进入设置态 |
| 0x04864（0x08008864） | `{STAT}` | CDC 侧命令：开始上报 |
| 0x05DB3（0x08009DB3） | ` cdma_LUT.` | CDMA 解码查找表初始化日志 |
| 0x08053（0x0800C053） | ` start!` | 主流程启动日志 |
| 0x08067（0x0800C067） | ` Invalid Params configuration !` | Flash 参数页校验失败 |
| 0x0B683-0x0E790 | **整段 `params.h` 源码文本**（`#ifndef _PARAMS_H_` … `} TPMAP;` … `#endif`） | 构建时把头文件误打进了镜像，`TPMAP` 字段因此可以完整还原（§2.5） |
| 0x14400 / 0x14408 | `8457W` / `APXnnnA0AP8457--F415CBT7AP8457--P` | 尾部型号/配置区，也是 flash 模块 `image_version()` 的搜索目标（§3.3.6） |

**串口命令解读：**
- 三条命令 `{RSET}` / `{HALT}` / `{STAT}` 都采用花括号包裹的 ASCII 格式，说明 **CDC 虚拟串口上的游戏协议由固件自己解析**。
- `TPMAP` 注释中提到 `MaimaiCdc_Init()`（`[FW]` L712），说明该 CDC 模块按 maimai 类触摸串口协议实现（推断）。
- 固件中**未见**带区块参数的设置类命令字面量（例如 ratio、sens），这类命令在代码里应该是逐字节解析的。

### 2.4 参数页的完整性与回退机制（实测 + 推断）

- 字段注释（`[FW]` L591）：`uint16_t crc16; // RO, crc16`，参数页带 CRC16。
- `V8.25.2` 注释（`[FW]` L710-713）：新字段**追加在结构体末尾**，“so existing Flash pages stay byte-compatible. A blank or legacy page reads 0xFF, and `MaimaiCdc_Init()` treats out-of-range values as ‘use the compiled default’”。
- 推断：参数页校验失败时打印 `Invalid Params configuration !`，并回退到编译期常量 `const TPMAP ApxMap`（`[FW]` L732）。这正是说明书“不要在校验过程中断电”的风险来源（`[MAN]` L108）。

### 2.5 `TPMAP` 参数结构（实测，`[FW]` L587-736）

```c
typedef struct {
    uint8_t chid[4];  uint16_t crc16;  uint8_t cpno, mpts;
    uint8_t prod[16], psno[16];
    uint8_t txstart[2], txcount[2], rxstart[2], rxcount[2];
    uint8_t rxbg[6];        // RX bad gap recompensed
    uint8_t txbg[6];        // TX bad gap recompensed
    uint8_t unch[5];        // unused trx configuration
    uint8_t swapXY;
    uint8_t cdma;           // CDMA order 0(disable)/6/8/12/20/36
    uint8_t cdgn;           // CDMA gain 1/2/4/8
    uint8_t recipe[2][16];  // mutual recipe (differential mutual cap for RX/TX)  ← 控制中心 RCP
    uint8_t rcp2sf[32];     // self recipe (SMC self cap.)
    uint8_t smsw, sksw, sstm, smwt;
    uint8_t Acthr;          // 4~255, setup baseline frames number (average)
    uint8_t decmde;         // 0 full / 1 partial CDMA decode
    uint8_t cdma_ord;       // 6/8/12/20/28/36
    uint8_t cdma_div;       // 1/2/3/4/6
    uint8_t mtxsel;         // 0-2 matrix select
    uint8_t dgno, dgfo;
    uint8_t Pwdelay;        // power on delay S  → AFE_PowerOn_Delay()
    uint8_t msrth, msrthpre;
    uint8_t AtcntON;        // 10~20 auto calibration countdown when finger ON
    uint8_t Atcnt;          // 0~255 baseline update countdown when finger OFF
    uint8_t vali, extp, djwd, smth /*0~8*/, blut, blfm /*4~255*/, hkvr, pstm;
    uint8_t pmde, pmdx, pmdy, pmpd;                 // palm rejection
    uint8_t sdgx, sdgy, sgx0, sgy0, rote, fpfo, fpfx, fpdn, fpts, rpts, res4[2];
    uint8_t Ldmax, Lrange; uint16_t Lthr;
    uint8_t RXR, bank, PdgnoEx, commif, lstk, lssm, cels, cgap, cga2, bodr, Rnos, brat;
    uint8_t pmmd, rpti, rptm /*0 mouse,1 digitizer*/, res6, shrink, rptid, rptidiv, ssmd;
    uint16_t pdit, tpsH, tpsV, pmmt, AA_TX, AA_RX, dist, v_xy;
    SETBC semap;
    ACC_LUT_struct    ACC_lut[34];     // Accumulator groups for even row-9 columns
    ACC_LUT_TH_struct ACC_lut_th[34];  // Accumulator touch thresholds for the same groups
    /* V8.25.2 */
    uint8_t  ms_gate[34];    // 死区
    uint8_t  ms_gain[34];    // 增益（×10 定点，见 §3.1.4）
    uint8_t  ms_filter[34];  // 分区平滑
    uint8_t  ms_map_dir, ms_map_shift;
    uint16_t ms_report_hz;
    uint8_t  ms_agc, ms_base_track, ms_base_step, ms_adaptive;
    /* V2.42 */ uint16_t ms_idle_div, ms_touch_div; uint8_t ms_quiet_pct;
    /* V2.44 */ uint16_t ms_a_touch_delay[8];
} TPMAP;
```

> 无法计算字段字节偏移：`ACC_LUT_struct`、`ACC_LUT_TH_struct`、`SETBC` 定义在 `TPstruct.h` 中（`[FW]` L581 有 `#include`），该文件的文本**未见**于镜像。

**与控制中心的对应关系（推断）：** `ms_gate/ms_gain/ms_filter[34]` ↔ 死区/增益/分区平滑；`ms_base_step` + `ms_idle_div` + `ms_touch_div` ↔ “校准后基线 1/200/5000 帧”；`ms_a_touch_delay[8]` ↔ `a_touch_delay`（`[TOP]` L584-589）；`ACC_lut[34]` ↔ ACC 范围。

### 2.6 抗干扰扫描机制（与 H1 相关的线索）

1. **CDMA 多路编码驱动**：`cdma`（阶数 0/6/8/12/20/36）、`cdma_ord`（6/8/12/20/28/36）、`cdma_div`、`mtxsel`、`decmde`（全解码 / 部分解码），并有 `cdma_LUT.` 初始化日志。多个 TX 同时按正交码驱动后再解码，信噪比和抗共模干扰能力都优于逐线扫描。可以通过选择不同矩阵来改变串扰频谱。
2. **按区块的累加行窗口 `ACC_lut[34]`**（“Accumulator groups for even row-9 columns”）：每个区块只累加 9 行中的 `[start,end]` 一段。控制中心中的 ACC 范围是 0–8（`ACC_CAL_MIN/MAX=0/8`，`[TOP]` L823-828），正好对应这 9 行。**主程序顶层有两套 ACC 表（实测）：**

   | 区块 | `ACC_LUT_DEFAULT`（`[TOP]` L338，常量截断，只能看到前 15 项） | `FACTORY_PRESET.acc_lut`（`[TOP]` L602-738，完整 34 项） |
   |---|---|---|
   | A1-A8 | (4,8)(4,8)(4,8)(3,7)(3,7)(2,7)(3,7)(2,7) | (4,8)(4,8)(2,7)(3,8)(3,7)(2,7)(3,7)(3,7) |
   | B1-B8 | (2,5)(2,5)(2,5)(2,5)(2,5)(1,5)(1,4)… | **(5,8)(6,8)**(3,6)(2,6)(2,6)(3,6)**(7,8)(5,8)** |
   | C1-C2 | …（截断） | (4,7)(5,7) |
   | D1-D8 | …（截断） | (3,7)(2,6)(2,6)(2,6)(2,6)(2,6)(2,6)(2,7) |
   | E1-E8 | …（截断） | (4,7)(5,7)(3,5)(3,5)(3,5)(3,5)(3,7)(5,7) |

   **推断**：出厂预设把 B1/B2/B7/B8 的窗口移到靠后的行（5–8 / 6–8 / 7–8），C 区移到 4–7 / 5–7，E 区多数收窄到 3–5。也就是在 B/C/E 区刻意跳过部分扫描行。这与“避开内部 ITO 走线导致的 B/C/E 区干扰”的说法相符，是该特性在参数层面最直接的载体。不过函数级实现**未见**。
3. **坏间隙补偿与未用通道**：`rxbg[6]` / `txbg[6]`（RX/TX bad gap recompensed）、`unch[5]`（unused trx configuration）。可以补偿或屏蔽异常的 TX/RX 通道（推断其用途与走线耦合有关）。
4. **控制中心的默认值偏保守于 B/E**：校准平滑 B、E 为 16 帧，A/C/D 为 8 帧（`filter_shifts` A3/B4/C3/D3/E4，`[TOP]` L935-943）。推断 B/E 的空载噪声更高。

### 2.7 上电约 10 s 校准机制

| 线索 | 内容 | 出处 |
|---|---|---|
| 说明书 | 上电、烧录重启、重连后约 10 s 不要触摸，“固件正在做硬件校准与基线收敛，任何触摸都会被当成面板背景” | `[MAN]` L14-17、L123 |
| 日志 | ` cali.. ` → ` cali done.` | `[FW]` L63-64 |
| 上电延迟 | `Pwdelay // power on delay S`，调用 `AFE_PowerOn_Delay()` | `[FW]` L630-631 |
| 初始基线 | `Acthr // 4~255, setup baseline frames number (average)`；`blfm // 4~255, setup baseline frames number` | `[FW]` L620、L642 |
| 基线跟踪 | `Atcnt` 手指离开后的基线更新倒计时；`AtcntON` 手指按住时的自动校准倒计时（10~20） | `[FW]` L635-636 |

**推断的时序**：上电 → `AFE_PowerOn_Delay()`（以秒为单位的 `Pwdelay`）→ 打印 `cali..` → 用 `Acthr`/`blfm` 帧做平均，建立初始基线 → 打印 `cali done.` → 进入扫描。这段时间里的触摸会被平均进基线，基线被抬高后，该区的有效信号就会变小。这些参数的**出厂具体值存放在 `ApxMap` 常量中，本次只扫描了字符串，没有解出数值（未见）**，所以“10 s”只能以说明书为准。

---

## 三、控制中心 V9 协议与核心代码解析（Part 1）

### 3.1 模块架构与依赖

#### 3.1.1 模块划分（实测）

| 模块 | 职责 | 依据 |
|---|---|---|
| `prime_center`（主程序） | docstring：“TouchPanelTest + 34-channel threshold tuning, all control over USB HID. The device is a HID + CDC composite: …”。基于 PyQt5，负责 HID 收发、实时面板、参数调节、一键自动优化、全屏调试和烧录入口 | `[TOP]` L4 |
| `comport` | docstring：“Assign the device's serial port number…”。通过写注册表固定 CDC 口的 COM 号（**不包含**游戏协议本身） | `[COM]` L4 |
| `flash` | docstring：“Native firmware flashing over the same HID channel the tool already uses. The protocol here was recovered from the v…” | `[FLD]` L4 |
| `theme` | 可选导入：`import theme` 失败时把 `theme` 置为 `None`，改用内置颜色（`#eef1f7` / `#14a06a` / `#4f6ef7` / `#dc3a45` / `#8b95a8`） | `[TOP]` L281-282、L1247-1274、L4616-4630 |

#### 3.1.2 第三方依赖与运行环境（实测，`[TOP]` L8-282）

- 标准库：`os, sys, time, queue, json, re, copy`；PyQt5（`QtCore`、`QtGui`、`QtSvg`、`QtWidgets`），其中 `QLockFile` 推断用于单实例锁。
- `hid`（hidapi）、`serial` 和 `serial.tools.list_ports`（pyserial）。
- Windows 下会对 `sys._MEIPASS`、exe 所在目录、`__file__` 所在目录依次调用 `os.add_dll_directory`，以便加载 hidapi DLL（PyInstaller 打包特征）。`flash.py` 中有同样的逻辑（`[FLD]` L22-69）。
- 路径：
  - 崩溃日志 `threshold_tool_crash.log`
  - 资源目录 `touch/`、图标 `prime.ico`
  - 预设 `preset_base.json`：一份在日志目录，另一份在 `%LOCALAPPDATA%\PRIMETouchControl\`（`[TOP]` L38-277）
- 命令行：`--selftest-flash <bin>`、`--selftest-export <path>`，否则调用 `main()`（`[TOP]` L1415-1486）。

#### 3.1.3 主模块的类与函数（实测，括号内为源码行号）

| 符号 | 基类 / 类型 | 源码行 |
|---|---|---|
| `threshold_from_margin` | 函数 | 403 |
| `_group_indices` | 函数 | 582 |
| `_parse_polygon` / `_parse_rect` / `_inward_polygon` / `_polygon_area` / `_edge_inset_for_percent` | SVG 区块几何 | 739 / 779 / 815 / 879 / 897 |
| `WheelRedirector` | QObject | 959 |
| `find_vendor_path` | 函数 | 1009 |
| `HidWorker` | QThread | 1020 |
| `ZoneOptimiser` | 类 | 1577 |
| `crosstalk_percentile` / `crosstalk_sustained_level` / `constrain_threshold_to_crosstalk` | 函数 | 1733 / 1742 / 1757 |
| `TouchPanel` | QWidget | 1785 |
| `CalibrationScreen` | QWidget | 2323 |
| `DebugScreen` | QWidget | 2590 |
| `ThresholdRow` | QWidget | 2924 |
| `NavRail` | QWidget | 3027 |
| `AccLutDialog` | QDialog | 3117 |
| `FlashWorker` | QThread | 3308 |
| `TouchThresholdTool` | QWidget（主窗口，约 9300 行） | 3367 |
| `main` / `_install_crash_handler` / `_selftest_flash` / `_selftest_export` | 函数 | 12672 / 12753 / 12776 / 12826 |

`[TOP]` L1301-1414 中，`HidWorker`、`ZoneOptimiser`、`DebugScreen`、`AccLutDialog` 的内部实现留给 Part 2。

#### 3.1.4 顶层常量（实测，`[TOP]`）

**HID 通道与返回码**

| 常量 | 值 | 行 |
|---|---|---|
| `VENDOR_ID` / `PRODUCT_ID` | 0x0416 / 0x1100 | L283-286 |
| `RPTID_APX` / `REPORT_SIZE` | 1 / 64 | L287-290 |
| `CMDRSP_SUCC/FAIL/UNNO` | 0x80 / 0x81 / 0x82 | L367-372 |
| `RPT_STOP` | 0 | L373-374 |
| `REPLY_TIMEOUT_S` / `SAVE_REPLY_TIMEOUT_S` / `PRESET_IO_IDLE_TIMEOUT_S` | 0.6 / 5.0 / 4.0 s | L499-504 |
| `SAVE_RETRY_DELAY_MS` / `SAVE_VERIFY_TIMEOUT_MS` / `SAVE_VERIFY_MAX_ATTEMPTS` | 3500 / 9000 / 3 | L505-510 |
| `STREAM_MARKER` / `STREAM_LEVEL_OFFSET` / `STREAM_BITMAP_OFFSET` / `STREAM_THRESH_OFFSET` / `STREAM_THRESH_COUNT` | 0xC1 / 5 / 39 / 44 / 20 | L971-980 |
| `LEVELS_POLL_INTERVAL_S` / `UI_INTERVAL_S` / `STREAM_ALIVE_S` | 0.03 / 1/60 / 0.5 | L986-991 |
| `CHANNEL_COUNT` / `DEFAULT_BAUD` | 34 / **9600** | L998-1001 |

**命令字及回包长度**（`REPLY_LENGTHS`，L291-486）。下表只列常量本身，命令的语义与载荷格式在 Part 2 的 §3.4 中补充：

| 命令 | 值 | 回包长度 | | 命令 | 值 | 回包长度 |
|---|---|---|---|---|---|---|
| `CMD_SET_RPTFMT` | 0x18 | 1 | | `CMD_TP_BASELINE` | 0x4B | 5 |
| `CMD_GET_SYSST` | 0x20 | 9 | | `CMD_TP_BASE_RESET` | 0x4C | 5 |
| `CMD_GET_FWVER` | 0x21 | 3 | | `CMD_TP_AGC` | 0x4D | 2 |
| `CMD_GET_PDINFO` | 0x22 | 17 | | `CMD_TP_MAP` | 0x4E | 3 |
| （无名）| 0x31 | 2 | | `CMD_TP_RECIPE` | 0x4F | 20 |
| `CMD_GET_SOLUTION` | 0x33 | 7 | | `CMD_TP_RATE` | 0x50 | 5 |
| （无名）| 0x34 | 9 | | `CMD_TP_FILTER` | 0x51 | 2 |
| （无名）| 0x36 | 4 | | `CMD_TP_AUTOGATE` | 0x52 | 35 |
| `CMD_TP_GET_THRESH` | 0x41 | 35 | | `CMD_TP_ZFILTER` | 0x53 | 3 |
| `CMD_TP_GET_LEVELS` | 0x42 | 35 | | `CMD_TP_ZFILTER_ALL` | 0x54 | 35 |
| `CMD_TP_SET_THRESH` | 0x43 | 3 | | `CMD_TP_ADAPTIVE` | 0x55 | 2 |
| `CMD_TP_SAVE` | 0x44 | 1 | | `CMD_TP_ACC_LUT` | 0x56 | 6 |
| `CMD_TP_RELOAD` | 0x45 | 1 | | `CMD_TP_ACC_LUT_ALL` | 0x57 | 36 |
| `CMD_TP_STREAM` | 0x46 | 2 | | `CMD_TP_BASE_TUNE` | 0x59 | 8 |
| `CMD_TP_GET_RAW` | 0x47 | 35 | | `CMD_TP_A_DELAY` | 0x5A | 6 |
| `CMD_TP_SET_GATE` | 0x48 | 4 | | `CMD_TP_A_DELAY_ALL` | 0x5B | 17 |
| `CMD_TP_GET_GATE` | 0x49 | 35 | | `CMD_TP_CAL_MASK` | 0x5C | 5 |
| `CMD_TP_GET_GAIN` | 0x4A | 35 | | `CMD_ISP_ENTER` | 0x81 | 1 |

- `ACC_LUT_HALF=17`（L333-334）。
- 模块加载时由 `REPLY_LENGTHS` 反向生成 `LENGTH_TO_COMMAND`，即“回包长度 → 候选命令列表”（L949-970）。推断：设备回包不带命令回显，主机靠长度辨认是哪条命令的应答。
- `NON_LEVEL_GETTERS = (FWVER, PDINFO, SYSST, SOLUTION)`（L992-997）。

**参数量程与默认值**

| 常量 | 值 | 行 |
|---|---|---|
| `THRESHOLD_MAX` | 255 | L746-747 |
| `GATE_DEFAULT` / `GATE_MAX` / `GATE_MAX_OLD` | 5 / 60 / 32（固件版本 < (4,22) 时使用 32） | L801-808 |
| `GAIN_SCALE` / `GAIN_DEFAULT` / `GAIN_MIN` / `GAIN_MAX` | 10 / 20 / 10 / 255 → 倍率 1.0x–25.5x，默认 2.0x | L833-839 |
| `GROUP_GATE_OFFSET` / `GROUP_GAIN_OFFSET` / `GROUP_FILTER_OFFSET` | −31..+59 / −24..+24 / −8..+8 | L811-822 |
| `ACC_CAL_MIN/MAX/DEFAULT` | 0 / 8 / (0,8) | L823-828 |
| `REPORT_RATE_MIN/MAX/FREE` | 60 / 1000 / 0（0 = 不限速） | L487-492 |
| `FILTER_LEVELS` | 0 关闭；2 约 4 帧；3 约 8 帧（推荐）；4 约 16 帧；5 约 32 帧（最稳）；6 约 64 帧；7 …（截断）→ 平滑帧数 = 2^shift | L493-494 |
| `FILTER_SHIFT_DEFAULT` / `CAL_FILTER_DEFAULT` | 3 / 3 | L495-498 |
| `RECIPE_LEVELS` | `(19,'低 1x')`、`(35,'中 1.5x')`、`(21,'高 2x')`；`RECIPE_LEVEL_DEFAULT=0` | L511-523 |
| `THRESHOLD_PRESETS` | `-5（难 +50%，0.5）`、`-4（较难 +40%）`、`-3（偏难 +30%）`、`-2（微难 +20%）`、`-1（稍难 +10%…`（截断） | L524-525 |
| `A_BLOCK_COUNT` / `A_THR_OFFSET_MIN/MAX/DEFAULT` | 8 / 1 / 40 / 17 | L791-798 |
| `MAP_DIR_DEFAULT` / `MAP_SHIFT_DEFAULT` | 1 / 0 | L945-948 |
| `CAL_FIXED_GAIN_DEFAULT` | False（但 `DEFAULT_AUTO_TUNE_PRESET` 中 A–E 全部启用，以预设为准） | L840-841 |

**一键优化 / 校准计时常量**（L751-790；算法细节在 Part 2 的 §3.5）：

`CAL_SECONDS=5.0`、`CAL_MARGIN_PERCENT_DEFAULT=15`、`CAL_TICK_MS=50`、`CAL_SETTLE_MS=900`、`CAL_CLOSE_MS=4000`、`CAL_PRESS_LEVEL=10`；`OPT_IDLE_SECONDS=8.0`、`OPT_SETTLE_MS=900`、`OPT_PRESS_LEVEL=10`、`OPT_RAW_PRESS_LEVEL=10`、`OPT_RAW_PRESS_FRAMES=2`；`CROSSTALK_PERCENTILE=0.95`、`CROSSTALK_SAFETY_PERCENT=15`、`CROSSTALK_MIN_HEADROOM=2`、`CROSSTALK_SUSTAIN_FRAMES=5`、`PRESS_SENSITIVITY_PERCENT=50`；`AUTO_ZONE_FILTER_STEPS=((2,2),(4,3),(7,4),(10,5))`、`AUTO_ZONE_FILTER_MAX=6`；`UNIFORM_TARGET_OUT=100`、`UNIFORM_IDLE_MARGIN=1`。

#### 3.1.5 内置预设（实测）

**`DEFAULT_AUTO_TUNE_PRESET`**（`[TOP]` L842-944）与说明书 2.1 节（`[MAN]` L47-57）**逐项一致**：

| 字段 | 值 | 说明书对应项 |
|---|---|---|
| `calibration_seconds` | 5 | 按压时长 5 秒 |
| `margin_pct_by_group` | A55 / B35 / C15 / D50 / E40 | 分区阈值余量 |
| `edge_recheck` / `edge_margin_pct` | True / 10 | A/B 边缘二次校准 |
| `baseline_target` | step 1 / idle 200 / touch 5000 | 校准后基线 1/200/5000 帧 |
| `rcp_level` | 0 → `RECIPE_LEVELS[0]` = 19「低 1x」 | 校准 RCP 感应量 |
| `uniform` / `uniform_threshold` / `uniform_readback` | False / 60 / True | 统一手感：关闭 |
| `auto_apply` / `save_to_flash` | True / True | 自动下发 / 完成后写入 Flash |
| `fixed_gains` | A–E 全部 `{enabled: True, gain: 10}` | 固定增益 A–E 启用 1.0x |
| `acc_ranges` | A–E 全部 [0,8] | 校准 ACC 范围 0–8 |
| `filter_shifts` | A3 / B4 / C3 / D3 / E4 → 8/16/8/8/16 帧 | 校准平滑 |

**`FACTORY_PRESET`**（`[TOP]` L526-745，即“恢复出厂”的 34 区参数，部分常量被截断）：

- `thresholds = (54,42,54,54,46,47,54,54,68,40,40,70,58,42,50,50,49,49,42,61,61,56,64,48,53,60,32,32,32,32,…)`
- `gates = (12,15,16,20,12,19,15,15,16,10,25,18,20,32,10,33,15,15,20,17,12,21,12,12,15,21,22,10,20,14,…)`
- `gains = (17,15,12,13,11,10,15,20,23,50,35,21,21,15,60,40,20,30,21,18,25,17,30,17,16,20,19,20,35,18,…)`（×10 定点，B2=5.0x、B7=6.0x 偏高）
- `agc=False`、`adaptive=True`、`baseline_enabled=False`、`baseline_step=1`、`base_idle_div=4`、`base_touch_div=64`
- `auto_baseline_step/idle/touch = 1/200/2000`、`auto_rcp_level=1`、`auto_margin_pct` A–E 全部 15、`base_quiet_pct=0`
- `a_touch_delay=[0]*8`、`recipe_level=0`
- 后 10 个键的键名元组被截断，只能看到 `recipe_a8, map_dir, map_shift, report_rate_hz, filter_shift, zone_filters, acc_lut, uniform, uniform_t…`。值序列依次为 `19, 33, 33, 0, 4, [3]*34, <34 组 acc_lut>, True, 60, 17`。键值按位置的对应关系存疑：比如 `map_dir=33` 与 `MAP_DIR_DEFAULT=1` 矛盾，**不做逐项映射**。可以确定的是：`zone_filters=[3]*34`（每区 8 帧），`acc_lut` 见 §2.6 的表格。

#### 3.1.6 34 区块索引与面板坐标（实测，`[TOP]` L1002-1203）

`AREA_ORDER = ['A1'..'A8'] + ['B1'..'B8'] + ['C1','C2'] + ['D1'..'D8'] + ['E1'..'E8']`

| 索引 | 区块 | 面板中心（600×600 逻辑坐标，`PANEL_SIZE=600`） |
|---|---|---|
| 0–7 | A1–A8 | A1 (403.2,73.5)、A2 (526.2,195.9)、A3 (525.9,403.8)、A4 (403.5,526.5)、A5 (195.9,525.9)、A6 (73.8,403.5)、A7 (73.8,196.2)、A8 (196.8,73.2) |
| 8–15 | B1–B8 | B1 (344.4,183.9)、B2 (415.5,255.0)、B3 (415.5,344.4)、B4 (344.4,416.1)、B5 (255.0,416.1)、B6 (183.6,344.4)、B7 (183.6,255.0)、B8 (255.0,183.9) |
| 16–17 | C1, C2 | C1 (329.7,300.0)、C2 (269.4,300.0) |
| 18–25 | D1–D8 | D1 (300.0,51.9)、D2 (480.0,119.7)、D3 (548.4,300.3)、D4 (474.9,475.3)、D5 (300.0,548.1)、D6 (120.6,479.4)、D7 (51.3,299.7)、D8 (125.1,125.0) |
| 26–33 | E1–E8 | E1 (299.7,128.1)、E2 (420.9,178.5)、E3 (471.6,299.1)、E4 (420.9,420.6)、E5 (299.7,472.2)、E6 (178.5,420.6)、E7 (128.4,299.1)、E8 (178.5,178.5) |

- A1 位于右上方，按**顺时针**排列。
- 34 区的顺序就是所有按区数组（阈值、死区、增益、ACC、流帧电平、位图 bit）的通道索引。
- 其它 UI 常量：`RESOURCE_SCALE=0.312`；`ZONE_BLUE #182987`、`ZONE_RED #871818`、`ZONE_GREEN #22a559`、`ZONE_EDGE_RED #d4243f`、`SELECT_AMBER #f59e0b`、`HOVER_BLUE #93c5fd`（L1275-1300）。

### 3.2 串口游戏协议（`comport` + 主模块串口常量）

#### 3.2.1 `comport` 的真实职责：固定 COM 号（实测，`[COM]` 全文）

`comport.py` **不实现游戏协议**，只负责把本设备的 CDC 口在 Windows 下固定为指定 COM 号：

| 常量 | 值 |
|---|---|
| `INTERFACE_KEY` | `'VID_0416&PID_1100&MI_01'`（CDC 是复合设备的接口 1） |
| `DEVICE_KEY` | `'VID_0416&PID_1100'` |
| `ENUM_PATH` | `SYSTEM\CurrentControlSet\Enum\USB` |
| `ARBITER_PATH` | `SYSTEM\CurrentControlSet\Control\COM Name Arbiter` |
| `PORT_CHOICES` | `(('1P', 3), ('2P', 4))` → 1P = COM3，2P = COM4 |

**`assign(target_port, log)` 流程（实测）：**

1. 无法导入 `winreg` → 返回“当前系统不支持读取设备端口信息。”
2. `device_ports()`：遍历 `Enum\USB\<device>\<instance>\Device Parameters\PortName`，筛选键名等于 `INTERFACE_KEY` 或 `DEVICE_KEY` 的项。找不到 → 返回“没有找到本设备的串口…”。
3. 设备当前端口（`mine[0][2]`）已经等于目标端口，且只有一个实例 → 返回 `ok`，“本设备已经是 COMx，无需改动。”
4. 非管理员（`shell32.IsUserAnAdmin()`）→ 返回“修改端口需要管理员权限…”。
5. 遍历全部 USB 串口：如果有**其它设备**占用目标端口，就删除它的 `PortName`，记入 `freed`。删除失败则返回“占用 COMx 的设备无法释放：…”。
6. `_arbiter_clear(target)`：在 `ComDB` 位图中清除目标端口位，`index=(port-1)//8`，`bit=(port-1)%8`。
7. 给本设备**所有实例**写 `PortName = 'COM<n>'`（REG_SZ），出错的写入记入 `errors`。如果有错误 → 返回“写入端口失败：…”。
8. `_arbiter_claim(target)`：在 `ComDB` 中置位。
9. 重新读取并验证：所有实例都是目标端口 → 返回 `ok`（如果释放过其它设备，消息末尾追加“并释放了它原先占用的端口”）；否则返回“端口已写入，但读回结果不符：…”。

**实现观察（实测 + 推断）：**
- 只清除和占用**目标**端口的 ComDB 位。本设备**原先**端口（`moved_from`）的 ComDB 位**不会被释放**，被释放设备的旧位也一样。推断：多次改号后，ComDB 中会残留“已占用”位，影响不大，但会让系统给新设备分配的 COM 号越来越大。
- 改写 `PortName` 后，需要重新插拔设备或重新枚举才能生效。代码里**没有**触发重新枚举的操作（推断）。

#### 3.2.2 波特率、握手与触摸帧

| 项 | 结论 | 依据 |
|---|---|---|
| 波特率 | `DEFAULT_BAUD = 9600`（实测）。CDC 虚拟串口实际不受波特率约束，这个值主要是为了与游戏侧配置保持一致（推断） | `[TOP]` L1000-1001 |
| 固件侧命令 | `{RSET}`、`{HALT}`、`{STAT}`（实测，固件字符串） | `[FW]` L187-189 |
| 握手序列 | **Part 1 文件中未见**（握手逻辑在 `prime_center_dis.txt` 的主窗口方法中）。上一版草稿根据 `[PCD]` 得出的序列为 `{RSET}` → `{HALT}` → 34 × ratio(`'r'`, 50) → 34 × sens(`'k'`, A 区 40 / 其余 20) → `{STAT}`，传感器编码为 `'A'+i`（0x41–0x62）。**本轮未复核**，原文保留在附录 A.1 | — |
| 9 字节触摸帧 | **未见。** Part 1 的 5 个文件里没有任何串口触摸帧的解析或生成代码。主程序的“34 区通过测试”依赖 HID 实时流（STREAM 常量），不读取串口触摸帧（推断，源自上一版草稿） | — |
| 通道映射 | 34 区的通道索引就是 `AREA_ORDER`（§3.1.6），这一点已实测。串口帧中各 bit 与 A1…E8 的对应关系未见 | — |

> **仅供参考（外部公开资料，不是本次证据）**：社区常见的 maimai 类触摸串口帧是 `(` + 7 个数据字节 + `)`，共 9 字节，每个数据字节的低 5 位承载 5 个区块（7×5=35 ≥ 34）。PRIME 固件是否完全按此格式上报，需要在 Part 2 用 `prime_center_dis.txt`，或对固件做函数级反汇编来验证。**在此之前，不能把它当作本固件的实测格式。**

### 3.3 固件刷写协议（`flash`，实测 `[FLD]`）

#### 3.3.1 常量

| 常量 | 值 | 含义 |
|---|---|---|
| `VID` / `PID_AP` / `PID_BL` | 0x0416 / 0x1100 / 0x2101 | 应用模式 / Bootloader 模式 |
| `USAGE_PAGE` / `USAGE` | 255 / 1 | 只打开厂商 HID 集合（`find_path`） |
| `REPORT_SIZE` / `RPTID` | 64 / 1 | |
| `RET_SUCC` / `RET_UNNO` | 0x80 / 0x82 | |
| `BLOCK_DATA` | 56 | 每块数据字节数 |
| `CKSUM_FLAG` | 0x77 | Bootloader 协议版本标志，同时也是擦除和校验帧中的魔数 |
| `BL_WAIT_S` / `AP_WAIT_S` | 20 s / 30 s | 等待 BL 上线 / 等待 AP 重新枚举 |

#### 3.3.2 帧格式（`_frame`，L213-234）

64 字节报告：`byte0 = RPTID(0x01)`，从 `byte1` 起放命令字面量，其余补 `0x00`。

| 函数 | 字面量（byte1 起） | 用途 | 头字节解读（推断） |
|---|---|---|---|
| `_f_probe()` | `82 97 00` | 模式探测 | `0x80\|2`，cmd 0x97 |
| `_f_isp(t)` | `83 81 83 t` | AP 下：请求进入 ISP；BL 下：设置目标区 | `0x80\|3`，cmd 0x81 = 主程序的 `CMD_ISP_ENTER` |
| `_f_isp_finish()` | `83 81 80` | 结束 ISP 并复位到 AP | `0x80\|3`，cmd 0x81，参数 0x80 |
| `_f_ver()` | `81 21` | 读版本（AP 读固件版本，BL 读 BL 版本） | `0x80\|1`，cmd 0x21 = `CMD_GET_FWVER` |
| `_f_erase(mem)` | `82 8A mem 77` | 按容量档擦除 | `0x80\|2`，cmd 0x8A，参数 mem，尾部 0x77 魔数 |
| `_f_block(i, chunk)` | `B9 7C 00` + `u32le(i)` + 56 B | 写一个数据块 | 3 + 4 + 56 = 63 B，加 RPTID 共 64 B，正好占满一个报告。`0xB9` 不符合 `0x80\|len` 规则，推断为 BL 专用帧头 |
| `_f_cksum(size, sum)` | `B9 70 00` + `u32le(size)` + `u32le(sum)` + `77` | 整镜像校验 | 同上 |

**推断**：`0x81/0x21` 两条命令与主程序的 HID 协议采用同一种 `0x80|len, cmd, params…` 帧头，AP 和 BL 都能理解。BL 自己的数据通道使用 `0xB9` 前缀。

#### 3.3.3 `_Link` 收发

- `open(timeout)`：每 **0.4 s** 用 `find_path(pid)` 轮询，找到设备后执行 `hid.Device(path=…)`，超时返回失败。
- `write(frame)`：只发送，不等待应答。
- `command(frame, timeout_s, note)`：先发送，再按 `read(64, 100 ms)` 循环读取，**接受第一个满足 `len ≥ 3`、`byte0 == RPTID`、`byte2 != 0xC1` 的报告**。`0xC1` 是实时流标记，与主程序的 `STREAM_MARKER` 相同，所以流帧会被跳过。超时后记录日志“超时无应答：<note>”并返回 `None`。

#### 3.3.4 刷写流程（`flash(bin_path, log, progress, cancel)`，实测 L989-1548）

| 步 | 进度 | 动作 | 成功判据 / 超时 | 失败提示 |
|---|---|---|---|---|
| 0 | — | 读取整个 `.bin` | 非空 | “固件文件为空” |
| 1 | — | `ap.open(1.5)`：如果在 AP 模式，`write(_f_isp(0))`（**不等应答**）→ 关闭 → 等待 0.5 s | — | — |
| 2 | 0.05 | “等待 bootloader 上线…”：`bl.open(20 s)`。如果一开始就不在 AP，则 `bl.open(1.0)` 判断设备是否已经处于 BL | BL 出现 | “bootloader 没有出现（20 秒）”或“找不到设备…” |
| 3 | — | `command(_f_probe, 2.5 s)` | **`reply[2] == 0x82 (RET_UNNO)`** | “握手失败，设备不在 bootloader 模式” |
| 4 | — | `command(_f_isp(0), 1.5 s)`“设目标区” | **应答被忽略** | — |
| 5 | — | 检查 `cancel()` | — | “已取消” |
| 6 | — | `command(_f_ver, 3.0 s)` | `reply[1] == 0x87` 且 `reply[2] == 0x80`；`blver = reply[5]`，**必须等于 0x77** | “读不到 bootloader 版本”或“bootloader 0x%02X 不是 0x77 格式，请改用厂商烧录工具” |
| 7 | 0.15 | `mem = _memory_class(len)`；`command(_f_erase(mem), 15 s)` | `reply[1] == 0x81` 且 `reply[2] == 0x80` | “擦除失败” |
| 8 | 0.20 → 0.90 | `total = ceil(len/56)`，逐块执行：不足 56 B 的末块补 `0x00`；**全 `0xFF` 的块直接跳过**；其余块用 `write(_f_block)` 发送，**无逐块应答**；每 32 块更新一次进度并检查 `cancel` | — | “已取消” |
| 9 | 0.92 | “校验…”：`command(_f_cksum(len, _image_sum), 5 s)` | `reply[2] == 0x77` | “校验和不匹配” |
| 10 | 0.96 | “复位设备…”：`command(_f_isp_finish, 1.5 s)`，应答被忽略 → 关闭 BL/AP 句柄 | — | — |
| 11 | — | “等待设备重新枚举…”：`ap.open(30 s)` | AP 重新出现 | “烧录命令已送出，但设备 30 秒内没有回来…” |
| 12 | 1.0 | `command(_f_ver, 3 s)`：版本 = `'%d.%d' % (reply[3], reply[4])` | `len ≥ 5`，否则返回常量（未展开） | — |

**`_memory_class(n)`**（L715-732，比较方向为 `>`）：`n > 131072 → 5`；`n > 65536 → 4`；`n > 32768 → 3`；`n > 16384 → 2`；`n > 8192 → 1`；否则返回常量表第 2 项（未展开）。
→ 本固件 83,428 B **落在 65,536 与 131,072 之间，档位为 4**。

**`_image_sum(data)`**（L734-776）：先用 `0x00` 把长度补齐到 4 的倍数，再按 `<I`（u32 小端）逐字累加，结果 `& 0xFFFFFFFF`。

**协议特征与风险（推断）：**
- 数据块采用**无应答流式写入**，完整性**只靠最后一次整镜像求和**来保证。32 位加法和对“两处错误互相抵消”或“块顺序错乱”不敏感。好在每块都带有 `u32le(idx)` 块号，BL 端可以按块号定位地址。
- 跳过全 `0xFF` 块的前提是步骤 7 的擦除已覆盖整个镜像范围。档位按镜像大小选择，满足这个前提。
- 第 4 步“设目标区”和第 10 步“收尾”都不检查应答。即使收尾失败，也只会表现为第 11 步等待 30 s 后超时报错。

#### 3.3.5 连接自检 `test_connection(log)`（L778-987）

- 能打开 AP（1.5 s）→ 返回 `mode='ap'`，`fwver = '%d.%d' % (reply[3], reply[4])`。
- 否则能打开 BL（1.5 s）→ 返回 `mode='bootloader'`，先 `_f_probe` 并在日志中打印前 3 字节的握手应答，再 `_f_ver` 取 `blver = reply[5]`。
- 两种模式都不在 → 日志“未找到设备（VID 0x0416，PID 0x1100/0x2101）”。

#### 3.3.6 离线读取 `.bin` 型号串 `image_version(path)`（L613-713）

- 从 `len-256` 开始**向低地址**逐字节扫描，直到 `len-4096`（不含）。匹配到 `data[a:a+4] ∈ {b'8457', b'8453', b'8459', b'8478'}` 时，取 `data[a+8:a+24]`（ASCII，replace 模式）。
- 扫描**找到后不会停止**，所以最终保留的是**最低地址**的那一次匹配。
- 对本固件：0x14422、0x14412、0x14400 都匹配，最终是 0x14400 → 截取 `0x14408..0x14417` = **`APXnnnA0AP8457--`**（推断，前提是 `nnn` 是字面字符）。这是型号/配置串，**不是** `x.y` 形式的版本号。支持的 AFE 型号有 8457 / 8453 / 8459 / 8478。

<!-- PART2_PLACEHOLDER -->

---

## 四、说明书关键操作规范与参数约束汇总

### 4.1 10 秒禁触红线（`[MAN]` L14-17、L84、L123）

- **上电、烧录完成后重启、重新连接 HID/USB** 这三种情况之后，约 10 s 内**任何人都不要碰触控区**。这段时间固件在做硬件校准和基线收敛，期间的触摸会被当成面板背景（机制见 §2.7）。
- 一键自动优化点「开始」后，还有 **5 s 倒计时**，工具和手掌都不能压在触控区上（`[MAN]` L83-84）。
- 违反的后果：该区基线被抬高，表现为“怎么按都不触发”或灵敏度明显下降。这时重新上电，并保持 10 s 不碰即可恢复（推断）。

### 4.2 一键自动优化

**必须先做的场景**（`[MAN]` L18-23）：首次装机、换面板、换机框、刷新固件之后。**不要先手动调阈值。**

**前置条件**（`[MAN]` L24-30、L36-40、L80-81）：
1. 已点击「连接 HID」，通道显示「已连接」，固件版本可以读取。
2. 「读取阈值」能读回 34 个区块，不是全 0，也没有超时。**读数不完整时，先排查线材和 HID，不要急着调参。**
3. 已过 10 s 禁触期，双手离开面板。
4. 前提设置使用内置默认预设（§3.1.5），可以直接开始。
5. **戴上平时用的那副手套**，否则校准出来的阈值会偏松或偏紧。

**执行流程**（`[MAN]` L83-97）：

| 步 | 动作 | 要点 |
|---|---|---|
| 1 | 双手离开 | 5 s 倒计时 |
| 2 | 写 ACC / 平滑 | 按 A–E 设置逐区下发，**只用于本次校准，不改写 34 区 ACC 表**（`[MAN]` L70） |
| 3 | 检测噪声 | 空载，测量整块面板的空闲噪声底线（主程序常量 `OPT_IDLE_SECONDS=8.0`） |
| 4 | 34 区单指按压 | **A1 → E8 逐块**，每块约 5 s（`CAL_SECONDS=5.0`）。详细要求见下方 |
| 5 | A/B 边缘二次校准 | 34 区走完后，再单独测 A/B 边缘，二次余量 10% |
| 6 | 计算并下发 | 阈值 = 该区按压平均值 × (1 − 余量%)；死区按空载噪声自动计算；增益使用自动求解值，或采用固定增益 |
| 7 | 保存并校验 | 写 Flash → 回读阈值/死区/增益/ACC/平滑/基线/AGC 状态 → 不一致时自动重写一次，仍失败则提示原因并停止擦写 |
| 8 | 完成 | 看到结果摘要，以及「参数已保存」或明确的“保存中止”原因 |

**按压要求**（`[MAN]` L90-95，红线）：
- 用**一根手指的指腹**，轻按在**区块中心**。
- 不要用指甲、指关节或手掌；不要压在区块边缘或两块交界处。
- 一次只用一根手指；中途**不要松开换指**；**不要同时按多个区块**。
- 违反时，阈值、死区和增益会落在错误的基准上，实机手感会明显偏差。

### 4.3 参数含义与边界

| 参数 | 含义 | 范围 / 默认 | 出处 |
|---|---|---|---|
| 按压时长 | 每块按住后持续采样的时间 | 默认 5 s | `[MAN]` L48；`CAL_SECONDS` |
| 分区阈值余量 | 阈值 = 按压平均值 × (1 − 余量%)，五个分区独立 | 默认 A55 / B35 / C15 / D50 / E40 % | `[MAN]` L49 |
| 阈值 | 整形后电平达到阈值即触发 | 1–255（`THRESHOLD_MAX`） | `[TOP]` L746 |
| A/B 边缘二次校准 | 让边缘位置也能稳定触发 | 默认开启，二次余量 10% | `[MAN]` L50 |
| 校准后基线 | 间隔帧 / 无触摸时每行帧数 / 有触摸时每行帧数 | 默认 1 / 200 / 5000 帧 | `[MAN]` L51 |
| 校准 RCP 感应量 | 校准时使用的全局前端增益档位 | 低 1x（19）/ 中 1.5x（35）/ 高 2x（21），默认低 1x | `[MAN]` L52；`RECIPE_LEVELS` |
| 统一手感 | 关闭时 A–E 按各自按压结果独立计算阈值 | 默认关闭；`uniform_threshold=60` | `[MAN]` L53 |
| 固定增益（本分支新增） | 勾选的分区，其所有区块写入的增益都等于填写值；未勾选的分区继续自动求解 | A–E 全部启用，默认 1.0x；增益字节 = 倍率 × 10，合法范围 1.0x–25.5x | `[MAN]` L54、L59-64；`GAIN_*` |
| 死区 | 空闲噪声门限。**不受固定增益影响**，始终按实测空闲噪声自动计算 | 0–60（固件 < 4.22 时 0–32），默认 5 | `[MAN]` L64；`GATE_*` |
| 「恢复当前值」 | 把五个分区的固定增益设为当前 34 区参数在该分区的**中位数**，**不会**自动勾选 | — | `[MAN]` L65 |
| 校准 ACC 范围 | 校准时按区下发的采样行范围 | A–E 全部 0–8 | `[MAN]` L56、L72-77 |
| 校准平滑 | 分区下发的感应量平滑 | A8 / B16 / C8 / D8 / E16 帧（shift 3/4/3/3/4） | `[MAN]` L56 |
| 自动下发 / 完成后写入 Flash | 不勾选时，结果只保存在内存中，掉电丢失 | 默认开启 | `[MAN]` L57 |
| 校准预设 | **只包含前提设置**，不包含 34 区阈值/死区/增益；导入只回填界面，**不写设备** | 默认启动预设为 2026-12-04 版 | `[MAN]` L98-102 |
| 批量分组偏移（界面） | 对整组做相对调整 | gate −31..+59，gain −24..+24，filter −8..+8 | `[TOP]` L811-822 |
| 上报率 | Hz | 60–1000，0 = 不限 | `[TOP]` L487-492 |

**何时使用固定增益**（`[MAN]` L67-68）：想让某个分区的手感整体偏灵敏或偏钝，又不希望每次重算增益时。建议先做一次正常的自动优化，看各区的实际倍率，再决定是否固定。**固定增益只改增益，不改死区，不能代替正规校准**（`[MAN]` L126）。

### 4.4 保存与校验规范（`[MAN]` L103-108）

1. 确认已勾选「完成后写入 Flash」。
2. 控制中心会回读阈值、死区、增益、ACC、平滑、基线和 AGC 状态。
3. 回读不一致时自动重写一次；仍失败则提示原因，并**停止继续擦写**。
4. 只有看到「参数已保存」才算完成，否则手动点击「保存到设备」重试。
5. **Flash 写入和回读期间不要拔线或断电**，否则可能留下不完整的参数页。固件侧会报 `Invalid Params configuration !` 并回退到编译默认值（§2.4）。

### 4.5 故障排查（`[MAN]` L109-121）

| 现象 | 排查顺序 |
|---|---|
| 某个区块怎么按都不触发 | ① 看实时面板上该区有没有电平变化。**没有电平** → 硬件或排线问题。② **有电平但不触发** → 检查该区阈值是否过高，或固定增益是否设得太低。③（推断）确认上电 10 s 内没有被触碰，必要时重新上电 |
| 按一个区块，旁边的区块跟着亮 | ① 确认手指没有压到相邻区块。② 如果单指确实带起了邻区 → 适当**提高该区阈值余量**，或检查该区 **ACC 范围是否过宽** |
| 校准后手感和之前不一样 | 一键校准是重新整定，手感变化属于正常现象。想保留某次结果，先「导出校准预设」，再导出整套参数 |
| 提示保存中止、回读不一致 | 多为传输丢包。先「读取阈值」确认设备状态，再手动「保存到设备」。**反复失败时换 USB 线或换口，不要连续强制擦写** |
| 读数不完整（全 0 或超时） | 先排查线材和 HID 连接，不要急着调参（`[MAN]` L40） |

### 4.6 注意事项速查（`[MAN]` L122-127）

1. 上电、烧录重启或重新连接后，约 10 s 内不要触摸面板。
2. 首次安装后，必须先做一次一键自动优化，再进游戏实测。
3. 校准按压一律戴手套，用单指指腹轻按区块中心，不要压边缘或交界处。
4. 固定增益只改增益，不改死区，不能代替正规校准。
5. 改完任何参数，都要保存到设备并确认回读通过。

---

## 五、接入 ArcDeck Studio 的详细集成方案

> 行号以分支 `bot/arcdeck-delivery-20261128`（HEAD `7a454da`）为准。涉及的源码如下：
>
> | 文件 | 职责 |
> |---|---|
> | `io/prime.{hpp,cpp}` | HID 通道、实时流、ISP 烧录、`prime_bridge` CLI |
> | `io/studio_prime.{hpp,cpp}` | `PrimeControls`，参数读写 |
> | `io/studio_backend.cpp` | 宿主操作分发 |
> | `io/windows.cpp` | 跨进程命名锁 |
> | `desktop/src/prime-model.js` | 参数模型 / ZoneOptimiser 镜像 / 固件白名单 |
> | `desktop/src/renderer.js`、`desktop/src/index.html` | UI |
>
> 本章引用的 V9 侧事实来自 §1–§4。标为“附录 A”的部分尚未复核，相关结论统一标注 ❓。

图例：✅ 已对齐　⚠️ 部分实现 / 有偏差　❌ 缺失或冲突　❓ 需要实机核对

### 5.1 现状差距矩阵（ArcDeck 现有实现 vs PRIME V9 / FW 2.55）

#### 5.1.1 HID 参数命令层

| 能力 | ArcDeck 现状（文件:行） | V9 / FW 2.55 | 结论 |
|---|---|---|---|
| 帧格式、多报告拼包、跳过流帧 | `prime.cpp:133-178`（`report[0]==1`、`byte1&0x3F`、`byte2==0xC1` 判为流帧，见 `stream_packet` L143） | 附录 A.2；流帧过滤已实测（附录 B） | ✅ |
| 回包长度表 | `prime.cpp:14-32` `response_size()` 覆盖 0x18–0x5C；0x5B 允许 16/17 字节（L171-172） | 附录 A.2：`SET_GATE` 接受 4 **或** 6 字节 | ⚠️ **0x48 只认 6 字节**（L21）。如果固件回 4 字节，`reply()` 会一直等到超时（L170-177） |
| 超时 | 0x44 SAVE 5000 ms，其余 800 ms（`prime.cpp:204`） | §3.1.4 | ✅ |
| 版本 0x21 | `prime.cpp:248-252`；`studio_prime.cpp:35-42` 缓存 `major_/minor_` | §1.1 / §3.3.5：`'%d.%d' % (reply[3], reply[4])` | ✅ 下标一致（payload[1..2] = 报告[3..4]） |
| 能力门控 | `studio_prime.hpp:17` `supports(minor)`；只用了 20 / 22 / 28 | §1.1 实测 `(4,20)/(4,22)/(4,28)`；附录 A.2 另列 `4.2/4.6/4.7/4.24/4.68/4.69` ❓ | ⚠️ 见 §5.4.1 |
| 高级参数读取 | `studio_prime.cpp:91-92` **无条件**读 0x50/0x51/0x55/0x4D/0x4F/0x4B/0x59 | 附录 A.2：0x4B/0x50 ≥ 4.2、0x51 ≥ 4.6、0x59 ≥ 4.69 ❓ | ❌ 老固件上只要一条回 0x82，整页读取就失败，需要逐项降级 |
| 阈值 / 死区 / 增益 | `studio_prime.cpp:52-87`；死区上限 `supports(22)?60:32`（L67）；增益 ≥ 10（L67） | §3.1.4 `GATE_MAX/GATE_MAX_OLD = 60/32`，`GAIN 10..255` | ✅ C++ 与 `prime-model.js:124-126` 一致 |
| 写入后回读 | `studio_prime.cpp:77-81` 只在 **RAM 写入后**比对阈值/死区/增益 | §4.4：SAVE 后回读 7 类参数，不一致自动重写；常量为 3 次 / 9 s / 3.5 s（§1.3） | ❌ SAVE（L83、L184）之后没有回读，也没有重试 |
| ACC LUT 0x56/0x57 | `studio_prime.cpp:95-99`、L127-134，范围 `0..255` 且 `lo≤hi`；JS 同样宽（`prime-model.js:403-418`） | §4.3 校准 ACC 范围 0–8 | ⚠️ 范围过宽 |
| 分区平滑 0x53/0x54 | `studio_prime.cpp:102-105`、L135-137；`filter()` 拒绝 shift=1（L12-16） | §4.3 shift 0、2..8 | ✅ |
| RCP 0x4F | `studio_prime.cpp:146-150` 白名单 19/35/21 | §4.3 | ✅ |
| A1–A8 延迟 0x5A/0x5B | `studio_prime.cpp:94-101`、L119-126，门槛 4.28，`0..1000` ms | §2.5 `ms_a_touch_delay[8]`（V2.44）；附录 A.2 门槛 4.68 ❓ | ⚠️ 门槛与单位都需要实机核对 |
| BaseTune 0x59 | `studio_prime.cpp:92`（读取无门槛）、L155-160 | §4.3 基线 1/200/5000 帧；§2.5 `ms_idle_div/ms_touch_div/ms_quiet_pct`（V2.42） | ⚠️ 门槛缺失；上限 9999（`prime-model.js:24`）足够 |
| 0x42 / 0x4C / 0x4E / 0x52 / 0x5C / 0x20 / 0x22 | 已在 `response_size` 登记，但 `PrimeControls::handle`（`studio_prime.cpp:181-195`）**没有暴露** | 附录 A.3：IDLE 阶段采集 CAL_MASK / LEVELS | ❌ |
| 原始值 0x47 | `studio_prime.cpp:187-192` `prime-raw`（附主机时间戳） | — | ✅ |
| 实时流 0x46 | `prime.cpp:143-156`：节流 30 ms，输出 levels / active / 前 20 区阈值 | 附录 A.4 “刷新上限 30 Hz” | ✅ |
| 进程 / 句柄互斥 | `windows.cpp:316-332` 三把命名锁（flash / monitor / game）；`prime.cpp:199-201`、L219-229；CDC 侧 `mai2.cpp:175-179` 避让 flash / monitor | 烧录前关闭 `HidWorker`（§3.3） | ✅ 比 V9 更严 |

#### 5.1.2 固件刷写（ISP）：ArcDeck 与 V9 `flash` 实测（§3.3.4）逐步对照

> 下标约定：V9 的 `reply[k]` 是含 RPTID 的原始报告；ArcDeck `reply()` 返回的 `data` 从报告第 2 字节开始（`prime.cpp:169`），所以 **`reply[k] = data[k-2]`**。

| 步 | ArcDeck（`prime.cpp:274-359`） | V9 实测 | 结论 |
|---|---|---|---|
| AP → BL | `send(83 81 83 01)`（L303），然后每 150 ms 轮询 BL，最多 20 s（L56、L305） | `write(_f_isp(0))` = `83 81 83 00`，不等应答；先等 0.5 s，再每 0.4 s 轮询，最多 20 s | ❓ 参数是 `01` 还是 `00` |
| 握手 `82 97 00` | 走 `transact`，要求 `data[0]==0x80`（L291-296、L307） | **要求 `reply[2]==0x82`（RET_UNNO）** | ❌ **判据相反**。如果 BL 的行为与 V9 一致，ArcDeck 在握手这一步就会中止 |
| 设目标区 `83 81 83 00` | `transact`，要求成功（L308） | 应答被忽略 | ⚠️ ArcDeck 更严，可能误判失败 |
| 读 BL 版本 `81 21` | 检查 `data[2]==0x77`（= 报告[4]）（L309-311） | 要求 `reply[1]==0x87`、`reply[2]==0x80`，`blver=reply[5]`（= `data[3]`）必须为 0x77 | ❌ **差一个字节** |
| 擦除档位 | `<=` 判断：83,428 B → **档 5**（L314） | `>` 判断：83,428 B → **档 4**（§3.3.4、附录 B） | ❌ **ArcDeck 多擦一档**。推断风险：如果档 5 的范围覆盖了 Flash 末尾的 `TPMAP` 参数页，烧录后会触发 `Invalid Params configuration !` 并回到默认参数（§2.4） |
| 数据块 | 56 B，跳过全 0xFF 块，**末块补 0xFF**（L318-326），不等应答 | 末块**补 0x00**，不等应答 | ⚠️ 2.55 的末块是 83,428 − 1,489×56 = 44 B，需要确认 BL 是否只按 `size` 写入 |
| 校验 `B9 70 00` | `u32(size↑4) + u32(sum)`，**没有尾部 `77`**；要求 `data[0]==0x80`；超时 15 s（L330-336） | `+ 77`，要求 `reply[2]==0x77`，超时 5 s | ❌ 帧和判据都不一致 |
| 复位 `83 81 80` | 只发送（L338） | 发送后忽略应答 | ✅ |
| 回到 AP | 最多 30 s，然后读 0x21 → `data[1].data[2]`（L340-348） | 最多 30 s，`reply[3].reply[4]` | ✅ |
| 白名单 | `prime-model.js:89-103` 只有 2.47（`internalVer 4.28`，**83,428 B**） | 2.55 同样是 **83,428 B** | ❌ 两版大小相同，只能靠 MD5 / SHA-256 区分。缺 2.55 条目 |
| 烧录后禁触 | 回读版本后立即结束（L350-354） | §4.1：烧录重启后 10 s 不要触摸 | ❌ |

**结论：** ArcDeck 现有 ISP 实现在**握手、BL 版本下标、擦除档位、校验帧和判据**五处与 V9 实测冲突。两种可能：现有实现来自另一版厂商工具 / BL，或者从未在这一版 BL 上实机跑通。**在 USBPcap 抓包对照之前，不应在 2.55 上启用 ArcDeck 烧录**（见 §5.4.2、§5.5 P0）。

#### 5.1.3 校准算法与 UI

| 能力 | ArcDeck | V9 | 结论 |
|---|---|---|---|
| 死区 / 增益求解 | `prime-model.js:151-219` `solve()` | 附录 A.3 `ZoneOptimiser.solve` | ✅（以 2.47 版为基准） |
| 阈值 = 均值 ×(1−余量%) | 无（只有全局灵敏度 `presetThresholds`，L352-361） | §4.3、附录 A.3 | ❌ |
| 分组余量 A55/B35/C15/D50/E40 | 无 | §4.3 | ❌ |
| 固定增益（A–E） | 无 | §4.3，H2 | ❌ |
| 串扰约束 | 无 | §3.1.4 `CROSSTALK_*`；附录 A.3 | ❌ |
| A/B 边缘二次校准 | 无 | §1.3、§4.3 | ❌ |
| 校准前写 ACC / 平滑 / RCP，结束后恢复基线 | 无（`runOptimiser` `renderer.js:2292` 直接进入测噪） | §4.2 第 2、7 步 | ❌ |
| 空载测噪 8 s | `renderer.js:2311-2326`，每 40 ms 读一次 `prime-raw`（`OPT_POLL_MS`，L2124） | `OPT_IDLE_SECONDS=8.0` | ✅ |
| 单区按压节奏 | `pressWindow`（`prime-model.js:225-247`）：settle 150 ms + 窗口 900 ms；`classifyOptimiserFrame`（L251-309）识别误按 | `CAL_SETTLE_MS=900`，每区 `CAL_SECONDS=5.0` | ⚠️ ArcDeck 更快，可作为“快速”档保留 |
| 写入 + SAVE + 回读重试 | `applyOptimiser`（`renderer.js:2788`）→ `prime-zone-apply`，只在 RAM 回读 | §4.4 | ❌ |
| 10 s 上电禁触 | 无 | §4.1 / §2.7 | ❌ |
| 全屏 TEST | 无：`renderer.js` 里没有全屏逻辑，只有卡片内的实时面板（`prime-levels` → L6465） | H3 / 附录 A.4 | ❌ |
| 批量调参 | `index.html:341-371`：阈值/死区/增益**绝对值**批量写入 | §4.3 分组**相对偏移** gate −31..+59 / gain −24..+24 / filter −8..+8 | ⚠️ |
| 高级参数面板 | `index.html:1360-1542`：上报率、平滑、自适应、单区滤波、A 延迟、基线、AGC、RCP、ACC LUT、固件更新 | §4.3 | ✅ 控件齐全，只缺不支持项的降级显示 |

---

### 5.2 底层 C++ 驱动与后端改造

#### 5.2.1 `io/prime.cpp`：HID 通道层

1. **双长度应答表**：把 L171-172 的 0x5B 特例泛化为 `{0x48:{4,6}, 0x5B:{16,17}}`。等待条件改为“达到最短合法长度，并且下一份报告在 ≤ 30 ms 内没有到达”。否则 4 字节的 0x48 回包仍然会卡到超时。
2. **ISP 判据改成表驱动，按 V9 实测对齐**（实机抓包确认之后再合入）：
   - AP 进入 ISP：`83 81 83 00`，只写入，不等应答。
   - 握手：`data[0]==0x82` 视为通过。
   - 设目标区：忽略应答。
   - BL 版本：要求报告头 `0x87`、`data[0]==0x80`，并且 `data[3]==0x77`，才允许擦除。
   - `memory_class` 改用 `>` 判断（83,428 B → 档 4）。
   - 末块补 0x00。
   - 校验帧第 12 字节写 `0x77`，判据改为 `data[0]==0x77`，超时 5 s。
   
   保留 ArcDeck 原有的全部前置保护：白名单、`valid_location`、flash 命名锁、两次 game 检查、BL 不处于 0x77 格式时禁止擦除。
3. **从 BL 恢复**：`flash()` 在 `device_.bootloader` 为真时已经会跳过 AP→BL（L301）。断电后变砖的恢复路径因此已经具备，补上实测用例即可。
4. **烧录后禁触**：`done` 事件（L350-354）中增加 `settleUntilMs`（宿主 `GetTickCount64() + 10000`）。
5. 不改动 `exchange()` 的“单命令在途”模型（L187-212）。它与 V9 一致，所有新命令都经由它发送。

#### 5.2.2 `io/studio_prime.{hpp,cpp}`：`PrimeControls`

**a. 用能力表取代散落的 `supports(n)` 调用**

```cpp
struct PrimeCaps {   // version() 首次成功后填充；烧录后随 PrimeControls 重建而失效
  bool rate, filter, autogate, zfilter, gate60, acc_lut, a_delay, base_tune, cal_mask;
  uint8_t gate_max;  // 60 / 32
  Json json() const; // 下发给前端：prime.caps
};
```

- **第一步，版本预判**：已实测的门槛（4.20 / 4.22 / 4.28）作为准入依据。
- **第二步，只读探测**：0x57(half 0)、0x5B、0x59、0x5C、0x52、0x50、0x51 各发一次。回 0x82 时，`studio_prime.cpp:26` 已经会抛出“此固件不支持该命令”，此时把对应能力置为 false。
- **写命令只看能力表**，并且要求该项探测成功。这样既兼容“2.47 自报 4.28 却已经支持 0x5A/0x59”的现状，也兼容附录 A.2 中待复核的 4.68 / 4.69 门槛。
- `advanced()`（L89-111）改为逐项 `try_read`：不支持的字段返回 `null`，并附带 `caps`。

**b. 新增 / 修订的 op**（统一在 `handle()`，L181-195，分发）

| op | 命令 | 说明 |
|---|---|---|
| `prime-caps` | — | 返回 `{fw, caps}`；连接时写入 `prime_state`（`studio_backend.cpp:250`） |
| `prime-levels-read` | 0x42 | 整形后电平快照，TEST 模式未开流时使用 |
| `prime-cal-mask` | 0x5C | 34 bit 校准掩码，IDLE 阶段采集 |
| `prime-autogate` | 0x52 | 只读，作为死区参考值 |
| `prime-base-reset` | 0x4C | 一键优化开始前、EDGE 阶段前调用 |
| `prime-map` | 0x4E | 纳入回读比对 |
| `prime-advanced-apply`（修订） | — | `accLut` 在 C++ 侧收紧到 0..8（L132）；`aDelay` / `baseTune` 改看 caps |
| `prime-batch-apply`（新） | 0x43 / 0x48 / 0x53 | `{indices｜group, thresholdDelta, gateDelta∈[-31,59], gainDelta∈[-24,24], filterDelta∈[-8,8]}`：读当前值 → 加偏移 → 夹紧 → 写入 → RAM 回读，一次完成，避免前端发出 34×3 次 IPC |
| `prime-save-verified`（新，取代前端直接调用 `prime-save`） | 0x44 → 0x45 → 0x41/0x49/0x4A/0x54/0x57/0x4B/0x4D/0x4E/0x50 | 见 c |

**c. SAVE 后回读校验**（对应 §4.4，常量见 §1.3）

```
expect = 当前 RAM 期望值（按 caps 取舍：阈值/死区/增益/ACC/平滑/基线/AGC/map/rate）
attempt 1: SAVE(0x44, 5 s) → RELOAD(0x45，确保读到的是 Flash 内容) → read_all → 比对（单次 ≤ 9 s）
  一致 → 完成
  不一致 → 只把不一致的区重写回 RAM → 等待 3.5 s → attempt 2（同上）
attempt 2 仍不一致 → 停止擦写，dirty_ 保持 true，emit prime-save-progress{stage:"aborted", diff}
```

- 说明书写的是“自动重写**一次**后停止”（§4.4）；常量 `SAVE_VERIFY_MAX_ATTEMPTS=3` 是上限。为了贯彻“不要连续强制擦写”，这里**取 2 次**。
- 该流程在宿主工作线程中执行，通过 `prime-save-progress` 事件推送进度，不阻塞 IPC。

#### 5.2.3 `io/studio_backend.cpp`：宿主层

1. **连接**（L244-252）：在 `version()` 之后执行能力探测，`prime_state` 中增加 `caps` 和 `settleUntilMs`。
2. **烧录**（L966-985）：
   - 继续复用 `PrimeChannel::flash`，不引入第二套实现。
   - 2.55 加入白名单（JS 侧 `BUILTIN_MANIFEST` 和 C++ 侧 `prime_release` / `check_prime_internal_version` 两处都要加）。
   - 成功后，L979 重建 `PrimeControls`，能力表随之重新探测。
3. **并发防冲突**：
   - **现状**：所有 `prime-*` 已在 L987-992 统一做 `controls_` 检查；`PrimeChannel::exchange` 会拒绝 flash / game 状态（`prime.cpp:199-201`）。
   - **新增的长流程**（一键优化、`save-verified`、TEST）：
     - 开始时获取 `prime_monitor_name` 命名锁（复用 `prime.cpp:220-226` 的机制），以排除第二个 Studio 实例或 `prime_bridge` 子进程（`discover.cpp:8`）。
     - 每个阶段检查 `game()` / `prime_game_active()`。检测到游戏时立即中止，**不 SAVE**，并发出 `fault` 事件（做法同 `poll()` L257-263）。
     - 长流程运行期间，COM 适配（L768）和烧录一律拒绝。
4. **`ArcDeckPortHelper`**：继续由提权助手固定 COM 号，主进程不写注册表。烧录后设备重新枚举，可能出现新的 `port_instance`，并且 V9 `comport` 已知会残留 ComDB 位（附录 B），所以只做“COM 号可能变化，请重新适配”的提示，不自动改写。

#### 5.2.4 10 秒上电禁触状态机（宿主为权威，前端只负责显示）

```
USB 枚举成功 / 烧录 done / HID 重连
        │
        ▼
   SETTLING(t0) ──(now − t0 ≥ 10 s)──► READY ──开始优化 / TEST / 烧录──► BUSY(kind)
        ▲                                │  ▲                             │
        │                         game() │  │ 游戏退出（固件未复位，        │ 完成 / 失败 / 中止
        │                                ▼  │ 不重新进入 SETTLING）         ▼
        │                           GAME_LOCKED                         READY
        └──────── USB 重新枚举（任意状态）
```

- **SETTLING 期间**：写类 op（`prime-zone-apply`、`prime-advanced-apply`、`prime-batch-apply`、`prime-save*`）以及优化向导开始都会被拒绝，提示“触摸板上电校准中，请勿触碰（剩余 n s）”。只读 op 和实时流照常可用。
- 时间以宿主的 `GetTickCount64` 为准；前端只渲染 `settleUntilMs − nowMs` 的倒计时。

---

### 5.3 前端模型与 UI 集成方案

#### 5.3.1 `desktop/src/prime-model.js`：补齐纯函数（全部可单测）

| 新增 / 修订 | 内容 | 依据 |
|---|---|---|
| `CAL_PRESET_V9` | 冻结对象：`seconds 5`、`margins {A:55,B:35,C:15,D:50,E:40}`、`edge {on:true, marginPct:10}`、`baseline {step:1,idle:200,touch:5000}`、`rcp 19`、`uniform {on:false, threshold:60}`、`fixedGains A..E {enabled:true, gain:10}`、`accRanges A..E [0,8]`、`filterShifts {A:3,B:4,C:3,D:3,E:4}`、`autoApply/saveToFlash true` | §3.1.5、§4.3 |
| `GROUP_INDICES` / `groupOf(i)` | A 0–7、B 8–15、C 16–17、D 18–25、E 26–33 | §3.1.6 |
| `thresholdFromMargin(mean, pct)` | `clamp(1,255, pyRound(max(0,mean)*(100−clamp(0,99,pct))/100))` | 附录 A.3 ❓ |
| `crosstalkSustainedLevel(series)` / `constrainThresholdToCrosstalk(thr, level, pressOut)` | 先取 5 帧滚动中位数，再取 p95；`required = level + max(2, pyRound(level*0.15))`；`safe = clamp(1,255, trunc(pressOut*0.5))`；返回 `{threshold, limited}` | §3.1.4 常量；附录 A.3 ❓ |
| `solve(..., {fixedGain})` | 锁定增益时只搜索 gate；死区仍按噪声求解 | §4.3 |
| `autoZoneFilter(noise)` | 按 `AUTO_ZONE_FILTER_STEPS` 查表，上限 `MAX=6` | §3.1.4 |
| `applyGroupOffset(params, group, delta)` | 按 `GROUP_*_OFFSET` 夹紧 | §4.3 |
| `features(fw, caps)` | 有 caps 时以 caps 为准，否则回退到版本门槛 | §5.2.2a |
| `validateAdvanced` 收紧 | `accLut` 0..8（专家模式可放宽到 255） | §4.3 |
| `BUILTIN_MANIFEST.releases += 2.55` | 已知 `size 83428`；`md5/sha256` 用 `certutil -hashfile PrimeTouch2.55.bin MD5/SHA256` 生成；`internalVer` 在首次实机读回后填写 | §1.1 |

#### 5.3.2 一键自动优化向导（改造 `openOptimiser` / `runOptimiser` / `applyOptimiser`，`renderer.js:2197 / 2292 / 2788`；对话框 `index.html:1686`）

重构为显式阶段机 `run.stage`。每个阶段都可以取消，取消时走 `stopOptimiser({force:true})`（L2260）。

| # | 阶段 | UI | 宿主调用 | 失败 / 中止处理 |
|---|---|---|---|---|
| 0 | 前置检查 | 显示固件版本、caps、10 s 倒计时；倒计时未结束时“开始”置灰 | `prime-caps`、`prime-read`（34 区不能全 0 或超时，§4.2） | 停在 0 |
| 1 | 预设确认 | 可编辑预设卡（分组余量、固定增益、“恢复当前值” = 组内中位数且不自动勾选、平滑、RCP、边缘校准、统一手感）；导入 / 导出 `PRIME一键校准预设` 兼容 JSON，只回填界面（§4.3） | — | — |
| 2 | 5 s 倒计时 | 全屏大字“双手离开” | 开启实时流 | 检测到任意 `active` 时重新计时 |
| 3 | 写前提设置 | 进度条 | `prime-advanced-apply`：`accLut`（组范围，仅本次校准用）、`zoneFilter`、`recipe`；`prime-base-reset` | 失败则调用 `prime-reload`（0x45）恢复 RAM，并中止 |
| 4 | 空载测噪 8 s | 沿用 `renderer.js:2311-2326` | `prime-raw`（40 ms）+ `prime-cal-mask` | 噪声超出 gate 上限时给出黄色警告 |
| 5 | 34 区单指按压（A1 → E8） | 复用 TEST 面板高亮目标区；进度环用 `pressHoldProgress`；用 `classifyOptimiserFrame` 把误按标红；常驻“戴手套 / 指腹 / 区块中心 / 不换指”提示（§4.2） | `prime-raw` | 可跳过本区（保留旧参数） |
| 6 | A/B 边缘二次校准（16 区） | 提示按区块外缘 | 同上 | 二次余量 10 % |
| 7 | 计算 | 结果表：每区 thr / gate / gain / SNR / `limited`；`reachable=false` 的区标红 | 纯前端：`solve` → `thresholdFromMargin` → `constrainThresholdToCrosstalk`（邻区串扰取第 5 步中非目标区的持续电平） | 标红区默认不写入 |
| 8 | 下发 + 写 Flash + 回读 | 写 RAM → 恢复基线 → SAVE → RELOAD → 比对，重试 n/2 | `prime-zone-apply(save:false)` → `prime-advanced-apply(baseTune/baseline)` → `prime-save-verified` | 中止时按 §4.5 提示：先读取阈值，再手动保存；反复失败就换线或换口 |

- 进度标题显示 `n / 50`：34 区加 16 个边缘区，即公告中的“一轮半”。
- 节奏档位复用 `renderOptProfileButtons`（L2184）：
  - **“标准”**（默认，V9 节奏）：settle 900 ms + 5 s
  - **“快速”**（现有节奏）：150 ms + 900 ms

#### 5.3.3 全屏 TEST 调参模式

- **入口**：触摸卡片和优化对话框里各加一个“全屏 TEST”按钮（`data-cap="touch-prime"`）。新增 `<dialog id="prime-test">`。
- **窗口**：`main.cjs` 新增 IPC：
  - 进入前记录 `isFullScreen` / `isAlwaysOnTop` / `bounds`，然后调用 `setFullScreen(true)` 和 `setAlwaysOnTop(true, "screen-saver")`。
  - 退出时逐项恢复。
  - **不照搬** V9 用 `_topmost_timer` 周期性 `SetWindowPos` 抢置顶的做法（附录 A.4），避免抢走游戏焦点。
- **布局**：竖屏上下分栏。
  - **上半部分**：复用现有 34 区面板与 `renderPrimeLevels`（`renderer.js:453` 附近）。流帧只回显前 20 区阈值（附录 A.2），所以阈值统一取 `prime-read` 的缓存。
  - **下半部分**：区块名、‹ › 切换、实时卡（raw / level / active / idle p95）、三个编辑器：
    - 阈值 0–255
    - 死区 0–`caps.gate_max`
    - 增益 1.0–25.5x，步进 0.1
- **数据**：
  - 进入时开流，退出时关流（复用 `updatePrimeStream`，L499）。
  - 另开 100 ms 的 `prime-raw` 轮询。
  - 输入框处于聚焦或有未提交修改时，只刷新读数，不覆盖编辑值。
- **写入**：
  - 「应用本区块」→ `prime-zone-apply`（单区，不保存），按钮依次显示“正在写入…” → “已应用”，1.4 s 后复位。
  - 「保存到设备」→ `prime-save-verified`。
- **快捷键**：

  | 按键 | 动作 |
  |---|---|
  | `Esc` | 退出（有未保存修改时二次确认） |
  | `←/→` | 切换区块 |
  | `↑/↓` | 阈值 ±1（加 `Shift` 为 ±10） |
  | `G` / `H` | 死区 ∓/±1 |
  | `J` / `K` | 增益 ∓/±0.1 |
  | `Enter` | 应用本区块 |
  | `Ctrl+S` | 保存到设备 |

- **退出与恢复**：关流 → 恢复窗口状态 → 焦点回到入口按钮。收到游戏启动的 `fault` 事件时立即退出，并保留 dirty 提示。

#### 5.3.4 参数面板补齐（`index.html:1360-1542`、`index.html:341-371`）

| 控件 | 改动 |
|---|---|
| ACC 行范围 `#prime-acclut` | 夹紧到 0–8；增加“套用到整组”；“恢复出厂”沿用 `FACTORY.accLut` |
| 平滑 `#prime-filter` / `#prime-zfilter` | 增加分组偏移 −8..+8 |
| RCP `#prime-recipe` | 文案改为“低 1x（校准默认）/ 中 1.5x / 高 2x”，并提示“改 RCP 后需要重新一键优化” |
| 上报率 `#prime-rate` | 不变（0 / 60–1000） |
| A1–A8 延迟 `#prime-adelay` | 按 `caps.a_delay` 显示；单位标签按实测结果决定（ms 或帧） |
| 基线节奏 `#prime-idle-div` 等 | 按 `caps.base_tune` 显示；增加“V9 预设 1/200/5000”一键填充 |
| 批量（`#prime-batch-*`） | 增加“绝对值 / 相对偏移”切换；相对偏移模式走 `prime-batch-apply` |
| 不支持项 | 统一灰显并标注“当前固件不支持”，不再隐藏 |

---

### 5.4 风险控制与测试验证清单

#### 5.4.1 固件版本兼容性门控

| 分支 | 依据 | 行为 |
|---|---|---|
| 固件 < 4.20 | §1.1 | 只开放阈值、死区（≤ 32）、增益；单区滤波置灰 |
| 4.20 ≤ 固件 < 4.22 | §1.1 | 死区上限 **32**（C++ `studio_prime.cpp:67` 与 JS `prime-model.js:124-126` 两处都要拦） |
| 固件 ≥ 4.22 | §1.1 | 死区上限 60 |
| 固件 ≥ 4.28 | §1.1 + 探测 | ACC LUT；A 区延迟以 0x5B 探测结果为准 |
| 4.2 / 4.6 / 4.7 / 4.24 / 4.68 / 4.69 | 附录 A.2 ❓ | **只作参考，不作准入依据**。与“2.47 = 4.28 已支持 0x5A/0x59”的现状冲突，一律以只读探测为准 |
| 文件 2.55 | 白名单哈希 | `internalVer` 未知（§1.2）。首次烧录后得到 `versionVerified=false`，`prime.cpp:349-354` 已能正确处理；QA 读回 0x21 后再回填 |
| Bootloader 模式 | `prime.bootloader` | 只允许烧录，参数 op 一律拒绝（`prime.cpp:188`） |

#### 5.4.2 刷机 / 写 Flash 的断电与失败回退

- **烧录保护（已有）**：
  - 哈希白名单，宿主写入前重新哈希。
  - 二次确认（`index.html:1764`）。
  - 擦除前再检查一次 game（`prime.cpp:312`）。
- **烧录保护（新增）**：
  - 增加 `PRIME_ISP_V9` 开关。§5.1.2 的五处冲突经抓包确认之前，2.55 白名单条目标记为 `flashEnabled:false`，UI 显示“请使用厂商工具烧录 2.55”。
  - 确认之后，先在 2.47 ↔ 2.55 之间往返烧录验证，再开放。
- **断电恢复**：设备会停在 BL（PID 0x2101）。`find_prime(..., allow_boot=true)`（`studio_backend.cpp:207`）可以直接连上 BL 并重刷（`prime.cpp:301`）。
- **参数 Flash**：
  - SAVE 期间全局 busy，拦截窗口关闭。
  - 回读失败时自动重写一轮，仍失败就停止。
  - 如果检测到 34 区参数恰好等于固件编译默认值（`Invalid Params` 回退，§2.4），提示“参数页可能损坏，请重新一键优化”。
- **校准中断**：第 3 步之后任何中止都调用 `prime-reload`（0x45），把 RAM 恢复成 Flash 中的版本。
- **能力误判**：写命令回 0x82 时，把对应能力置为 false 并刷新面板，不重试。

#### 5.4.3 自动化测试

| 层 | 位置 | 用例 |
|---|---|---|
| 纯函数 | 新增 `prime-model` 单测（`node --test`） | `thresholdFromMargin` 边界（0 / 99 %、mean=0）；`constrainThresholdToCrosstalk` 的 `limited` 分支；`solve` 的 fixedGain 分支（gain 不变、gate 仍按噪声）；`features(fw, caps)` 在 4.19 / 4.21 / 4.22 / 4.28 以及 caps 覆盖下的行为；`accLut` 出现 9 时拒绝；`verifyFirmware` 能区分大小相同的 2.47 / 2.55 |
| Mock 宿主 | `desktop/src/mock-host.js`（`primeState()`，L91-95） | 新 op：`prime-caps`、`prime-cal-mask`、`prime-base-reset`、`prime-batch-apply`、`prime-save-verified`；新场景：`save-flaky`（第一次回读不一致）、`legacy-421`（gateMax=32，无 0x59）、`fw255`、`game-mid-optimise`、`settling` |
| 冒烟 | `desktop/src/smoke.cjs` | 可见性表（L20-25）增加 `prime-test: [0,1,0,1]`；TEST 打开后按 Esc 关闭，确认流已关闭；向导在 mock 自动按压下走完 50 区 |
| E2E | `desktop/src/e2e-mock.cjs` | 优化 → 保存 → 重试 1 次后成功；烧录完成后 10 s 内写入按钮被禁用 |
| C++ | 解析单测（如有测试目标） | 0x48 的 4 / 6 字节应答；0x5B 的 16 / 17 字节应答；ISP 校验帧第 12 字节 = 0x77；`memory_class(83428)=4` |

#### 5.4.4 实机回归点

1. **抓包**：用 USBPcap 抓 V9 `flash` 的完整会话，逐项核对 §5.1.2 的五处冲突，包括 AP→ISP 参数 `00/01`、末块填充、档位擦除范围是否覆盖参数页。
2. **往返烧录**：2.47 → 2.55 → 2.47，每次烧录后读 0x21，确认参数页没有被重置。
3. **2.55 探测**：探测 0x5A / 0x5B / 0x59 / 0x5C / 0x52 是否支持；把 A 区延迟设为 100，用流帧计数器测量实际延迟，确定单位。
4. **老固件**（≤ 4.21）：高级页降级显示；死区 33 被拒绝。
5. **一键优化全流程**（戴手套）→ 断电重启 → 参数保持；中途拔线 → 重连后进入 SETTLING，参数仍是旧值。
6. **游戏运行时**：写 op / TEST / 优化 / 烧录全部被拒绝；优化进行中启动游戏 → 中止且没有执行 SAVE。
7. **DIY 双 PRIME**（`scenario=diy-hub`）：TEST 和优化只作用于选中的 `location`。

---

### 5.5 分阶段实施路线图与改动文件清单

| 阶段 | 目标 | 内容 | 主要文件 |
|---|---|---|---|
| **P0 兼容与安全** | 不变砖、不误写、老固件不崩 | ISP 抓包核对后按 V9 对齐（核对之前 2.55 禁止烧录）；2.55 白名单；0x48 双长度应答；`PrimeCaps` 与 `advanced()` 逐项降级；`accLut` 0–8；SETTLING 状态机；`prime-save-verified`；中止时 RELOAD | `io/prime.cpp`、`io/studio_prime.{hpp,cpp}`、`io/studio_backend.cpp`、C++ 白名单模块、`desktop/src/prime-model.js`、`renderer.js`（保存调用点 L4616、L5172，以及 `setPrime`）、`mock-host.js` |
| **P1 一键优化对齐 V9** | 校准质量与 V9 一致 | `CAL_PRESET_V9`；余量阈值；串扰约束；固定增益；A/B 边缘校准；前提设置下发与恢复；阶段机向导；预设导入导出；`prime-cal-mask` / `prime-base-reset` | `prime-model.js`、`renderer.js`（L2124-2830 优化器段）、`index.html`（L1686）、`studio_prime.cpp`、mock / smoke / e2e |
| **P2 TEST 与批量偏移** | 体验对齐 | `#prime-test` 全屏页、快捷键、`main.cjs` 全屏 / 置顶 IPC；`prime-batch-apply` 相对偏移；不支持项灰显；A 区延迟单位自适应；烧录后 COM 号提示 | `index.html`、`renderer.js`、`main.cjs`、样式表、`studio_prime.cpp`、`capabilities.js`（如需 `prime-test` 能力位）、`smoke.cjs` |

**改动文件汇总：**

| 类别 | 文件 |
|---|---|
| C++ | `io/prime.hpp`、`io/prime.cpp`、`io/studio_prime.hpp`、`io/studio_prime.cpp`、`io/studio_backend.cpp`，以及 `prime_release` / `check_prime_internal_version` 所在模块 |
| 前端 | `desktop/src/prime-model.js`、`renderer.js`、`index.html`、`main.cjs`、`capabilities.js` |
| 测试 | `desktop/src/mock-host.js`、`smoke.cjs`、`e2e-mock.cjs`，以及新增的模型单测 |
| 文档 | `docs/TRANSPORT.md`（新 op 与 `prime.caps` / `settleUntilMs` 字段）、本报告 |

**明确不做：**

- 不引入 V9 的 Python/Qt 代码。
- 不另起第二套 ISP 实现，只在现有 `PrimeChannel::flash` 上修正判据。
- 主进程不写 COM 注册表。
- 不按原始字节读写 `TPMAP` 页（子结构偏移未知，§2.5），所有参数都只通过 HID 命令逐项读写。

---

## 附录 A：上一版草稿中属于 Part 2 的内容（**本轮未复核**，供 Part 2 合并 3.4–3.6 时参考）

> 以下内容来自本文件上一版。引用的证据是 `prime_center_structure.txt`（`[PCS]`）和 `prime_center_dis.txt`（`[PCD]`），本轮按要求没有读取这两个文件，因此**全部视为待复核**。Part 2 完成后应删除本附录。

### A.1 CDC 初始化握手（原 3.4）

```
_run_init_sequence  docstring: "Original TouchPanelTest init: RSET, HALT, 34 ratio, 34 sens, STAT."
1. reset_input/output_buffer
2. write b'{RSET}'          ; sleep 0.4 s
3. write b'{HALT}'
4. side = b'L'（side_combo==0）否则 b'R'
5. for i in 0..33: write b'{' + side + bytes([0x41+i]) + b'r' + bytes([50]) + b'}' ; sleep 0.01 ; 等待 6 字节 '{…}' 应答
6. for i in 0..33: v = 40 if i < 8 else 20 ; write b'{' + side + bytes([0x41+i]) + b'k' + bytes([v]) + b'}' ; 等待应答
7. write b'{STAT}'
串口：9600，8N1，timeout=0.05；_read_ack 约 125 ms 内等待 6 字节应答
```

### A.2 HID 帧格式（原 3.2.2，对应 Part 2 的 §3.4）

```
主机→设备 64 B：byte0=0x01；byte1=0x80|len(payload)；byte2..=[cmd]+params；其余 0
设备→主机 64 B：byte0=0x01；byte2==0xC1 → 实时流帧；否则 reply_len=byte1&0x3F，payload 从 byte2 起，跨报告拼接
             payload[0] = 0x80 SUCC / 0x81 FAIL / 0x82 UNNO
实时流帧：byte3 帧计数；byte5..38 为 34 区电平；byte39..43 为触发位图（5 B 小端，bit n = AREA_ORDER[n]）；byte44..63 为前 20 区阈值回显
补充：CMD_TP_SET_GATE 接受 4 或 6 字节回包；BASELINE/MAP/RATE 需固件 ≥ 4.2；FILTER ≥ 4.6；AUTOGATE ≥ 4.7；ZFILTER ≥ 4.20；
      ADAPTIVE 4.24 起持久化；A_DELAY ≥ 4.68；BASE_TUNE ≥ 4.69；UI 提示“需要 4.27 及以上”与常量 (4,28) 不一致
```

### A.3 一键自动优化（原 3.5.2–3.5.3，对应 Part 2 的 §3.5）

- 状态机：`_start_auto_tune` → `_opt_idle_tick` / `_opt_idle_done` → `_finish_calibration_setup` → `_cal_tick` / `_cal_commit`（A1→E8）→ `_start_edge_recheck` / `_edge_commit`（A/B 共 16 区）→ `_finish_auto_calibrate` → `CMD_TP_SAVE` → `_save_verify_compare` / `_retry_save_verify`。
- 阈值：`threshold = clamp(1, 255, round(max(0,mean) * (100 - clamp(0,99,margin)) / 100))`。
- 电平整形：`raw <= gate` 时输出 0；否则输出 `((raw - gate) * gain + 5) // 10`。
- `ZoneOptimiser.solve`：统计 `idle_max/p95/med` 与 `press_med/p90/max`，对 gate × gain 做网格搜索，使 `press_out → target_out` 且 `idle_out ≤ idle_margin`。精确边界未展开。
- 串扰约束：`level = p95(5 帧滚动中位数)`；`required = level + max(2, round(level*0.15))`；`safe_limit = press_output * 50%`；`threshold' = max(threshold, min(required, safe_limit))`（末段组合为推断）。

### A.4 全屏 TEST / 调试模式（原 3.6，对应 Part 2 的 §3.6）

- `DebugScreen`：“Full-screen live debugging view with the same top/bottom split as calibration.”
- 窗口属性 `FramelessWindowHint | WindowStaysOnTopHint`，铺满当前屏幕；`_topmost_timer` 定时调用 `SetWindowPos(HWND_TOPMOST, …, 19)` 保持置顶。
- 布局：上半部分为 `TouchPanel`，下半部分有区块名、‹ › 切换和三个编辑器（阈值 0..255、死区 0..GATE_MAX、增益 1.0x..25.5x，步进 0.1）。
- 「应用本区块」→ `applyRequested(index, thr, gate, round(gain*10))` → `CMD_TP_SET_THRESH` / `CMD_TP_SET_GATE`；按 `Esc` 退出；刷新上限 30 Hz。
- `AccLutDialog` 在上一版草稿中**未分析**。

---

## 附录 B：相对上一版的勘误

| 位置 | 上一版 | 本版（依据） |
|---|---|---|
| 刷写容量档 | “≤8K→1 … ≤128K→5，本固件 → **档 5**” | `_memory_class` 的比较是 `>`（oparg 148），83,428 B → **档 4**（`[FLD]` L715-732） |
| BL 轮询间隔 | “每 0.5 s 轮询等待 BL” | 先固定等待 0.5 s，之后 `_Link.open` **每 0.4 s** 轮询（`[FLD]` L477、L1066） |
| 握手判据 | “回包需符合 BL 握手” | 明确为 `reply[2] == 0x82 (RET_UNNO)`（`[FLD]` L1117-1124） |
| 读 BL 版本判据 | 只写了 `blver == 0x77` | 还需要 `reply[1] == 0x87` 且 `reply[2] == 0x80`（`[FLD]` L1173-1189） |
| 擦除判据 | “回包需为成功码” | `reply[1] == 0x81` 且 `reply[2] == 0x80`（`[FLD]` L1235-1248） |
| 数据块写入 | 未说明 | 使用 `write`，**无逐块应答**（`[FLD]` L1323-1329） |
| 流帧过滤 | 标为“推断” | 已实测：`len ≥ 3`、`byte0 == RPTID`、`byte2 != 0xC1`（`[FLD]` L576-595） |
| comport | 未提 ComDB 残留 | 旧端口的 ComDB 位不会被释放（`[COM]` L999-1049） |
| ACC 表 | 只有 `ACC_LUT_DEFAULT`（截断） | 新增完整的 `FACTORY_PRESET.acc_lut` 34 项，以及 B/C/E 区窗口后移的观察（§2.6） |
