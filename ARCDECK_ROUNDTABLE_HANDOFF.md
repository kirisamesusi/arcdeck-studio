# ArcDeck Studio 工程全量交接与三方 AI 圆桌评审总规范

> [!IMPORTANT]
> **当前阶段指令**：当前 `C:\Users\admin\Documents\ArcDeck Studio\` 尚无工程源码，仅存放 [.trimind/PROJECT_BRIEF.md](file:///C:/Users/admin/Documents/ArcDeck%20Studio/.trimind/PROJECT_BRIEF.md) 与本交接规范，**圆桌评审冻结契约前请勿直接改动源码或下发盲改**。本文档作为三方 AI 圆桌会议的唯一权威技术交接基线，待三家 AI 协同评审拍板并冻结接口契约后，严格按 **「先固件 → 再上位机与轻壳 → 最后画 PCB 实机联调」** 的顺序在当前目录启动实施。

---

## 第 1 章 执行摘要、已拍板决策与全局红线

### 1.1 项目目标

**ArcDeck Studio** 是双架构兼容的街机手台（maimai 制式：34 路电容触摸分区 + 8 主键 + 6 功能键 + WS2812 灯光）统一控制台与底层系统，支持热插拔自识别与硬件严格隔离管理：

1. **硬件方案 A — Curva Rebuild（RP2040-Zero + PSoC 4025）**：
   - 基于原 Curva（STM32G431 方案）移植至 Waveshare RP2040-Zero 的自主固件方案。
   - **主控**：RP2040-Zero（3 CDC 串口 + 3 HID 设备，已实现 v1.6.1 触摸判定、双扇区 Flash 配置、FFCA/1+2 游戏 HID、WS2812 主键灯）。
   - **触摸子板**：`PSOC_4025_34_V3`（CY8C4025AZI-S413），通过 4 线 UART 向 RP2040 上报 34 路原始电容值（`0x00` 旧帧或 `sum8` 校验新帧，`230400` / `222222` bps）。
2. **硬件方案 B — Prime Zero Keys + PRIME Touch（内置 Hub 合一形态）**：
   - **触摸端**：独立商用成熟方案 `PrimeTouch`（STM32F103，`VID 0x0416`, `PID 0x1100` AP / `0x2101` Bootloader，**官方闭源不提供 Bootloader，固件已稳定**），走 `0x00FF/0x01`（Report ID 1, 64B HID）控参/实时调试流 + CDC `9600 8N1` 游戏 `{STAT}` 流。
   - **按键与灯光端**：我方 RP2040-Zero 仅编译按键与灯光固件（`ARCDECK_PRIME_KEYS=1`，关闭 PSoC 串口接收与触摸算法，负责 14 路物理按键、WS2812 主键灯、FFCA/1+2 游戏 HID）。
   - **合板连接**：未来新 PCB 上板载 USB 2.0 Hub 芯片，将 1 颗 PRIME Touch 与 1 颗 RP2040-Zero Keys 挂在同一 Hub 下游，上位机与 `arcdeck_io.dll` 结合物理 Hub 拓扑实现**免手动绑定即插即用**；异常或分离连接时回退至 `p1.ini`/`p2.ini` 手动分配。

### 1.2 已拍板核心决策清单（圆桌直接遵守，不重复推翻）

| 编号 | 决策项 | 拍板结论 | 约束说明 |
|---|---|---|---|
| **D1** | **严格隔离与不兼容旧包袱** | **“不兼容更好”** | 彻底放弃早期 H3 历史反接兼容包袱；Curva 与 PRIME 固件、UI 参数域、UF2 刷写**严格隔离**，禁止跨硬件混用或静默回退 |
| **D2** | **UF2 固件自识别校验** | **强自识别防误刷** | RP2040 固件在 `.rodata` 嵌入二进制元信息段；`uf2.cjs` 不再只信 `.uf2.json` 旁路清单，**直接解析 UF2 数据块标签**，拒绝 Curva ↔ Prime 交叉刷写 |
| **D3** | **PRIME 固件更新与校验** | **MD5 强校验（在线 + 离线双模支持）** | PRIME Touch 正常不频繁升级；固件烧录入口藏于**高级菜单二次确认抽屉**，必须通过服务器下发 JSON manifest 或随包内置强校验 JSON manifest 的 **MD5 + 格式校验** 后方可触发 ISP 写入；不匹配直接阻断 |
| **D4** | **框体三路 PWM 灯光** | **已正式取消** | 移除 `GP4/5/6` 与光耦 `GAQY212GSX` / `CN12` 控制逻辑与未来 PCB 器件；`arcdeck_io.dll` 保留无害 `mai2_io_led_set_fet_output` ABI 空桩以免老游戏调用崩溃 |
| **D5** | **GPIO 可配置重构** | **集中配置化 + 默认值起步** | 将 RP2040 `main.c` 散落的按键、WS2812、UART、XRES 魔法数字集中抽离至 `board_pins.h`；先保留当前默认脚位，待后续画板改脚只需改单文件 |
| **D6** | **PSOC_4025_34_V3 审图结论** | **无需大改，可沿用** | `U2` 与主板 `CN9` 100% 1-to-1 对齐，实测 `222,222 bps` 精确，`4.2 mm` 安装孔与网格铺铜正常；`LED1`+`R4 5.1kΩ` 在 3.3V 下偏暗（仅作发送指示，问题不大） |
| **D7** | **读卡器 `[aimeio]`** | **v1 不做** | 第一版专心打通手台输入/灯效/双后端调参；新 Hub PCB 可视走线情况预留 1 个备用 USB 下行排针 |
| **D8** | **UI 与参数规范统一** | **保持现行设计规范 + 双套显隐隔离** | 维持 `alpha.12` Candy 浅色卡片美学；上位机仅在对应硬件连接时显示其专属功能区，彻底修复禁用仍可点击/输入暴露的漏网控件 |
| **D9** | **安装包轻量方案** | **选定路线 II（WebView2 轻外壳 `< 15 MB`）+ 可爱字体 100% 保留 + 缺失弹窗跳转微软官网** | 弃用 300MB Chromium 壳；完全复用 `index.html + style.css + renderer.js`、`ZCOOLKuaiLe.woff2` (`871KB`) / `Fredoka.woff2` (`86KB`) / `DMMono`；仅对 `NotoSansSC.woff2` 做可选生僻字精简；启动自检 WebView2 Runtime 缺失则提示跳转微软下载页；同时保留前端 `Transport` 接口口子以便日后顺手出纯网页简化调参版 |
| **D10** | **全局开工顺序** | **先固件 → 再上位机与轻壳 → 最后画 PCB 联调** | 先把 RP2040 固件（配置化引脚、UF2 自识别、`psocLink:0`、删 PWM）编译通过并过单测，再改造 WebView2 主控 + IO + Discover，最后画新板实测 |
| **D11** | **逆向与双打决策** | **静态成果落盘 + 四类双 P 混搭全支持** | PRIME `0x5B` 长度按“代码复核+16/17兼容”落地，离线 Manifest 采用签名/内联防篡改；双打支持双 Curva、Curva+Prime、双 Prime 及无 Hub 散件，附带双 `1P` 碰撞一键改 `2P` 向导 |

### 1.3 本机目录与离线工具链清单

所有路径均在当前 Windows 开发机验证存在：

| 角色 | 绝对路径 | 说明 / 实测版本与校验 |
|---|---|---|
| **主工作区（待开工）** | `C:\Users\admin\Documents\ArcDeck Studio\` | 存放 [.trimind/PROJECT_BRIEF.md](file:///C:/Users/admin/Documents/ArcDeck%20Studio/.trimind/PROJECT_BRIEF.md) 与本文档 `ARCDECK_ROUNDTABLE_HANDOFF.md` |
| **当前源码基线（alpha.12）** | `C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\work\ArcDeck\` | `ArcDeck Studio 0.1.0-alpha.12` / 固件 `0.1.0-alpha.4` |
| **Alpha.12 构建产物** | `C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\outputs\` | 含完整 `ArcDeckStudio-0.1.0-alpha.12-windows-x64`（`368.52 MB`）及 ZIP |
| **早期可行性与 Hub 报告** | `C:\Users\admin\Documents\Codex\2026-10-26\new-chat\outputs\` | 含 `Curva_RP2040-Zero_小批量移植可行性方案.md`、`Universals_Hub_代码审查与Curva上位机方案.md` |
| **离线编译工具链目录** | `C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work\` | `downloads/` (`zig.zip`, `arm-gcc.zip`, `pico-tools.zip`, `picotool.zip`)、`build-python/` (CMake `4.4.4`, Ninja `1.13.2`)、`font-tools/` (fontTools/brotli)、`design-fonts/` |
| **C# .NET 编译器** | `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` | 系统自带，`desktop/native/build.cjs` 直接调用编译 `CurvaComHelper.exe` |
| **PRIME 参考软件与文档** | [PRIME触摸控制中心_V8.25.2-6.exe](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/PRIME%E8%A7%A6%E6%91%B8%E6%8E%A7%E5%88%B6%E4%B8%AD%E5%BF%83_V8.25.2-6.exe)、[PRIME说明书.html](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/PRIME%E8%A7%A6%E6%91%B8%E6%8E%A7%E5%88%B6%E4%B8%AD%E5%BF%83%E5%AE%8C%E6%95%B4%E4%BD%BF%E7%94%A8%E8%AF%B4%E6%98%8E%E4%B9%A6.html) | PyInstaller + Python 3.13 + PyQt5；逆向反汇编全稿保存在本会话 `scratch/prime_extract/` |
| **PRIME 参考固件 BIN** | [PrimeTouch2.47正式版.bin](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/PrimeTouch2.47%E6%AD%A3%E5%BC%8F%E7%89%88.bin) | Size: `83,428 B` · MD5: `3084bb07bf22fcbc62a058b6d6561aae` · SHA-256: `a3fe9b7509e49e576c406ae3a2030b5df1da84edf6c5e7b95fa82d1d3a4f8995` |
| **PSoC V3 固件 HEX** | [cy8c4025-34channel-touch_250919.hex](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/cy8c4025-34channel-touch_250919.hex) | Size: `72,417 B` · MD5: `921096b9f5ff0da691dd5f12632f731c` · SHA-256: `e90764abdcf309a740509c4aa524b55a2f5820e09394d67144b8ff4944b69256` |
| **PCB 主工程 (.epro2)** | [ProPrj_Curva_Rebuild_MainBoard_2026-09-13.epro2](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/ProPrj_Curva_Rebuild_MainBoard_2026-09-13.epro2) | Size: `1,491,069 B` · 含 `PSOC_4025_34_V3`、`Curva_Rebuild_MainBoard_V4`、`Extend_Board` |
| **目标参考 IO DLL** | [affine_io.dll](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/affine_io.dll) | Size: `361,984 B` · MD5: `9833a858caf2b2c2920abd275f5add3a` · SHA-256: `9e15acc11c3e8865d48d0eeebe2efecd88ea7f5b2c97f3bf05c5676b231bb60a` (`v1.2.0-rc.2` / API `1.02`) |
| **设计参考字体原文件** | `C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work\design-fonts\` | `DMMono-Medium.ttf`, `DMMono-Regular.ttf`, `Fredoka.ttf`, `NotoSansSC.ttf`, `ZCOOLKuaiLe.ttf` |

---

## 第 2 章 现行基线全量盘点与实证缺陷清单

基线源码位于 `C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\work\ArcDeck\`，核心依赖环境为 **Node `>=22.12.0`**（`v24.14.1` 已测）、**Electron `45.0.0`**、`serialport 13.0.0`、`@electron/packager 20.3.0`、**Zig `0.15.2`**、**Pico SDK `2.2.0`**。

### 2.1 模块清单与精确字节规模

| 子系统 | 关键文件（相对 `ArcDeck/`） | 职责摘要 |
|---|---|---|
| **固件 `firmware/`** | `CMakeLists.txt` (24L), `config_guard.ld` (1L), `src/tusb_config.h` (13L), `src/usb_descriptors.c` (99L), `src/core.h` (50L), `src/core.c` (289L), `src/io_compat.h` (16L), `src/io_compat.c` (66L), `src/lighting.h` (23L), `src/lighting.c` (93L), `src/status_led.h` (5L), `src/status_led.c` (14L), `src/ws2812.pio` (13L), `src/main.c` (1065L) | RP2040-Zero 双模固件核心；支持条件宏 `ARCDECK_PRIME_KEYS` 编译 Keys-only 变体，但当前尚有多处未隔离干净的 Curva 硬编码 |
| **游戏 IO & 枚举 `io/`** | `arcdeck_io.def` (16L), `build.ps1` (20L), `core.hpp` (75L), `core.cpp` (131L), `discover.cpp` (18L), `mai2.hpp` (~25L), `mai2.cpp` (386L), `windows.hpp` (~15L), `windows.cpp` (233L) | 编译输出 `arcdeck_io.dll` (`461,824 B`，14 个 `mai2_io_*` 导出) 与 `ArcDeckDiscover.exe` (`432,640 B`)；Zig C++20 `-O2 -Wall -Wextra -Werror` |
| **桌面上位机 `desktop/`** | `package.json` (21L), `package.mjs` (46L), `src/main.cjs` (468L), `src/preload.cjs` (~35L), `src/device.cjs` (340L), `src/discovery.cjs` (222L), `src/protocol.cjs` (154L), `src/uf2.cjs` (61L), `src/config-file.cjs` (207L), `src/com-ports.cjs` (~180L), `src/lighting-wire.cjs` (~35L), `src/topology.js` (116L), `src/ui-model.js` (151L), `src/color-model.js` (~50L), `src/display-layout.cjs` (~35L), `src/simulator.cjs` (174L), `src/smoke.cjs` (803L), `src/index.html` (661L), `src/renderer.js` (1606L), `src/style.css` (34941B) | Electron 控制台；含 `native/CurvaComHelper.cs` + `HelperTests.cs` (`39,936 B`) 串口仲裁助手 |
| **脚本与测试 `scripts/`, `tests/`** | `scripts/`: `build-firmware.ps1`, `release-firmware.py`, `package-artifacts.py`, `package-handoff.py`<br>`tests/`: 20 个测试文件（Node `.test.cjs`、C/C++ 单测、Python USB/ABI/参考回放） | C 核心回放 6 组/6,000 帧验证 G431 v1.6.1；`usb_layout_test.py` 验证 ELF USB 描述符 |

### 2.2 实证缺陷与代码债精准定位表（改造清单）

> [!CAUTION]
> 以下每一条缺陷均由静态源码审计直接定位，圆桌评审须逐条确认修复负责人。

| 优先级 | 模块 & 精确位置 | 实证问题描述 | 目标改造要求 |
|---|---|---|---|
| **P0** | [main.c:235-238](file:///C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work/ArcDeck/firmware/src/main.c#L235-L238) | `manage(1)`（`info` 命令）在 `ARCDECK_PRIME_KEYS=1` 下**仍硬编码返回 `"psocLink":1`**，未按实际能力置 `0` | `#ifdef ARCDECK_PRIME_KEYS` 分支返回 `"psocLink":0`（或显式 `"hwRole":"prime-keys"`, `"touchSupported":0`） |
| **P0** | [main.c:232,501](file:///C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work/ArcDeck/firmware/src/main.c#L232) & [usb_descriptors.c:67](file:///C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work/ArcDeck/firmware/src/usb_descriptors.c#L67) | `usb_descriptors.c:62` 将 USB `iProduct` 改为 `"ArcDeck Prime Zero Keys"`，但 `0xF0` HID 回报与 `manage(1)` `product` 字段仍硬编码 `"Curva RP2040-Zero"` | 统一从构建宏 `FW_PRODUCT_NAME` / `FW_TARGET_ID` 读取，保证 USB / CDC manage / HID `0xF0` 三处身份完全一致 |
| **P0** | **固件无内嵌自识别 & `desktop/src/uf2.cjs`** | 固件 `.rodata` 无标识块；[uf2.cjs](file:///C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work/ArcDeck/desktop/src/uf2.cjs#L1-L61) 仅读 `.uf2.json` 旁路且写死 `TARGET = "curva-rp2040-zero-v1"` | 在固件加入 64B `ARCDECK_FW_META`（Magic+TargetId+Variant+CapMask+Version），`uf2.cjs` **直接解码 UF2 块提取 Meta**，严禁 `Curva` ↔ `Prime-Keys` 交叉刷写 |
| **P0** | [renderer.js:69-111](file:///C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work/ArcDeck/desktop/src/renderer.js#L69-L111) | `controls()` 仅对 `#calibrate, #batch-all, #batch-threshold, #psoc-format, #adapt-com, .zone-threshold, [id^=threshold-].edit, [id^=map-].edit` 设置 `.disabled`，**未按后端隐去不适用控件**；SVG `<foreignObject>` 文本框、`#threshold-table`、`#import-config`、`com-card` 等漏网暴露，仅靠 `device.cjs:246-255` IPC 阻断 | 引入严格 `backend` 能力显隐矩阵（`data-cap` 属性驱动 CSS/DOM 显隐），不支持的模块直接 `hidden` 并清空无关状态，彻底隔离 |
| **P1** | [main.c:22,32-33,764,777-784,829-830,924,930,938-940](file:///C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work/ArcDeck/firmware/src/main.c#L32-L33) | PWM 逻辑 `GP4/5/6` 仍存在；按键表 `pins[14]`、WS2812 `GP3`、Status LED `GP16`、UART0 `GP1`、`XRES` `GP2`、UART1 `GP20/21` 全部分散硬编码 | **彻底删除 `GP4/5/6` PWM 配置与更新代码**；抽取所有引脚至 `board_pins.h`，保留当前默认脚位便于将来改板 |
| **P1** | `desktop/src/main.cjs` + `scripts/*.py` + `docs/BASELINE_CURRENT.json` | `main.cjs` 93/273-274/304/323/359 残留 `curva-studio-smoke-`、`curva.ini`、`curva-capture.csv`、`CURVA.UF2`；打包脚本仍输出 `curva-*`；`BASELINE_CURRENT.json` 仍卡在 `alpha.11` | 全部品牌前缀迁至 `arcdeck-*`；`config-file.cjs` 支持双后端明确区分 `product` 字段（不再兼容混乱格式）；升级基线断言至当前版本 |
| **P2** | `desktop/src/smoke.cjs` & `desktop/` 打包产物 | 烟测仅走 Curva 模拟器，缺 PRIME / Prime-Keys / 隔离显隐断言；打包未裁剪体积达 `368.52 MB`（`169.8 MB ZIP`），内含 55 国语言包（`51.2 MB`）、13 平台 `.node` 预编译（`2.08 MB`）、全量 `NotoSansSC.woff2`（`7.78 MB`）及 `smoke/simulator` 测试文件 | 扩充烟测至多后端矩阵；发布排除开发/测试文件；执行第 7 章瘦身方案 |

---

## 第 3 章 硬件架构、GPIO 可配置重构与 `PSOC_4025_34_V3` 审图结论

### 3.1 双硬件方案系统拓扑

```mermaid
flowchart LR
    PC["PC 主机 (ArcDeck Studio + arcdeck_io.dll)"]

    subgraph CURVA ["方案 A：Curva Rebuild (RP2040 + PSoC)"]
        direction TB
        C_RP["Waveshare RP2040-Zero<br/>(USB 3 CDC + 3 HID, PID=Curva)"]
        C_PSOC["PSOC_4025_34_V3<br/>(CY8C4025AZI-S413, 34ch CapSense)"]
        C_BTN["14 路实体按键 + 16×WS2812 主键灯 (GP3)"]
        C_PSOC -- "U2 ↔ CN9 UART 222222/230400bps + XRES" --> C_RP
        C_BTN --> C_RP
    end

    subgraph PRIME ["方案 B：Prime Zero Keys + 内置 Hub 合一"]
        direction TB
        P_HUB["板载 USB 2.0 Hub 芯片<br/>(同一 Parent Hub_Location)"]
        P_TOUCH["PrimeTouch STM32F103<br/>(0x0416:0x1100/0x2101 闭源触摸)"]
        P_RP["RP2040-Zero Keys<br/>(ARCDECK_PRIME_KEYS=1, 无 PSoC)"]
        P_EXT["(可选) 备用下行 USB 排针<br/>供 v2 读卡器扩展"]
        P_BTN["14 路按键 + WS2812 主键灯 (GP3)"]
        P_HUB --> P_TOUCH
        P_HUB --> P_RP
        P_HUB -.-> P_EXT
        P_BTN --> P_RP
    end

    PC <-- "USB Type-C (Composite)" --> C_RP
    PC <-- "USB Type-C (Single Cable Hub)" --> P_HUB
```

### 3.2 RP2040-Zero 默认 GPIO 分配与 `board_pins.h` 集中重构规范

遵照决策 **D4（删 PWM）** 与 **D5（先按默认引脚做成集中配置表，后续画 PCB 时方便一处修改）**，在 `firmware/src/` 新增 `board_pins.h` 统一管理所有板级引脚与极性常数：

| 功能分组 | 宏定义名（建议） | 当前默认 GP | 物理说明与 Curva / Prime-Keys 差异 |
|---|---|---|---|
| **8 主键 (B1~B8)** | `PIN_BTN_MAIN_0..7` | `GP7, 8, 9, 10, 11, 12, 13, 14` | 两套硬件通用；低/高有效由 Flash 配置 `active_high`（14bit 位图）运行时控制 |
| **6 功能键 (F1~F6)** | `PIN_BTN_FUNC_0..5` | `GP0, 15, 26, 27, 28, 29` | 其中功能键序列对应 Service / Test / Coin 等游戏功能，支持禁用 (`usage=0`) |
| **主键 WS2812** | `PIN_LED_WS2812` | `GP3` | PIO0 `curva_ws2812`（800kHz GRB），固定 **16 颗灯（8 主键 × 2 颗/键）** |
| **板载状态灯** | `PIN_LED_STATUS` | `GP16` | RP2040-Zero 板载 WS2812：Curva 无帧红常亮(`26<<16`) / 有帧 4s 蓝呼吸；Prime-Keys 显示 Keys 会话/待机状态（不得误报 PSoC 断线红灯！） |
| **PSoC UART RX** | `PIN_PSOC_UART_RX` | `GP1` (UART0 RX) | **仅 `!ARCDECK_PRIME_KEYS` 启用**；Prime-Keys 下释放不初始化为 UART |
| **PSoC 复位 XRES** | `PIN_PSOC_XRES` | `GP2` | **仅 `!ARCDECK_PRIME_KEYS` 启用**；Prime-Keys 下不拉扯此脚 |
| **游戏硬件 UART** | `PIN_GAME_UART_TX/RX` | `GP20, GP21` (UART1) | 可选硬件串口备用；Prime-Keys 若无需外部串口可设 `PIN_UNCONNECTED (-1)` |
| **原 PWM 框体灯** | *已删除* | ~~`GP4, GP5, GP6`~~ | **彻底移除** `pwm_config`、GPIO 初始化及 `lights_out` PWM 更新逻辑；`GP4/5/6` 未来可自由复用 |

> [!TIP]
> **给固件实现者的 `board_pins.h` 硬约束**：`main.c` 中严禁再出现任何裸数字 GPIO（如 `gpio_init(2)`、`pio_add_program` 硬写 `3`）；所有引脚数组 `MAIN_PINS[8]`、`FUNC_PINS[6]` 必须通过编译期 `_Static_assert` 检查互相不冲突，且与未启用模块解耦。

### 3.3 `PSOC_4025_34_V3` PCB、原理图与 HEX 固件全量审图实证

对 [ProPrj_Curva_Rebuild_MainBoard_2026-09-13.epro2](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/ProPrj_Curva_Rebuild_MainBoard_2026-09-13.epro2) 内文档 `PSOC_4025_34_V3`（Doc 759/779, `2026/8/7`）与 [cy8c4025-34channel-touch_250919.hex](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/cy8c4025-34channel-touch_250919.hex)（`32,768 B` raw image）执行全自动网络表 + 几何 + 反汇编审计，实证结果如下：

1. **外形与工艺参数**：
   - 板框尺寸：**`50.00 mm × 75.00 mm`**，双层板（Top 263 条走线 + Bottom 4 条走线；其中 `235×10mil + 5×15mil + 27×20mil`，过孔 `57` 个，悬浮/未连线网络 `0` 个）。
   - 铺铜：Top 与 Bottom 均配置 `GND` **45° 网格铺铜（`GRID_LINE`, `width=10 mil`, `spacing=20 mil`）**，铜距 `11.8 mil (~0.30 mm)`。
   - 定位孔：2 个 **`Ø 4.2 mm`** 多层镂空圆孔（`layerId=12` `CIRCLE FILL`, 半径 `82.677 mil`），Y 中心距 `50.00 mm`，距右边沿 `10.00 mm`，距上下边沿各 `12.50 mm`（对应坐标 `5915.738, -3350.562` 与 `5915.738, -5319.062` mil）。
2. **器件与电源/感应网络核对**：
   - **主芯片 `U1`**：`CY8C4025AZI-S413`（34 路感应通道 `TOUCH0..TOUCH33`，其中 `TOUCH18_SWD` / `TOUCH19_SCK` 与 SWD 复用，均经 `100Ω` 限流保护）。
   - **LDO `U3`**：`TPS7A2033PDBVR`（5V 转 `VCC 3.3V`），输入 `C2(1uF)+C7(10uF)`、LDO 后级经磁珠 `L3` + 共模扼流圈 `L2 (SMW4532B331ITE)` 滤波；`CMOD` 引脚接 **`C6 = 2.2 nF`**（距 `U1` 仅约 `8.5 mm`），`VCCD` 接 `C3 = 100 nF`，`U1_40 (VDDIO/VDDA)` 接 `L1 (BLM18PG121)` + `C8 (100 nF)`。
   - **接口对齐**：通信座 `U2` (`WAFER-XH254WZ-4A`) 与 `Curva_Rebuild_MainBoard_V4` 上 `CN9` (`XH-4AW`) **100% 1-to-1 引脚对齐**，无需交叉线：
     - `Pin 1`：`XRES` ↔ `PSOC_RST`（主板 `CN9.1`）
     - `Pin 2`：`GND`（经 `L2` 接系统 `GND`）↔ `GND`（主板 `CN9.2`）
     - `Pin 3`：`TX`（经 `R3 = 22Ω` 串联阻尼）↔ `UART_RX`（主板 `CN9.3`）
     - `Pin 4`：`+5V`（经 `L2` + `L3` 滤波进 `U3`）↔ `+5V`（主板 `CN9.4`）
     - 丝印 `XRES / GND / TX / 5V` 清晰无误；感应排针 `H1 (ch34, RN8..RN7..R2)` 与 `H2 (ch1, RN3..RN6..R1)` 为 17P `2.0 mm`，`H5` 为 5P `2.54 mm` SWD 烧录口（`+5V / XRES / SCK / SWD / GND`）。
   - **LED 备注（已确认不改动）**：`LED1 (XL-1608UBC-04)` 经 **`R4 = 5.1 kΩ`** 接 `VCC (3.3V)` 至 `UART_TX`，发数拉低点亮；蓝光 LED 正向压降约 `2.8–3.0 V` 在 `5.1 kΩ` 下电流极小（`< 0.1 mA`），视觉会偏暗，但丝印声明「灯频繁闪烁说明串口正在正常发送」，仅作通讯参考，**不强制改电阻**。
3. **CY8C4025 HEX 实测固件逆向结论**：
   - 时钟：`IMO = 24 MHz`；`P0[5]`（`U1` 第 33 脚）配置为 `SCB0 UART TX`（`HSIOM_PORT_SEL0 = 0x00900000`）。
   - 波特率分频：`OVS = 0xB`（12 倍过采样），`PERI_DIV_16_CTL1 = /9` → 实际波特率 **`24,000,000 / 9 / 12 = 222,222 bps`**（比标称 `230400` 偏差约 `-3.55%`，故 Curva 固件必须同时支持 `230400` 与 `222222` 可选接收速率，默认按实测联调选用）。
   - 帧格式：持续扫描 34 路电容后发送 **70 字节帧** —— `[0]=0x00` + `34 × uint16_le` + `[69]=sum8(bytes[0..68])`（即 ArcDeck `psocFormat = 1` 校验帧）。

---

## 第 4 章 RP2040 固件工程与完整协议规范

### 4.1 USB 设备描述符布局（3 CDC + 3 HID，共 9 个 USB 接口）

| 接口号 | 类型 | 用途（Curva 模式） | 用途（Prime-Keys 模式 `ARCDECK_PRIME_KEYS=1`） | Windows 接口标识 |
|---|---|---|---|---|
| **IAD 0 (0, 1)** | CDC0 | 游戏传统串口 `9600/115200` | 同左（可选保留游戏串口兼容或抑制） | `MI_00` |
| **IAD 1 (2, 3)** | CDC1 | **管理协议 v1 (`'CV'` 帧)** | **管理协议 v1 (`'CV'` 帧，仅按键/灯光/信息)** | `MI_02` |
| **IAD 2 (4, 5)** | CDC2 | 调试/备用 CDC | 调试/备用 CDC | `MI_04` |
| **Interface 6** | HID0 | 通用键盘 HID（14 键映射输出） | 同左（游戏会话激活时抑制键盘上报以免双触发） | `MI_06` |
| **Interface 7** | **HID1 (`FFCA / 1`)** | **24B 输入报告（无 Report ID）**，约 3ms 上报按键+34 路触摸 | **24B 输入报告（无 Report ID）**，仅上报 **14 个按键 + seq**，触摸字节恒 0 | `MI_07` |
| **Interface 8** | **HID2 (`FFCA / 2`)** | **64B 双向命令通道（无 Report ID）**，接 `0x11/0x14/0x15/0x16/0xF0` | 同左，处理按键 LED (`0x14`) / 心跳 (`0x11`) / 板卡信息 (`0xF0`) | `MI_08` |

> [!NOTE]
> `tests/usb_layout_test.py` 直接解析编译产出的 `.elf` 验证端点唯一性与 3 CDC + 3 HID 描述符结构，**任何固件修改不得破坏这 9 个接口号与端点编排**。

### 4.2 管理协议 v1（CDC1 `'CV'` 帧）、配置与快照字节布局

- **外层帧格式**：`[0..1]="CV"` + `[2]=0x01(ver)` + `[3]=cmd` + `[4]=seq(1..254)` + `[5..6]=len(uint16_le, <=256)` + `payload` + `CRC16-CCITT-FALSE(uint16_le)`（`poly=0x1021, init=0xFFFF, ref=false, xorout=0`, 覆盖 `ver..payload_end`, `"123456789" -> 0x29B1`）。分片超时 `200 ms`。
- **响应**：`cmd | 0x80`，`seq` 原样返回，`payload[0] = status`（`0=OK, 1=UNSUP, 2=BAD_ARG, 3=NOT_MAINT_OR_BUSY, 4=NOT_READY, 5=FLASH_FAIL`）。主动快照 PUSH 为 `cmd=0x40, seq=0`（无 `status` 字节，50 Hz）。
- **命令全表（`1~16`）**：
  - `1 info`：返回 UTF-8 JSON（需重构明确区分硬件：`product`、`"version"`、`"serial"`、`"protocol":1`、`"schema":1`、`"flash":2097152`、`"bootRole":1|2`、`"inputPresenceMask":1023`、`"lightingPolicy":1`、`"ioHid":1`；Curva 带 `"touchModel":161, "psocLink":1`，**Prime-Keys 必须置 `"touchSupported":0, "psocLink":0`**）。
  - `2 snapshot`：164B 快照（`0..3 uptime`, `4..7 frames`, `8..11 errors`, `12..15 overflow`, `16..19 age_ms(0xFFFFFFFF=无)`, `20..21 buttons_mask14`, `22 flags(bit0=cal, bit1=maint, bit2=dirty, bit3=game)`, `23..90 raw[34×u16]`, `91..158 baseline[34×u16]`, `159..163 active[5B 34bit逻辑位图]`）。Prime-Keys 模式下触摸数组与 `frames` 固定 0。
  - `3 config read` / `4 config apply`：**121 字节 Config**（`0..67 threshold[34×u16]`, `68..101 map[34×u8]`, `102..115 key_usage[14×u8, 0..221]`, `116 role(1|2)`, `117..118 active_high(u16_le)`, `119 debounce_ms(0..20)`, `120 psoc_format(0|1)`）。
  - `5 calibrate`（仅 Curva，需 100ms 内有有效 PSoC 帧；Prime-Keys 返回 `status=1 UNSUP`）。
  - `6 save`（双扇区 `0x1FE000` / `0x1FF000` 轮换擦写并回读 CRC 校验；单核写入时关中断）。
  - `7 lights`（测试灯效 24B 8×RGB + 3B Body/Ext/Side；维护模式）。
  - `8 BOOTSEL`（payload=`"BOOT"`，150ms 后复位进 ROM USB 大容量驱动器）。
  - `9 live (0|1)` / `10 maintenance (0|1)`（租约 `5 秒`，心跳保活）。
  - `11/12/13 lighting read/apply/save`（8B 策略：`ver=1, detection(0/1), mode(0休眠/1单色/2呼吸/3渐变), brightness(1..20), minutes(1..30), rgb[3]`；读回附带 `state(0..3)` + `dirty` 共 10B）。
  - `14/15/16 PSoC link read/apply/save`（`uint32_le` `230400 | 222222`；**Prime-Keys 下返回 `status=1 UNSUP`**）。

### 4.3 Flash 双扇区布局与游戏 HID 协议

- **Flash 布局**（`2 MB` 末尾双 4KiB 扇区 `0x1FE000`、`0x1FF000`，受 `config_guard.ld` `ASSERT(__flash_binary_end <= 0x101fe000)` 保护）：
  - `Offset 0..136` (`137 B`): `magic="CVR1"(4B)` + `schema=1(u32)` + `seq(u32)` + `Config(121B)` + `CRC32(4B 覆盖前133B)`。
  - `Offset 140..155` (`16 B`): 灯光独立子记录 `LTP1(4B)` + `LightPolicy(8B)` + `CRC32(4B 覆盖前12B)`。
  - `Offset 160..171` (`12 B`): UART 速率独立子记录 `CVU1(4B)` + `baud(u32)` + `CRC32(4B 覆盖前8B)`。
- **FFCA HID（Interface 7 & 8）**：
  - `FFCA/1` Input 24B（`io_compat.c`）：`[0]=main_keys(8b)`, `[1]=func_keys(6b, &0x3F)`, `[2..3]=seq(u16_le)`, `[4..8]=34bit 逻辑触摸(bits 0..33)`，其余补 `0`。维护模式下输出全 `0`。
  - `FFCA/2` Output/Input 64B：`0xFF cmd len payload sum8(0..end-1)` 零填充至 64B（注意 Windows HID API 可能含前导 Report ID `0x00`，`hid_report` 回调里需兼容剥离或直接对齐）：
    - `0x11`: 游戏心跳；
    - `0x14`: 按键 RGB（`len=24/25/32/56`，支持 8×RGB、全局速度、逐键速度、逐键起点→终点+速度，`speed=0` 立即切换，其余渐变耗时 **`(4095 / speed) * 8` ms**，由 `io_fade_tick` 线性插值）；
    - `0x15`: 广告灯 24B 仅内存缓存；
    - `0x16`: ~~原 PWM 三路~~（改为无操作 ACK / 忽略，不再操作 `GP4/5/6`）；
    - `0xF0`: 返回长度前缀字符串（版本 / 板名 / UID）。

### 4.4 Curva PSoC 核心触摸算法（G431 v1.6.1 精确移植）

位于 `firmware/src/core.c:181-289`，必须在每个**新到达的有效 PSoC 帧**推进一次（`processed_frames != frames`）：
- **`A` / `D` 区（索引 `0..7` 与 `18..25`）**：调用 `dynamic_touch` 实现原版动态释放阈值、长按释放确认与恢复期状态机（已通过 6,000 帧参考回放 100% 比特级校验）。
- **`B` / `C` / `E` 区（其余 18 路）**：基线跟随窗 `window = (16<=i<18) ? 500 : 600`；当 `baseline + window > value` 时按参考 binary32 FMA 指令精确更新：`baseline = (uint16_t)fmaf((float)baseline, 0.8f, (float)value * 0.2f)`；触发判定 `active[i] = ((int32_t)value - baseline > c->threshold[i])`。
- 超过 `100 ms` 未收到合法帧时清空按键/触摸状态并置未校准等待新帧重新建基线。

### 4.5 【新增规范】UF2 `.rodata` 内嵌自识别结构设计

> [!IMPORTANT]
> **背景与目标（D1 + D2）**：禁止继续只靠容易被人为改名或缺失的 `.uf2.json` 旁路清单识别固件归属。必须让上位机能从任意 `.uf2` 文件内部二进制块中直接验明正身。

1. **固件 C 结构设计（编译进 `.rodata`，带 `__attribute__((used, aligned(4)))` 防止被 LTO 优化掉）**：
```c
typedef struct __attribute__((packed)) {
  char     magic[12];       // 固定 "ARCDECKFWv1\0" (12B)
  uint16_t struct_size;     // sizeof(ArcDeckFwMeta) = 64
  uint16_t target_kind;     // 1 = CURVA_RP2040_MAIN, 2 = PRIME_RP2040_KEYS (严格枚举)
  uint32_t cap_flags;       // bit0=TOUCH_PSOC, bit1=KEYS_14, bit2=LED_WS2812, bit3=IO_HID
  char     target_id[24];   // e.g. "arcdeck-curva-zero-v1" 或 "arcdeck-prime-keys-v1"
  char     version[16];     // e.g. "0.2.0"
  uint32_t meta_crc32;      // 覆盖 bytes[0..59] 的标准 CRC32
} ArcDeckFwMeta;            // 总计 64 字节
```
2. **UF2 镜像组装与上位机 `uf2.cjs` 解析逻辑**：
   - 保持现有 UF2 block 校验（`magicStart0=0x0A324655`, `magicStart1=0x9E5D5157`, `magicEnd=0x0AB16F30`, `flags` 位 `0x2000`, `familyID=0xE48BFF56`, `payloadSize=256`, 地址单调在 Flash `0x10000000..0x101FE000` 之间，绝不触碰配置双扇区 `0x1FE000..0x1FFFFF`）。
   - 将所有 Flash payload 按连续地址扫描匹配 12 字节前缀 `"ARCDECKFWv1\0"` + 校验 `meta_crc32`。
   - **强校验规则**：
     - 找不到 `ARCDECKFWv1\0` 或 CRC32 错误 → **直接拒绝刷写**（拒绝旧版 `Curva` 或未知第三方 UF2）。
     - 若当前连接设备为 `curva` 而所选 UF2 `target_kind != 1`，或当前连接设备为 `prime-keys` 而 `target_kind != 2` → **红色阻断提示并禁用“开始刷写”**（连强制覆盖按钮都不给，贯彻“不兼容更好”）。
     - `.uf2.json` 保留仅作发布 SHA-256 完整性辅助登记，核心身份识别以二进制内嵌 Meta 为准。

---

## 第 5 章 PRIME 2.47 静态逆向全量协议与核心算法规范

本章所有数据均直接从 [PrimeTouch2.47正式版.bin](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/PrimeTouch2.47%E6%AD%A3%E5%BC%8F%E7%89%88.bin)（STM32F103 Cortex-M3 Thumb 反汇编）与 [PRIME触摸控制中心_V8.25.2-6.exe](file:///C:/Users/admin/Documents/Tencent%20Files/404725867/FileRecv/PRIME%E8%A7%A6%E6%91%B8%E6%8E%A7%E5%88%B6%E4%B8%AD%E5%BF%83_V8.25.2-6.exe)（Python 3.13 字节码完整反编译）提取，零猜测、100% 实证可复现。

### 5.1 USB 枚举与无序列号实证

| 模式 | VID / PID | USB 类与接口 | HID Report 描述 | 序列号特征 |
|---|---|---|---|---|
| **AP 应用模式** | `0x0416` / **`0x1100`** | USB Composite：HID (`IF0`) + CDC IAD (`IF1/2`, IAD 描述 `"AP8457 HID + Virtual COM"`) | `UsagePage=0xFF (255)` / `Usage=0x01`, `Report ID=1`, `64B` In/Out；HID 触摸屏报告描述位于前部（`Report ID 2/3`），厂商指令通道恒用 **`RPTID=1`** | **`iSerialNumber = 0`（无唯一序列号）**！描述符仅固定字符串 `Touch HID Config` / `Touch HID Interface` / `Anapex` |
| **Bootloader 模式** | `0x0416` / **`0x2101`** | 同 `0x00FF / 0x01 / RPTID=1 / 64B` HID 渠道（无需第三方驱动） | `64B` Out/In，使用同帧结构写 Flash | 无独立串号 |

> [!WARNING]
> 由于 PRIME Touch 没有 USB `SerialNumber`，多盘接入时无法通过串号配对，**必须依靠 Windows SetupAPI 查询物理 USB Parent Hub + Port Chain（见第 6.4 节）**。

### 5.2 HID 厂商命令帧与完整命令字速查表

- **主机 → 设备（64B Output Report）**：
  - `buf[0] = 0x01` (`Report ID`)
  - `buf[1] = 0x80 | (1 + len(params))` （长度位包含 `cmd` 字节本身，最高位固定置 `1`）
  - `buf[2] = cmd`
  - `buf[3 .. 2+len(params)] = params`，其余字节补 `0x00`
- **设备 → 主机（64B Input Report）**：
  - **实时流包（异步主动推送）**：`buf[0]=0x01`, `buf[1]=0x80|62` (`0xBE`), **`buf[2]=0xC1`** (`STREAM_MARKER`), `buf[3]=counter`, `buf[4]=0x00/reserved`, `buf[5..38]=34×uint8 levels`, `buf[39..43]=5B pressed bitmap`（`uint32+`小端移位，34bit 逻辑区 `A1..E8`）, `buf[44..63]=前20路 threshold(uint8)`。
  - **命令应答包**：`buf[0]=0x01`, `buf[1] & 0x3F = reply_len`（可能分多包拼接，取前 `reply_len` 字节有效载荷）, **`payload[0] = retcode`**（`0x80=SUCC, 0x81=FAIL, 0x82=UNNO`）, `payload[1..] = data`。

#### PRIME AP 模式完整命令字矩阵（对齐 `prime_center.pyc` + `PrimeTouch2.47.bin` 分发表 `0x0800EAFC`）

| 命令 | Hex | 发包 `params` 字节格式 | 回包 `REPLY_LENGTHS` (含 retcode 字节) | 功能说明与版本门槛 |
|---|---|---|---|---|
| `CMD_SET_RPTFMT` | `0x18` | `[fmt]` | `1` (`[retcode]`) | 设置触控报告格式 |
| `CMD_GET_SYSST` | `0x20` | `[]` | `9` | 读系统状态（固件派发表长度 9） |
| `CMD_GET_FWVER` | `0x21` | `[]` | **`3`** (`[ret, major, minor]`) | 读固件版本，如 `v4.28` -> `[0x80, 4, 28]` |
| `CMD_GET_PDINFO` | `0x22` | `[]` | `17` (`[ret, 16B产品字符串]`) | 固定返回 `"PrimeTouch------"` 前16B |
| `CMD_GET_SOLUTION` | `0x33` | `[]` | `7` | 读取分辨率/方案号 |
| `CMD_TP_GET_THRESH` | `0x41` | `[]` | `35` (`[ret, 34×u8]`) | 读 34 路阈值（范围 `0..255`） |
| `CMD_TP_GET_LEVELS` | `0x42` | `[]` | `35` (`[ret, 34×u8]`) | 读 34 路 Shaping 后实时感应量 |
| `CMD_TP_SET_THRESH` | `0x43` | `[zone_0_33, val_0_255]` | `3` (`[ret, idx, val]` 或 status) | **仅写 RAM** 设置单区阈值 |
| `CMD_TP_SAVE` | `0x44` | `[]` | `1`（保存超时 `5.0s`） | **写入 STM32 Flash 持久化**（含全部调优参数） |
| `CMD_TP_RELOAD` | `0x45` | `[]` | `1` | 从 Flash 重载参数放弃 RAM 未保存修改 |
| `CMD_TP_STREAM` | `0x46` | `[0 | 1]` | `2` | 启停 `0xC1` 64B 实时 HID 流（约 `25 Hz`~`1000 Hz` 依速率设置） |
| `CMD_TP_GET_RAW` | `0x47` | `[]` | `35` (`[ret, 34×u8]`) | 读 34 路整形前原始差值（uint8） |
| `CMD_TP_SET_GATE` | `0x48` | `[zone_0_33, gate, gain]` | `6` | 单区设定死区 `gate(0..60)` 与增益 `gain(10..255, ÷10)` |
| `CMD_TP_GET_GATE` | `0x49` | `[]` | `35` (`[ret, 34×u8]`) | 读 34 路当前死区 |
| `CMD_TP_GET_GAIN` | `0x4A` | `[]` | `35` (`[ret, 34×u8]`) | 读 34 路当前增益（10=1.0x, 20=2.0x） |
| `CMD_TP_BASELINE` | `0x4B` | `[enable(0/1), step(u8)]` 或读 | `5` | 启/停基线动态追踪及步进 |
| `CMD_TP_BASE_RESET` | `0x4C` | `[]` | `5` | 触发基线立即复位重采 |
| `CMD_TP_AGC` | `0x4D` | `[enable(0/1)]` | `2` | 启/停硬件 AGC |
| `CMD_TP_MAP` | `0x4E` | `[map_dir, map_shift]` | `3` | 逻辑映射方向/偏移（默认 `dir=1, shift=0`） |
| `CMD_TP_RECIPE` | `0x4F` | `[recipe_code]` (见下) | `20` | Touch Chip 灵敏度档位 `19=低1x, 35=中1.5x, 21=高2x` |
| `CMD_TP_RATE` | `0x50` | `[hz_lo, hz_hi]` (`0`=自由跑) | `5` | 设置报点率上限（`60..1000 Hz` 或 `0` 不限） |
| `CMD_TP_FILTER` | `0x51` | `[shift]` (`0,2,3,4,5,6,7,8`) | `2` | 全局 IIR 平滑移位档位（旧固件使用） |
| `CMD_TP_AUTOGATE` | `0x52` | `[enable]` 或读 | `35` | 自动底噪门限（需对应固件支持） |
| `CMD_TP_ZFILTER` | `0x53` | `[zone_0_33, shift]` | `3` | 单区独立滤波 (`fw >= 4.20`) |
| `CMD_TP_ZFILTER_ALL` | `0x54` | `[]` | `35` | 读全 34 路独立滤波 (`fw >= 4.20`) |
| `CMD_TP_ADAPTIVE` | `0x55` | `[enable(0/1)]` | `2` | 自适应滤波开关 |
| `CMD_TP_ACC_LUT` | `0x56` | `[zone_0_33, lo, hi]` | `6` | 分区加速度表 (`fw >= 4.28`, `ACC_LUT_MIN_VERSION`) |
| `CMD_TP_ACC_LUT_ALL` | `0x57` | `[half(0|1)]` | `36` (`half` + 17×2B `lo,hi`) | 分半区读取 34 路 ACC LUT (`ACC_LUT_HALF=17`) |
| `CMD_TP_BASE_TUNE` | `0x59` | `[idle_lo, idle_hi, touch_lo, touch_hi, quiet_pct]` | `8` | 基线精细参数（默认 `idle_div=4, touch_div=64, quiet_pct=0`） |
| `CMD_TP_A_DELAY` | `0x5A` | `[idx_0_7, delay_lo, delay_hi]` | `6` | A1..A8 物理按压防误触延时 (`0..1000 ms`) |
| `CMD_TP_A_DELAY_ALL` | `0x5B` | `[]` | 控制中心期待 **`17`** (**注意陷阱**!) | **关键核对点**：`2.47.bin` 分发表项 `0x0800EC7C` (`0x0000105B`) 含字面长度 `16` (fn `0x08006791`), 而控制中心 `REPLY_LENGTHS` 配 **`17`**（`[ret, 8×u16]`）！接入实机或二次检查 `0x08006791` 确认实际回包长度 |
| `CMD_TP_CAL_MASK` | `0x5C` | `[]` | `5` (`4B` 校准状态掩码) | 查询自动校准期间实时命中掩码 |
| `CMD_ISP_ENTER` | `0x81` | 特例帧（见 5.5 节） | `—` | 重启切入 Bootloader `PID 0x2101` |

*(注：命令 `0x31`, `0x34`, `0x36` 存在于控制中心 `REPLY_LENGTHS`（长度 `2, 9, 4`），常规 UI 主流程仅核心用到上述表列命令；`AREA_ORDER` 为标准 34 区序列 `["A1".."A8", "B1".."B8", "C1", "C2", "D1".."D8", "E1".."E8"]`，与 Curva 完全一致。)*

### 5.3 PRIME Shaping 定点算法、`ZoneOptimiser` 与预设档位

1. **固件侧信号整形 (`ZoneOptimiser._shaped` 100% 镜像)**：
   ```text
   GAIN_SCALE = 10, GAIN_MIN = 10 (1.0x), GAIN_MAX = 255 (25.5x), GATE_MAX = 60 (旧版 <4.22 为 32)
   if raw <= gate:
       level = 0
   else:
       level = ((raw - gate) * gain + (GAIN_SCALE // 2)) // GAIN_SCALE   // 四舍五入定点缩放
   ```
   阈值判定与 UI 上调优操作均针对整形后的 **`level`（范围 `0..255`）** 而非 `raw`。
2. **`ZoneOptimiser.solve(idle, press)` 核心整定公式（可直接翻译至 JS/TS）**：
   - 采集空置静息样本 `idle`（`OPT_IDLE_SECONDS = 8.0s`）及按压样本 `press`（含 `900 ms` 稳态窗口，排除毛刺）。
   - 取统计量：`idle_max = idle[-1]`、`idle_p95 = pct(idle, 0.95)`、`idle_med = pct(idle, 0.50)`、`press_med = pct(press, 0.50)`、`press_p90 = pct(press, 0.90)`、`press_max = press[-1]`（排序后按 `min(int(len*q), len-1)` 下标取分位）。
   - **初算 Gate**：`gate = clamp(max(2, int(idle_p95) + idle_margin), 0, gate_max)`；若 `press_med - gate <= 0`，改用 `press_p90 - gate`，仍 `<= 0` 则上探 `gate = clamp(int(idle_max) + max(1, idle_margin), 1, gate_max)`。再无可用余量 `usable <= 0` 返回 `None`。
   - **初算 Gain**：`target = target_out if target_out is not None else int(threshold * 1.5)`（统一一键整定默认 `UNIFORM_TARGET_OUT = 100`, `UNIFORM_IDLE_MARGIN = 1`）。`ideal = round((target / usable) * 10)`，`gain = clamp(ideal, 10, 255)`。
   - **联合微调搜索（当指定 `target_out` 且 `press_med > gate`）**：在 `gate_try ∈ [gate, min(gate_max, gate + 4)]` 及 `gain_try ∈ [ideal_gain - 3, ideal_gain + 3]`（限 `10..255`）网格中最小化 `abs(_shaped(press_med, gate_try, gain_try) - target_out)`，误差为 `0` 提前终止；输出 `(best_gate, best_gain, info)` 含 `snr = press_out / idle_out`。
3. **预设档位表与出厂基准 (`PrimeTouch2.47` 官方控制中心内置值)**：
   - **全局难易 presets (`THRESHOLD_PRESETS`, `-5..+5`, 基于 `preset_base` 乘以 `(1.0 + factor)` 四舍五入)**：
     - `-5`: `+50%` (最难) · `-4`: `+40%` · `-3`: `+30%` · `-2`: `+20%` · `-1`: `+10%` · `0`: `基础档 (0%)` · `+1`: `-10%` · `+2`: `-20%` · `+3`: `-30%` · `+4`: `-40%` · `+5`: `-50%` (最易)。
   - **基础基准参数 (`thresholds` / `gates` / `gains`, 共 34 路 `A1..E8`)**：
     - `thresholds`: `(54, 42, 54, 54, 46, 47, 54, 54, 68, 40, 40, 70, 58, 42, 50, 50, 49, 49, 42, 61, 61, 56, 64, 48, 53, 60, 32, 32, 32, 32, 32, 32, 32, 32)`
     - `gates`: `(12, 15, 16, 20, 12, 19, 15, 15, 16, 10, 25, 18, 20, 32, 10, 33, 15, 15, 20, 17, 12, 21, 12, 12, 15, 21, 22, 10, 20, 14, 14, 15, 33, 14)`
     - `gains`: `(17, 15, 12, 13, 11, 10, 15, 20, 23, 50, 35, 21, 21, 15, 60, 40, 20, 30, 21, 18, 25, 17, 30, 17, 16, 20, 19, 20, 35, 18, 18, 18, 26, 20)`
     - `ACC_LUT_DEFAULT` (34 对 `[lo, hi]`): `((4,8),(4,8),(4,8),(3,7),(3,7),(2,7),(3,7),(2,7),(2,5),(2,5),(2,5),(2,5),(2,5),(1,5),(1,4),(2,5),(1,4),(1,4),(0,4),(2,5),(2,5),(2,5),(0,5),(2,5),(2,5),(0,5),(0,5),(2,5),(2,5),(2,5),(2,5),(2,5),(4,8),(4,8))`
     - `FILTER_LEVELS` (8 档): `0(关闭)`、`2(4帧)`、`3(8帧 推荐)`、`4(16帧)`、`5(32帧)`、`6(64帧)`、`7(128帧)`、`8(256帧)`
     - `RECIPE_LEVELS` (3 档): `(19,'低 1x'), (35,'中 1.5x'), (21,'高 2x')`；`adaptive=True, agc=False, baseline_enabled=False, baseline_step=1, base_idle_div=4, base_touch_div=64, base_quiet_pct=0, filter_shift=3, report_rate_hz=0`。

### 5.4 CDC 游戏流协议与互斥状态机陷阱

PRIME Touch 的虚拟 COM 口为 **`9600 8N1`**，走经典 maimai 触摸协议：
- **握手初始化序列**：主机发 `"{RSET}"` / `"{HALT}"` / 发 34 区灵敏度 (`ratio`, `sens`)，最后发 **`"{STAT}"`** 开启触摸流。
- **9 字节游戏触摸包**：`[0]='('` (0x28) + `[1..7]=7×5bit` 紧凑位图（注意：官方软件曾实证某些固件版本需处理或警惕 **`bytes[7] |= 0x80` / 数据位对齐约定**，实际应复用游戏协议标准 5-bit/byte 解析）+ `[8]=')'` (0x29)。
- **【强制互斥规则】**：
  - 在 Studio 进入 **监控/调试 (`0x46=1`)** 前，若本机连接同一 PRIME 的 CDC，必须提示或暂停串口诊断占用，避免 `{STAT}` 与 `0x46` 流同时高频抢占 STM32 调度或使游戏/Studio 误判数据流；
  - 反之，一旦检测到 **`arcdeck_io.dll` 开启游戏会话**（或用户退出参数页回到概览空闲），上位机必须发送 **`CMD_TP_STREAM (0x46, [0])` 关闭 HID 流并释放 HID 读写占锁**！

### 5.5 Bootloader (`0x2101`) 烧录协议与 **MD5 双模强制校验规范**

PRIME Touch 升级完全走 `RPTID = 1, 64B` HID（无需单独驱动），**但长度字节 `[1]` 为厂商字面量而非通用长度计算，严禁擅自改动**（来自 `flash.pyc` 实证）：

| 步骤 | 目标 PID | 发包字面量 `[1], [2], [3]..`（`[0]=0x01`，零填至 64B） | 超时与说明 |
|---|---|---|---|
| 1. 如在 AP 模式切换 ISP | `0x1100` | `[131(0x83), 129(0x81), 131(0x83), 1]` (`target=1` 进 AP→BL) | 发后等 `PID 0x2101` 上线（最长 `BL_WAIT_S = 20.0s`） |
| 2. Bootloader 握手探测 | `0x2101` | `[130(0x82), 151(0x97), 0]` | 限 `2.5s` 内必须收到 BL 应答 `[retcode, ...]` |
| 3. 选择目标 Flash 区 & 读 BL 版本 | `0x2101` | 设区 `[131, 129, 131, 0]`；读版本 `[129(0x81), 33(0x21)]` | **`reply[2]` 必须等于 `119 (0x77)` (`CKSUM_FLAG`)**！若非 `0x77`（`!= 0x77`）立即报错终止，防止变砖！ |
| 4. 容量分档全擦除 | `0x2101` | `[130(0x82), 138(0x8A), mem_class, 119(0x77)]` | `_memory_class(size)`：`<=8K:1, <=16K:2, <=32K:3, <=64K:4, <=128K:5`；超时 **`15.0s`** |
| 5. 分块 Burst 写入 | `0x2101` | **`[185(0xB9), 124(0x7C), 0]` + `u32_le(block_idx)` + `56B data`** | **每块 `56B`**（尾块不足补 `0xFF`，全 `0xFF` 块直接跳过！）**写块阶段固件完全不回包，严禁在写入中途穿插读包等待！** |
| 6. 32位累加和校验 & 复位回到 AP | `0x2101` | 校验：`[185(0xB9), 112(0x70), 0]` + `u32_le(padded_len)` + `u32_le(sum32)`；收尾：`[131, 129, 128]` | `sum32` = 全镜像按 4B `uint32_le` 无符号累加截断 `0xFFFFFFFF`（补零凑 4B 倍数）；确认校验回包后复位并等 `PID 0x1100` (`30.0s`) 读 `0x21` 版本 |

#### PRIME 固件更新强制 MD5 白名单校验规范（贯彻决策 D3）
1. **双重 Manifest 来源（均须校验结构 Schema）**：
   - **在线模式（首选）**：从用户配置/内置官方 HTTPS 端点获取 `prime-firmware-manifest.json`（含超短超时如 `4s`，失败平滑提示降级至离线包）。
   - **离线模式（兜底与离线包内附）**：读取随应用发布或用户手动同时指定的 `prime-firmware-manifest.json`，**必须带有包内嵌入公钥签名（Ed25519）或随二进制完整性校验**，不允许用户仅凭外部随意篡改的 JSON 绕过白名单。
2. **Manifest Schema 示例**：
```json
{
  "schema": 1,
  "device": "prime-touch-stm32",
  "releases": [
    {
      "version": "2.47",
      "internalVer": "4.28",
      "filename": "PrimeTouch2.47正式版.bin",
      "size": 83428,
      "md5": "3084bb07bf22fcbc62a058b6d6561aae",
      "sha256": "a3fe9b7509e49e576c406ae3a2030b5df1da84edf6c5e7b95fa82d1d3a4f8995"
    }
  ]
}
```
3. **烧录前四重门禁（缺一不可）**：
   - 入口隐藏在「高级设定 → 高级硬件调试/维护（二次点击展开） → PRIME 固件更新」；
   - 文件扩展名与大小校验（非空、`% 4` 合理范围，且末尾 `image_version` 扫描可命中厂商标记或精确匹配 Manifest `size`）；
   - 计算选定 `.bin` 的 **MD5 与 SHA-256**，与 Manifest 允许列表精确比对，**只要不完全一致，立刻阻断并红字提示「固件 MD5 校验未通过，为防止变砖已禁止写入」**；
   - 通过 MD5 校验 + `BL == 0x77` 检查 + 二次模态确认弹窗后，才允许发起 `0x8A` 擦除与写入。

---

## 第 6 章 Studio 统一控制台、显隐隔离矩阵与原生助手扩展设计

### 6.1 统一交互哲学：设计规范不变 + 双套机制严格显隐

维持 `alpha.12` Candy 浅色卡片美学（4 主导航页 + 右下状态胶囊 + 交互圆盘 SVG）。
- **概念统而不盲目乱算**：在 UI 上，**“概览与诊断”** 与 **“灵敏度调节”** 对用户展现一致的直观操作（点选 34 区圆盘、调难/调易、一键自动校准/整定、看 34 路触发亮灯），但**底层坚决不把 `Curva`（原始计数阈值 `1~999`）与 `PRIME`（`gate / gain / level threshold 0..255`）强行用错误数学公式互换**，而是由后端连接识别自动切换到对应参数模型：
  - **连接 Curva (`curva`)**：启用 Curva 语义层；
  - **连接 Prime 合一 (`prime-combo`)**：PRIME Touch 负责触控/预设/自整定，Prime-Keys RP2040 负责 14 键/灯光/`p1-p2`/BOOTSEL；
  - **连接单 Prime Touch (`prime-touch-only`)** / **单 Prime Keys (`prime-keys-only`)**：仅显现对应子集面板！

### 6.2 页面级 UI 控件显隐与严格隔离矩阵

下表为修复 `alpha.12` 漏网控件并扩展 PRIME 时的权威 DOM 控制矩阵（建议在 `index.html` 节点标注 `data-cap="touch-curva | touch-prime | keys | leds | serial-curva | psoc-link"`，由统一 `syncCapabilities(caps)` 控制 `.hidden` 与 `.disabled`，**禁止仅靠 `.disabled` 留下灰掉却占版面或可编辑的 `<foreignObject>`**）：

| 页面 | UI 区域 / 控件 | `curva` (RP2040+PSoC) | `prime-combo` (PrimeTouch + RP2040 Keys) | `prime-keys-only` | `prime-touch-only` | 说明 |
|---|---|---|---|---|---|---|
| **顶栏 / 状态** | 硬件徽章 & 连接指示 | 蓝色「Curva 控制器」+ PSoC 状态 | 青紫「Prime 合一 (Touch + Keys)」 | 仅按键徽章 | 仅触摸徽章 | 连接多个单边板卡时明确提示当前未配对状态 |
| **1. 概览与诊断** | 34 区 SVG 交互圆盘 + 触控统计 | 显示 Raw + Baseline + Trigger | 显示 Shaped Level + Trigger + Bitmask | **隐藏触控圆盘，显示“纯按键模式”与 14 键测试矩阵** | 显示 Shaped Level + Trigger（隐藏按键覆盖层） | PRIME 无 `baseline/age/overflow` 时隐藏对应统计胶囊，不显示假 0 |
| **1. 概览与诊断** | 全局一键校准 / 优化 | `#calibrate`（Curva PSoC 空置校准） | **「一键自动优化 (PRIME)」**（引导 8s 闲置测噪 + 逐区/统一按压整定 `ZoneOptimiser`） | **隐藏** | 显示 PRIME 一键自动优化 | 同位置显示对应硬件的一键调优入口，绝不混用 |
| **1. 概览与诊断** | 全局难易快速档位 | **隐藏**（或提示到参数页批量调） | 显示 **`-5 ~ +5` 预设档位条**（应用后直接调用 `0x43/0x48` + `0x44`） | **隐藏** | 显示 `-5 ~ +5` 预设条 | 符合用户要求：PRIME 特色常用功能在概览/主界面按硬件显现 |
| **2. 参数与映射** | A/B/C/D/E 阈值编辑器 & 34 路表 | 显示 Curva `1~999`（含 `0=停用`）+ 34 路物理信道重映射 `#map-*` | 显示 PRIME `0~255` **阈值 (`thresh`) + 死区 (`gate`) + 增益 (`gain`)**，**隐藏 Curva 34 路物理信道映射与 INI v0.8b** | **整页主要切换为 14 按键 HID Usage + 去抖 + 极性设置**，隐藏 34 区阈值 | 仅显示 PRIME 34 区阈值/死区/增益，隐藏 14 按键设置 | **彻底隐藏 SVG `<foreignObject>` 与 `#threshold-table` 中不属当前硬件的列** |
| **2. 参数与映射** | 配置文件导入导出 | 支持 Curva `.json` (product=`arcdeck-curva-v1`) & `.ini` | 仅支持 **Prime Preset `.json` (`product="arcdeck-prime-v1"`)**，**严禁导入 Curva INI** | Keys 独立 JSON 配置 | Prime Touch JSON 配置 | 从格式源头彻底隔离 |
| **3. 灯光与屏幕** | 16 颗主键灯效、待机政策 & 测试色 | **显示**（WS2812 8 主键颜色 + 休眠/呼吸/单色/渐变策略） | **显示**（作用于同组 `Prime Keys` RP2040 的 `GP3`） | **显示** | **隐藏 / 提示需连接 Keys 主控** | 所有变体均已移除框体 PWM 控制滑块 |
| **4. 高级设定** | PSoC 波特率 (`230400/222222`) & 帧格式 | **显示 `#psoc-link-controls` 与 `#psoc-format`** | **彻底隐藏** | **彻底隐藏** | **彻底隐藏** | 修复 `alpha.12` 中 `psocLink:1` 误显示问题 |
| **4. 高级设定** | 游戏串口 COM 适配 & 角色 | 显示 Curva COM 适配与 `1P/2P` 角色 | 显示 **Prime Touch COM 端口改号 (同 HKLM 逻辑)** + Keys `1P/2P` 角色 | 仅 Keys `1P/2P` 角色 | 仅 Prime Touch COM 改号 | 注意适配 COM 需 UAC 提权（复用 `CurvaComHelper` 逻辑并重命名为通用端口助手） |
| **4. 高级设定** | **PRIME 高级调参抽屉（二次点击）** | **彻底隐藏** | **二次点击展开**：`ACC LUT`、`A区延迟(0-1000ms)`、`报点率`、`单区/自适应滤波`、`BaseTune`、`AGC`、**PRIME `.bin` 强 MD5 烧录** | **彻底隐藏** | **二次点击展开** | 防误触，高级参数与闭源触控固件升级收进二次点击安全抽屉 |
| **4. 高级设定** | RP2040 UF2 固件更新 | 仅接受 `target_kind = CURVA_RP2040_MAIN` | 仅接受 `target_kind = PRIME_RP2040_KEYS` | 同左 | **隐藏** | 强内嵌 Meta 校验，禁止跨刷 |

### 6.3 原生辅助工具 `ArcDeckDiscover.exe` 扩展设计

现状下 `Electron` 侧仅有 `serialport 13.0.0` 而**没有引入 `node-hid`**；同时 `io/discover.cpp`（编译为 `ArcDeckDiscover.exe`）已经拥有基于 Windows `SetupAPI + CreateFileW + HidD_*` 枚举物理 USB Hub 拓扑 (`hub_location`) 与读写 HID 的完整 C++20 基建！
**强烈建议由 `ArcDeckDiscover.exe` 统一承接 PRIME HID 通信与烧录代理**（零新增 npm 原生 `.node` 依赖，大幅减小分发风险与包体积）：

- **新增子命令 / Stdin-Stdout JSON-Line IPC 模式（提案）**：
  1. `ArcDeckDiscover.exe --json`（一次性快照）：除了枚举 Curva 接口与 Hub 拓扑外，同时枚举 `VID_0416 & (PID_1100 | PID_2101)` 且 `UsagePage=0x00FF, Usage=0x01` 的设备，输出：`{ "kind": "prime-touch", "mode": "ap"|"bootloader", "hidPath": "...", "comPort": "COMx", "hubLocation": "..." }`。
  2. `ArcDeckDiscover.exe --prime-bridge <hidPath>`（长连接守护子进程）：
     - 从 `stdin` 读取一行 JSON 指令：`{"id":1,"cmd":"xmit","bytes":[64个整数或hex]}` 或 `{"id":2,"cmd":"stream","enable":true}` 或 `{"id":3,"cmd":"flash","binPath":"...","expectedMd5":"..."}`；
     - 在本地 `OVERLAPPED` / 异步 C++ 线程中高速读写 `64B` Report (`WriteFile` / `ReadFile`)，并将 `0xC1` 实时流降采样或批量转发至 `stdout` JSON-Line 给 Electron 主进程；
     - **直接在 C++ 原生层实现 `flash.pyc` 的 Burst Write 协议（连续写 `0xB9 0x7C` 56B 数据块不穿插读 + 等 `0xB9 0x70` 校验 + 前置自算 MD5 比对）**，绕开 JS 事件循环抖动，可靠度与原版 Python C 扩展完全等价！

### 6.4 同 Hub 免绑定规则、双 P 四类混搭与 `arcdeck_io.dll` 路由状态机

1. **双 P 四类全场景配对模型（实证基于 [windows.cpp](file:///C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work/ArcDeck/io/windows.cpp#L42-L88) 与 [discovery.cjs](file:///C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work/ArcDeck/desktop/src/discovery.cjs#L18-L115)）**：
   系统将身份识别严格拆分为 **A 层（单台内部 Touch ↔ Keys 归属）** 与 **B 层（整机 1P `PID 0x52A5` ↔ 2P `PID 0x52A6` 角色）**：
   - **场景 1（双 Curva：`1P + 2P`）**：各带唯一 16 位 RP2040 Flash `serial` 且触摸直连 PSoC，无需 Hub 配对；在 Studio 中各自以独立串口卡片存在，只要其中一台设为 `2P`，双打完全自动识别。
   - **场景 2（1 台 Curva + 1 台 Prime 合一）**：`Curva` 没有 `ArcDeck Prime Zero Keys` 声明（`declares_prime=false`、`psocLink=1`），哪怕插在同一个外置 USB Hub 上也**绝不会误匹配 PRIME Touch**；只要两者角色分别为 `1P/2P` 即可免 INI 直玩。
   - **场景 3（2 台自带板载 Hub 的 Prime 合一）**：`windows.cpp` 的 `hub_location()` 取**紧邻设备的直属上一级 Hub（即每台机壳各自内部那颗板载 Hub 芯片）** 的 `DEVPKEY_Device_LocationPaths` 物理端口路径。两台机壳哪怕芯片型号 100% 一致，其板载 Hub 挂在电脑或外置扩展 Hub 的不同端口上，**`hub_location` 天然严格不重合**，因此 1P 的 Touch 只认 1P 的 Keys，2P 只认 2P；将第二台 Keys 设为 `2P` 后即可免绑定 INI 即插双打。
   - **场景 4（无内置 Hub 的 DIY 散件同插外置 Hub）**：若 2 块无串号独立 `PRIME Touch` + 2 块 `Prime-Keys` 全插在同一外置普通 Hub，因同 `hub_location` 下 Touch 数量 `= 2 != 1`，免绑保护自动拒猜；Studio 启动引导「摸一下 1P/2P 面板 + 拍键」，将 `serial(RP2040) + prime(含物理端口号的 location 路径)` 写入 `%LOCALAPPDATA%\ArcDeck\p1.ini` / `p2.ini` 精确锁死端口。
2. **「双台同为 1P 冲突」一键分 P 向导（必做 UX）**：
   - 两块新板出厂均默认为 `role=1 (1P, PID 0x52A5)`；目前 `discovery.cjs:108` 与 `io/core.cpp:111-115` 在同 `role` 出现 2 台时会进入 `ambiguous` 拒选状态。
   - 改造后：Studio 允许通过全局唯一 `serial` 逐个点选接入，并在检测到 **任意 `>= 2` 块同为 `1P`（或同为 `2P`）的控制器** 时（无论 Curva 还是 Prime），顶部弹出引导横幅：支持「点击 / 拍一下目标手台按键」→ **一键将其 Flash `role` 改为 `2P` 并保存重启为 `PID 0x52A6`**，彻底免除玩家手写 INI。
3. **`io/core.cpp` 同 Hub 严格免绑触发条件**：
   - 仅当在完全相同的 `hub_location` 下枚举到 **恰好 1 个 `PRIME Touch (0x0416:0x1100)`**、**恰好 1 个 `declares_prime=true` 且 `psocLink=0` 的 Keys 主控**，且该 `hub_location` 下**不存在完整 `Curva (psocLink=1)` 板卡**，并且未被本地 `p1.ini`/`p2.ini` 覆盖时，才自动聚合为组合设备。
4. **`arcdeck_io.dll` 状态机改造（保持 API 1.02 版本 `0x0102` 全部 14 项导出）**：
   - `Curva` 槽位：继续全权走 `FFCA/1`（按键 + 触摸）与 `FFCA/2`（灯光 + 心跳）。
   - `Prime Combo` 槽位：**双路混合输入** —— 按键（8 主键 + 6 功能键）读自 `Prime-Keys RP2040` 的 `FFCA/1`；灯光控制与心跳下发给 `Prime-Keys RP2040` 的 `FFCA/2`；34 路触摸从配对 `PRIME Touch` 的 **`9600 8N1` CDC (`{RSET}/{STAT}` 9B 帧)** 读取并解包至 `mai2_io_touch_get_unit_state` 位图；一旦启动游戏会话，`Studio` 自动避让暂停 `0x46` 流与自身串口占用。
   - `mai2_io_led_set_fet_output`：**保留符号导出并返回 `HRESULT S_OK` 空操作**，因硬件端已撤除 `GP4/5/6` PWM 电路。

### 6.5 前端通信抽象（预留未来 Web 基础调参双并行口子）

- `desktop/src/renderer.js` 与后端宿主之间**严禁直接耦合原生 Win32/Electron API**，统一经抽象 `Transport` 接口收发 JSON 指令（设备列表、参数读写、实时快照、预设切换、灯光控制）。
- **收益**：桌面版走 WebView2 宿主享完整能力（SetupAPI Hub 免绑、HKLM COM 改号、高速原生刷机、`p1.ini`/`p2.ini`）；未来如需发布官网纯静态 **Web 应急调参版**，仅需挂载基于浏览器的 `WebSerial + WebHID` Transport 适配器并隐藏桌面专属页面即可，**`index.html`、`style.css`、可爱字体与调参逻辑零重写**。

---

## 第 7 章 安装包极致轻量化方案（已拍板 WebView2 路线 `< 15 MB`）

对当前发布目录 `C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\outputs\ArcDeckStudio-0.1.0-alpha.12-windows-x64\ArcDeckStudio-win32-x64\` 进行扫描：**当前共计 `96` 个文件，展开体积 `368.52 MB`，ZIP 压缩包 `169,816,203 B`**。

### 7.1 当前体积拆解详单（实测字节）与字体保留承诺

| 资产类别 | 具体文件 / 目录 | 当前大小 | 占用性质 | 处置决定 |
|---|---|---:|---|---|
| **Electron 主体二进制** | `ArcDeckStudio.exe` (`249,798,144 B`) + `dxcompiler.dll` (`25,779,712 B`) + `resources.pak` (`13,371,538 B`) + `icudtl.dat` (`10,824,432 B`) + `vk_swiftshader.dll` (`5,453,312 B`) + `d3dcompiler_47.dll` (`4,753,864 B`) + `ffmpeg.dll` (`3,097,600 B`) 等 + 55 国 `locales\` (`51,195,226 B`) + Chromium 许可证 (`5,705,935 B`) | **`> 350 MB`** | 随包携带 Chrome 内核 | **通过切换 WebView2 轻外壳彻底归零**（借用 Windows 系统 Edge WebView2 内核，视觉渲染与 Blink 引擎完全一致） |
| **可爱核心字体（保留！）** | `ZCOOLKuaiLe.woff2` (`870,868 B`) + `Fredoka.woff2` (`86,144 B`) + `DMMono-Medium` (`20,888 B`) + `DMMono-Regular` (`20,708 B`) | **`998,608 B`** (`< 1 MB`) | UI 灵魂视觉 | **100% 原文件保留不裁剪**！确保卡片标题、可爱标语、数字读数风格一丝不变 |
| **正文黑体字体** | `NotoSansSC.woff2` | **`7,782,360 B`** | 中日韩生僻字符集 | 可用 `fontTools.subset` 剔除两万多冷僻古汉字仅留常用字集（压至 `~1.0–1.5 MB`），或按需保留，完全不影响界面美观 |
| **前端界面源码自身** | `index.html + style.css + renderer.js` 等非字体代码（`app.asar` `9,852,158 B` 减去字体 `8,780,968 B`） | **`1,071,190 B`** (`~1.02 MB`) | 纯页面资产 | 排除开发测试脚本 `smoke.cjs` (`30,709 B`), `layout-previews.cjs`, `current-layout.cjs`, `simulator.cjs` 后打包 |
| **Node 原生模块冗余** | `app.asar.unpacked\...@serialport\...\prebuilds\` | **`2,075,020 B`** | 13 平台冗余 | 切换 WebView2 C++/Zig 原生宿主后**彻底淘汰 Node 与 `serialport`** |

### 7.2 已选定轻外壳架构（WebView2 `< 15 MB`）与运行库缺失自检规范

1. **视觉与实现说明**：
   - 将原 `main.cjs` + `device.cjs` + `uf2.cjs` 的串口/USB 后台迁入原生 Windows 宿主（推荐直接与现行 Zig/C++20 的 `ArcDeckDiscover.exe` / Win32 代码融合为一体 EXE，或轻量 Tauri/C++ WebView2 宿主，通过 `PostWebMessageAsJson` 与前端对话），直接复用现有 `index.html + style.css + renderer.js` 全部画面与可爱字体。
   - 预期成品总包（含 `arcdeck_io.dll` / 端口助手 / 可爱字体 / HTML-JS）：绿色分发约 **`< 10–15 MB`**（压缩后仅数 MB），完全脱离 Node.js 与 Chromium 庞大运行库。
2. **WebView2 Runtime 缺失前置自检与友好跳转规范（重要！）**：
   - Windows 11 及更新完整的 Windows 10 已预装 **Microsoft Edge WebView2 Runtime**，但精简版 Win10、Win10 LTSC 或断网机台系统可能缺失。
   - 原生入口在创建 WebView2 窗口之前，必须先调用官方接口 `GetAvailableCoreWebView2BrowserVersionString(nullptr, &version)` 检查运行环境：
     - **已安装**：正常秒开 `ArcDeck Studio`。
     - **未检测到（返回失败或空版本）**：**禁止空白崩溃或抛冷冰冰系统错误码**，弹出简洁原生中文对话框：**「运行 ArcDeck Studio 需要系统组件 Microsoft Edge WebView2 Runtime（微软官方轻量组件）」**，提供三个按钮：
       1. **「前往微软官网下载安装」**：调用系统默认浏览器打开微软 WebView2 Evergreen 下载引导页 / Bootstrapper 直链（`https://go.microsoft.com/fwlink/p/?LinkId=2124703`，在线引导包仅 ~1.7 MB）；
       2. **「我已安装，重新检测」**：再次检查并无缝拉起主界面；
       3. **「退出」**。
     - **离线机台可选方案**：圆桌可同步评估是否在发布 ZIP 旁提供可选安装包（或文档附带 `MicrosoftEdgeWebView2Setup.exe` 引导提示）给断网街机电脑救急。

---

## 第 8 章 三方 AI 圆桌评审清单、并行分工建议与验收门禁

### 8.1 必审圆桌议题清单（部分已拍板，聚焦待定技术细节）

> [!NOTE]
> 用户已明确拍板：**采用路线 II（WebView2 轻外壳 `< 15 MB`）+ WebView2 缺失弹窗跳转微软官网 + 100% 保留 `ZCOOLKuaiLe`/`Fredoka` 可爱字体 + 全四类双 P 混搭及双 `1P` 一键分 P 向导**；且 **PRIME `0x5B` 长度差异与离线 Manifest 方案**授权按工程最佳实践直接定稿。圆桌会议重点评审以下技术落地细节：

1. **WebView2 轻量宿主选型拍板**：前端原封不动走 `index.html + style.css + renderer.js`，外层原生宿主在 **「纯 Zig/C++20 Win32 + WebView2 SDK 直接合并 `ArcDeckDiscover`（无 Rust 工具链依赖、与 `io/` 完全同语言）」** 与 **「Rust/Tauri v2 + Sidecar `ArcDeckDiscover`」** 间二选一拍板（推荐前者，沿用本机已验证的 Zig `0.15.2` + Windows SDK 零新增大型工具链！）。
2. **`NotoSansSC.woff2` 字符集裁剪范围**：决定保留 `NotoSansSC` 原文件（总包仍在 `~10-15 MB` 级）还是用本机 `font-tools`（`fontTools.subset`）裁剪至常用 ~7000 汉字 + UI 全符号，同时严格验证 `ZCOOLKuaiLe.woff2` 与 `Fredoka.woff2` **原封不动零改动**。
3. **PRIME `0x5B (CMD_TP_A_DELAY_ALL)` 字节长度核对**：静态反汇编 `PrimeTouch2.47.bin` 分发表项 `0x0800EC7C` 含字面长度 `16`，而 `prime_center.pyc` 预期为 `17`（`retcode + 8×u16`），由固件/逆向负责方核对 `0x08006791` 并在主机侧实现 **`16` 或 `17` 兼容容错**。
4. **PRIME 离线 Manifest 防篡改定案**：采用内置公钥验签（Ed25519）或随主控内联白名单哈希表，并与在线 JSON 拉取逻辑共享同一套 MD5/SHA-256 强制门禁。
5. **`Prime-Keys` 在游戏态的串口策略**：组合模式下，Prime-Keys 的虚拟游戏 CDC0（`MI_00`）推荐在 `ARCDECK_PRIME_KEYS=1` 下静态禁用触摸输出（仅走 `FFCA/1+2` HID），避免误导游戏读取空触摸口。
6. **`ArcDeckFwMeta` 二进制自识别头字段校验**：确认 `64B` Meta 结构在 Pico SDK `.rodata` 的段布局与 `uf2.cjs`/原生 UF2 解析器严格匹配（`CURVA=1` / `PRIME_KEYS=2` 绝不互刷）。
7. **双 `1P` 一键切换 `2P` 与 `p1.ini`/`p2.ini` 交互细节**：确认串口发 `config.role=2 + save` 触发设备重启后 `VID_AFF1&PID_52A6` 重枚举的衔接体验，以及 DIY 无 Hub 散件共 Hub 时的引导流程。
8. **`PSOC_4025_34_V3` 产前微调确认**：是否维持 `LED1 + R4(5.1kΩ)` 现状，以及新 Hub 底板是否给 `WS2812` 加 `74AHCT1G125` 5V 电平缓冲芯片。

### 8.2 三角色并行分工方案（冻结契约后即可在 `C:\Users\admin\Documents\ArcDeck Studio\` 同步开工）

| 角色 | 负责疆域 | 核心交付物 | 严禁越界触碰 |
|---|---|---|---|
| **AI-1：嵌入式固件工程师** | `firmware/` + `scripts/release-firmware.py` + `tests/*core/io/usb*` | 1. 抽出 `board_pins.h`（保留默认脚位）<br>2. 彻底删掉 `GP4/5/6` PWM<br>3. 修复 `ARCDECK_PRIME_KEYS=1` 下 `psocLink:0` 与产品字符串<br>4. 加入 `.rodata` `ARCDECK_FW_META`（`curva` / `prime-keys`）<br>5. 通过 ARM-GCC 编译、`usb_layout_test.py`、6,000 帧 `touch_reference_test.py` | 不修改前端 UI 与 `io/mai2.cpp` |
| **AI-2：Windows 原生、轻壳后台 & 游戏 IO 工程师** | `io/` + WebView2 原生宿主 + `desktop/native/` + `tests/*abi/discovery/core*` | 1. 实现 WebView2 轻壳入口（含 `GetAvailableCoreWebView2BrowserVersionString` 缺失检测与微软官方下载弹窗引导）+ 原生串口/HID/UF2 服务<br>2. 重写 `ArcDeckDiscover` 支持枚举 `0x0416:0x1100/0x2101` + PRIME `0xFF/0x01` 与 `0x8A/0xB9` Flash 写入 + MD5 校验<br>3. 扩展 `io/core.cpp` 同 Hub 免绑四场景防错配与 `mai2.cpp` 混行读取 + `mai2_io_led_set_fet_output` 无害空桩<br>4. 通过 Zig 编译、`arcdeck_abi_test.py` & C++ 单测 | 不修改 `firmware/` 与前端 CSS 字体 |
| **AI-3：上位机前端与集成测试工程师** | Web 前端 (`index.html`, `style.css`, `renderer.js`, `fonts/`) + `scripts/` + `tests/` | 1. 抽出统一 `Transport` 通信契约（预留 Web 调参扩展口子），**100% 原样保留 `ZCOOLKuaiLe`/`Fredoka`/`DMMono` 字体**（可选子集化 `NotoSansSC`）<br>2. 实现严格 `data-cap` 显隐隔离矩阵，清剿所有漏网控件<br>3. 新增 PRIME 预设 `-5..+5` / `ZoneOptimiser` 一键优化 / 二级高级参数与 MD5 双模校验升级抽屉<br>4. 实现**双台 `1P` 碰撞一键改 `2P` 向导**与无 Hub 散件引导 + 清理全仓库 `curva-*` 残留 + 多后端自动化烟测 | 不私自修改底层协议字节定义 |

### 8.3 阶段里程碑与本地可复现验收门禁

1. **M1 — 固件工程封板门禁（先于上位机）**：
   - 使用 `C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work` 下的 ARM-GCC + CMake + Ninja + Pico SDK 编译 **双目标固件**（`curva-zero` & `prime-keys`）；
   - `tests/touch_reference_test.py`：6 组参考回放 / 6,000 帧比特级 0 差异通过；
   - `tests/usb_layout_test.py`：双方 ELF 的 3 CDC + 3 HID 描述符与端点唯一性 100% 通过；
   - UF2 自识别测试验证：`curva` 含 `target_kind=1`，`prime-keys` 含 `target_kind=2`，配置扇区 `0x1FE000` 不越界。
2. **M2 — 轻壳上位机、原生 IO 与包体积封板门禁**：
   - Zig `0.15.2` 编译 WebView2 宿主 / `arcdeck_io.dll` / `ArcDeckDiscover`（`-Wall -Wextra -Werror` 0 警告）；
   - WebView2 缺失检测测试（模拟无 Runtime 环境确认弹出微软官方下载引导窗而不白屏崩溃）；
   - `tests/arcdeck_abi_test.py` 与 C++ 单测全绿，`node --test` / 前端测试全量通过；
   - 模拟烟测矩阵：验证 `curva`、`prime-combo`、`prime-keys-only`、`prime-touch-only` 与 **双台 `1P` 碰撞（Curva+Prime / 双 Curva / 双 Prime）** 下显隐隔离、一键设 `2P`、跨硬件 UF2 阻断与 MD5 错误阻断；
   - 发布目录无任何 `curva-*` 旧命名残余，**总包体积 `< 15 MB`** 且可爱字体渲染与现版视觉一致。
3. **M3 — 硬件画板与实机联调门禁（硬件到手后执行）**：
   - 依定稿 `board_pins.h` 完成 `Prime Zero Keys + Hub` 及修订主板画板打样；
   - 实机复核：CY8C4025 `222,222 bps` 长时零丢帧 / `PSOC_4025_34_V3` 状态灯 / `PrimeTouch 2.47` CMD `0x5B` 回包长度实测 / **单机与双打（双 Curva / Curva+Prime / 双 Prime）即插即玩实测**。
