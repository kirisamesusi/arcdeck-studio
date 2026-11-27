# TriMind 多模型圆桌讨论纪要
- 议题：请阅读当前目录的 ARCDECK_ROUNDTABLE_HANDOFF.md（重点第 1、4、5、6、7、8 章）与 .trimind/PROJECT_BRIEF.md。
D1~D11 已由用户拍板不得推翻（特别是：WebView2 轻壳 <15MB + 缺失弹窗跳转微软官网 + 100% 保留 ZCOOLKuaiLe/Fredoka/DMMono 字体 + 四类双 P 混搭及双 1P 一键分 P 向导 + 先固件再上位机）。
本轮圆桌只精准冻结第 8.1 节的 8 项落地细节，直接给出可直接照写代码的最终技术契约：
1) WebView2 轻壳宿主选型拍板：明确采用纯 Zig/C++20 Win32 + WebView2 SDK（头文件已下载至 third_party/webview2/build/native/）与 ArcDeckDiscover 融合方案，定义前端 PostWebMessageAsJson 的 Transport JSON 协议；
2) NotoSansSC.woff2 是否保留原文件或用 font-tools 裁剪至常用字集以稳压总包 <15MB；
3) PRIME 0x5B (CMD_TP_A_DELAY_ALL) 主机侧 16/17 字节兼容策略；
4) PRIME 离线 Manifest 内联白名单哈希表 + 在线 JSON 共享 MD5/SHA256 强制校验方案；
5) Prime-Keys 模式下 CDC0/HID0/HID1/HID2 及 GP16 状态灯行为细节；
6) 64B ArcDeckFwMeta (.rodata) 结构字段、CRC32 规则与 UF2 解析防跨刷契约；
7) 双 1P 冲突一键切 2P 并重枚举 PID 0x52A6 的完整交互状态机；
8) 明确 M1 固件、M2A 原生 IO+WebView2 轻壳、M2B 前端+打包三阶段的精确文件改动清单与验收命令。
- 参与角色：4n · Gemini 4 Neon (XHigh 统领) [gemini-4-neon-xhigh/xhigh] | 6.2sol · GPT-6.2 Sol (XHigh) [gpt-6.2-sol/xhigh] | opus · Claude Opus 5.5 (XHigh) [claude-opus-5-5/xhigh]
- 总控主持人：4n · Gemini 4 Neon (XHigh 统领)

## 第 1 轮
### 4n · Gemini 4 Neon (XHigh 统领)
*配置：`antigravity | gemini-4-neon-xhigh | effort=xhigh`*



### opus · Claude Opus 5.5 (XHigh)
*配置：`claude | claude-opus-5-5 | effort=xhigh`*

**opus 第 1 轮立场**（完整契约在计划文件 `opus-claude-opus-5-5-hidden-aho.md`，仓库未改动）

**1) 核心推荐方案**
1. **宿主**：用 Zig C++20 编成单个 EXE，把 Discover 并进来。用 `LoadLibrary` 动态加载 `WebView2Loader.dll`（166KB），不链接 MSVC 编译的 `WebView2LoaderStatic.lib`，否则缺 DLL 时连弹窗都出不来。前端从 `https://app.arcdeck/` 虚拟主机加载。协议定为 `{v:1,t:req|res|evt,id,op,args}`，`op` 与现有 19 个通道一一对应。
2. **NotoSansSC**：裁到 GB2312 加界面用到的字，控制在 2MB 以内。CSS 已有雅黑兜底，生僻字不会变成方块。其余字体用哈希锁定，一个字节都不改。
3. **0x5B**：16 和 17 字节都收，读不全的项显示“未知”。写入改为每项单独走 `0x5A`，写完读回核对。
4. **Manifest**：离线用编译进程序的哈希白名单，不做 Ed25519（LTSC2021 系统不支持）。大小、MD5、SHA256 必须全部一致，校验和刷写用同一份内存数据。
5. **Prime-Keys**：CDC0 只枚举不收发，HID1 的触摸字节恒为 0，`0x16` 只回 ACK。GP16 用紫色系，永远不亮红灯。
6. **Meta**：配置阶段由脚本生成并算好 CRC32。`info`、`0xF0`、`iProduct` 三处身份都从 Meta 读，这样 Meta 不会被链接器删掉。UF2 里必须恰好找到 1 个 Meta，0 个或多个都拒绝刷写。
7. **双 1P 向导**：拍一下按键选中目标板 → 改成 2P → 保存 → 用**新增的 cmd17** 重启 → 等它以 `52A6` 重新出现（最多 10 秒）→ 把绑定从 `p1.ini` 迁到 `p2.ini`。
8. **三阶段清单**：M1、M2A、M2B 的文件改动和验收命令都已写进计划文件。

**2) 风险**
- WebView2.h 能否用 Zig 自带的 mingw 头文件编译还没验证过。
- PID 变成 `52A6` 后，Windows 会把它当新设备，Curva 的游戏 COM 号需要重新适配。

**3) 需配合**
- AI-1：确认新增 cmd17 重启命令。
- AI-2：先做一次 WebView2 编译试验。
- 用户：决定裸板首刷的策略（我建议先让用户选硬件类型，固件类型必须匹配）。

### 6.2sol · GPT-6.2 Sol (XHigh)
*配置：`codex | gpt-6.2-sol | effort=xhigh`*

[执行失败] OpenAI Codex v0.169.0-alpha.11.1
--------
workdir: C:\Users\admin\Documents\ArcDeck Studio
model: gpt-6.2-sol
provider: openai
approval: never
sandbox: read-only
reasoning effort: xhigh
reasoning summaries: none
session id: 01a21e90-8977-7402-a574-06e16a051cf4
--------
user
你是 6.2sol（GPT-6.2 Sol XHigh），专攻高难后端架构、并发安全、疑难排错与终极关口深度代码盲审。

当前正在进行多模型圆桌技术讨论（第 1 轮：独立表态）。

议题：
请阅读当前目录的 ARCDECK_ROUNDTABLE_HANDOFF.md（重点第 1、4、5、6、7、8 章）与 .trimind/PROJECT_BRIEF.md。
D1~D11 已由用户拍板不得推翻（特别是：WebView2 轻壳 <15MB + 缺失弹窗跳转微软官网 + 100% 保留 ZCOOLKuaiLe/Fredoka/DMMono 字体 + 四类双 P 混搭及双 1P 一键分 P 向导 + 先固件再上位机）。
本轮圆桌只精准冻结第 8.1 节的 8 项落地细节，直接给出可直接照写代码的最终技术契约：
1) WebView2 轻壳宿主选型拍板：明确采用纯 Zig/C++20 Win32 + WebView2 SDK（头文件已下载至 third_party/webview2/build/native/）与 ArcDeckDiscover 融合方案，定义前端 PostWebMessageAsJson 的 Transport JSON 协议；
2) NotoSansSC.woff2 是否保留原文件或用 font-tools 裁剪至常用字集以稳压总包 <15MB；
3) PRIME 0x5B (CMD_TP_A_DELAY_ALL) 主机侧 16/17 字节兼容策略；
4) PRIME 离线 Manifest 内联白名单哈希表 + 在线 JSON 共享 MD5/SHA256 强制校验方案；
5) Prime-Keys 模式下 CDC0/HID0/HID1/HID2 及 GP16 状态灯行为细节；
6) 64B ArcDeckFwMeta (.rodata) 结构字段、CRC32 规则与 UF2 解析防跨刷契约；
7) 双 1P 冲突一键切 2P 并重枚举 PID 0x52A6 的完整交互状态机；
8) 明确 M1 固件、M2A 原生 IO+WebView2 轻壳、M2B 前端+打包三阶段的精确文件改动清单与验收命令。

请立足你被分配的角色职责，简洁、高密度输出你的观点，包含：1) 核心推荐方案；2) 关键风险与权衡；3) 需要其他角色重点配合或审视的问题。请用中文回复，控制在 400 字以内。
codex
我先读交接文档和项目简报，再核对当前文件树，把 8 项收成可执行的契约。
exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content -LiteralPath 'ARCDECK_ROUNDTABLE_HANDOFF.md' -Encoding UTF8" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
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

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content -LiteralPath '.trimind/PROJECT_BRIEF.md' -Encoding UTF8" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
# ArcDeck Studio / Curva RP2040-Zero 项目交接简报

> 整理日期：2026-11-28（现行主基线：`2026-11-27`；历史参考基线：`2026-10-26`）  
> 实证来源：`C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio`（`outputs/` 与 `work/ArcDeck/` 全量源码、文档、构建与校验产物）及 `C:\Users\admin\Documents\Codex\2026-10-26\new-chat\outputs`（`Curva-RP2040`、`Hub-v1.6.1-IO-analysis` 与硬件移植/审查方案）

---

## 1. 项目定位与核心功能

### 1.1 演进脉络与双硬件路线定位

本项目由 `2026-10-26` 的 **Curva-RP2040 / Curva Studio (`0.1.0-alpha.11` / 固件 `0.1.0-alpha.4`)** 演进为 `2026-11-27` 的 **ArcDeck Studio (`0.1.0-alpha.12`) + ArcDeck IO (`arcdeck_io.dll`, ABI `0x0102`)** 现行主基线。核心目标是用低成本 **Waveshare RP2040-Zero** 主控承担按键与灯效，并同时支持两套触摸架构：

| 实体 / 路线 | 定位与职责 | 与当前基线的关系 |
|---|---|---|
| **ArcDeck Studio + ArcDeck IO**（`2026-11-27/work/ArcDeck/` 与 `outputs/`） | **现行主源码与交付基线**：品牌由 `Curva Studio` 升级为 `ArcDeck Studio`；新增自研 C++20 `io/` 模块提供 `arcdeck_io.dll`（`mai2io 0x0102`）与 `ArcDeckDiscover.exe`，实现“配置控制台”与“游戏运行时 IO”解耦 | 统一管理 **Curva Zero** 与 **Prime Zero**；Studio 仅被动发现或按需连接 `MI_02` 管理口，玩游戏无需开启 Studio |
| **Curva Zero 路线**（沿用 PSoC） | 原 RP2040-Zero + 原装 PSoC (`CY8C4025AZI-S413`) 触摸板（硬件、电极与 PSoC 固件完全不动） | `arcdeck_io.dll` 默认经 RP2040 `FFCA` HID（`MI_07`/`MI_08`）获取 PSoC 触摸、按键与灯控；单一角色候选自动选择，多板需绑定序列号 |
| **Prime Zero 路线**（新增 PRIME CDC） | RP2040-Zero（8 主键 + 6 功能键 + 16 颗 WS2812 + 3 路 PWM + 心跳）+ 原厂 **PRIME 2.47 CDC** 触摸板（`VID_0416&PID_1100`） | 固件可通过 `-DARCDECK_PRIME_KEYS=ON` 声明 Prime 身份（亦可在 Studio 手动绑定旧身份板）；`arcdeck_io.dll` 直接以 `9600 8N1` 独占读取 PRIME CDC `{STAT}` 9B 帧，Studio 不占用 PRIME 串口 |
| **Curva-RP2040 `alpha.11 / fw alpha.4`**（`2026-10-26/outputs/Curva-RP2040/`） | 上一阶段基线，确立 RP2040-Zero 引脚映射、管理协议 v1、灯光策略、GP16 状态灯与 `FFCA/1` `FFCA/2` HID 报告 | 其核心协议、触摸算法、灯光、COM 改号及 UF2 校验逻辑完整保留在 `ArcDeck` 中 |
| **Hub v1.6.1 & Affine IO**（`2026-10-26/outputs/Hub-v1.6.1-IO-analysis/`） | 静态逆向与仿真参考：`Curva_G431_2607220629.bin`（82,000 B）与 `affine_io.dll`（`v1.2.0-rc.2` / `0x0102`，361,984 B） | 分别作为 34 路触摸算法、HID 协议及 `arcdeck_io.dll` `0x0102` ABI/回调语义的行为参照；第三方二进制与提取代码不进入交付包 |
| **原 STM32G431 / Universals Hub 0.2.6** | `QHPaeek/Mai_stm32`、`Curva_G431_2808281831.bin`、`curva_test_v0.8a.exe` 及本机 Tauri/React 上位机静态参考 | 仅作历史协议与 9:16 竖屏交互对照；**未复用** STM32 HAL/FreeRTOS、Universals Hub 资源或云服务；工作区 `C:\Users\admin\Documents\ArcDeck Studio` 目前仅含 `.trimind` 简报 |

### 1.2 现行版本基线与产品阶段（2026-11-27）

- **上位机**：`ArcDeck Studio` **`0.1.0-alpha.12`**（Windows x64 / Electron `45.0.0`）
- **游戏 IO DLL**：`arcdeck_io.dll`（`mai2io` API **`0x0102`**，14 个导出函数，Windows x64）
- **主控固件源码**：`0.1.0-alpha.4`（Pico SDK `2.2.0` / C11 / 2MB Flash / 12MHz 晶振；新增 CMake 编译开关 `ARCDECK_PRIME_KEYS=OFF|ON`）
- **协议与能力声明**：`protocol: 1`、`schema: 1`、`lightingPolicy: 1`、`touchModel: 161`、`ioHid: 1`、`psocLink: 1`；`ARCDECK_PRIME_KEYS=ON` 时追加 `"touchBackend":"prime"`
- **产品阶段**：**Windows x64 开发验证预览版**（未代码签名、未部署到真实游戏目录、未刷写实物开发板）。在 `2026-10-26` 原型（目标 2～3 套首件验证后再评估 10～50 台小批量）的基础上完成软件、ABI 与模拟回归，**尚未经过任何真机接线、PRIME 实物联调或真实游戏实测，严禁直接作量产定版**。

### 1.3 核心软硬件功能

- **硬件引脚蓝本（Waveshare RP2040-Zero，两版固件引脚完全一致）**：
  - `GP1`（`UART0 RX`, `230400`/`222222` 8N1）：Curva 模式接收 PSoC 触摸流；`GP2`：PSoC `XRES`（上电低 10ms 后拉高）。
  - `GP3`：16 颗外部 WS2812B（8 主键 × 2 颗，GRB，PIO0 SM0 + DMA）；`GP4/5/6`：Body / Ext / Side 框体灯 PWM（高有效，须接外部 MOS 驱动）。
  - `GP7～GP14`：8 路主按键；`GP0, GP15, GP26～GP29`：6 路功能键（默认内部上拉低有效，支持逐路 `activeHigh` 位掩码与 `0～20ms` 去抖，默认 2ms）。
  - `GP20/21`（底部焊盘，`UART1` `115200` 8N1）：可选 CH340 备用灯控串口；`GP16`：板载 WS2812 状态灯（无有效 PSoC 帧 10% 红常亮 `26/255`；100ms 内有有效帧 4s 蓝色呼吸 `2～26/255`）；`GP22` 未启用。
- **上位机（ArcDeck Studio `alpha.12`）**：
  - **设备识别与游戏绑定**：集成 `ArcDeckDiscover.exe` 每 2 秒轮询 Windows USB 树与游戏共享内存态，顶部动态呈现 `Prime Zero` / `Curva Zero` 型号与按键/触摸独立状态；设置页新增 **ArcDeck IO 游戏绑定**，以二次弹窗确认将 `serial` 与 `prime` USB 位置写入 `%LOCALAPPDATA%\ArcDeck\p1.ini`/`p2.ini`。
  - **设备概览 / 参数与映射 / 诊断 / 固件更新**（沿用并按后端隔离）：9:16 竖屏最大化贴底居中圆盘、34 区 SVG 单选与区块内 1～999 灵敏度直改（400ms 防抖/回车/Esc）、6 路功能键点击监听重绑、表格多选批量修改与 0～33 映射自动互换、1P/2P 切换、旧/新版 INI 与 schema-1 JSON 导入导出、3000 帧 Raw/Baseline 波形与 UTF-8 BOM CSV 导出、UF2 + `.uf2.json` 校验与 `BOOTSEL` 刷写流程。**当连接 `Prime Zero` 时，自动禁用校准、阈值/映射编辑、PSoC 格式/速率、COM 改号向导及波形录入**。
  - **灯光与 COM 适配**：设备端独立灯光策略（连接检测 + 不休眠单色/呼吸/渐变 + 1～30 分钟休眠，1～20% 亮度，二维 HSV 调色盘 + HEX/RGB）及异步延后保存；Curva 模式保留 `CurvaComHelper.exe` UAC 一键改号（1P `COM3`/`COM21`、2P `COM4`/`COM22`、管理 `COM30+`）。
- **游戏 IO 运行库（`arcdeck_io.dll`）**：
  - 免 Studio 后台独立运行，同时兼容 Curva HID 触摸与 PRIME CDC 串口触摸（`9600 8N1` `{STAT}`），100ms 超时全释放，每 250ms 发送 `0x11` 心跳、按版本差异发送 `0x14` 渐变灯效/`0x15` 广告灯/`0x16` PWM，并通过 `Local\ArcDeckIOv1_<SERIAL>` 共享内存向 Studio 汇报运行状态。

### 1.4 发布与构建产物清单

#### A. `2026-11-27/arcdeck-studio` 主交付与验证产物

| 分类 | 文件 / 目录路径（相对 `2026-11-27/arcdeck-studio/`） | 大小 (Bytes) | SHA-256（实测核验） | 说明 |
|---|---|---:|---|---|
| **IO 运行库** | `outputs/arcdeck_io.dll` | 461,824 | `12b2e973c28a8002ff1b21ef82b6ad75915d51a3a099fc53b8cf0639e4a26c93` | 与 `work/arcdeck-io-build/arcdeck_io.dll` 字节完全一致；`work/ArcDeck/io/out/arcdeck_io.dll`（461,824 B / `267fa65f...`）同源码构建仅 PDB 路径/时间戳不同；`work/arcdeck_io.dll`（460,288 B / `5e82e776...`）为早期中间构建 |
| **便携版运行目录** | `outputs/ArcDeckStudio-0.1.0-alpha.12-windows-x64/ArcDeckStudio-win32-x64/` | — | EXE: `82199d38...` / `app.asar`: `91033b73...` | 与 `work/ArcDeck/release/desktop-0.1.0-alpha.12/ArcDeckStudio-win32-x64/` 全文件哈希一致；含 `ArcDeckStudio.exe` (249,798,144 B)、`resources/app.asar` (9,852,158 B)、`resources/ArcDeckDiscover.exe` (432,640 B / `5843fc06...`)、`resources/CurvaComHelper.exe` (39,936 B / `b67d7c94...`)、`开发预览.md`、`开始使用.md`、`THIRD_PARTY.md` |
| **便携版 ZIP** | `outputs/ArcDeckStudio-0.1.0-alpha.12-windows-x64.zip` | 169,816,203 | `8e3d4a30cb59d8f0277a0155b513230c6c683fc9eb2de9ef327897a9a5dd4f71` | 96 条目，压缩根为 `ArcDeckStudio-win32-x64/`；**不含 UF2**，未做代码签名 |
| **源码包 ZIP** | `outputs/ArcDeck-0.1.0-alpha.12-source.zip` | 14,696,575 | `3ef4cc144aecd6c52921089e5e05417c56d7304179b8bb49bad711bd11c9723c` | 169 条目，压缩根 `ArcDeck/`；含 `io/`, `desktop/src/`, `desktop/native/`, `firmware/`, `docs/`, `scripts/`, `tests/`, `licenses/`, 兼容测试用 `release/firmware/*alpha.4*`；不含 `node_modules`、`io/out` 与桌面构建目录 |
| **固件验证构建** | `work/firmware-OFF/curva_rp2040.uf2` / `work/firmware-ON/curva_rp2040.uf2` | 103,936 / 103,936 | `eb4a5057...` / `6470cc33...` | 分别以 `-DARCDECK_PRIME_KEYS=OFF` 与 `ON` 编译的验证产物（`.bin` 51,888 B vs 51,936 B）；`work/ArcDeck/release/firmware/curva-rp2040-zero-v0.1.0-alpha.4.uf2`（103,936 B / `92aab873...`）为保留的旧 `alpha.4` 清单测试固件，**非本次新发布固件** |

#### B. `2026-10-26/new-chat/outputs/Curva-RP2040/release/` 历史基线归档对照

- `CurvaStudio-0.1.0-alpha.11-windows-x64.zip`（173,516,498 B / `96158d9f...`）、`CurvaRP2040-0.1.0-alpha.11-source.zip`（14,703,688 B / `50050341...`）、`Curva-RP2040-Zero-0.1.0-alpha.4-firmware.zip`（50,024 B / `1cd161c8...`）、`Curva-开发交接包-2026-10-26.zip`（20,273,696 B / `203dbfe6...`）及更早已被取代的 `alpha.10`/`alpha.3` 残留文件（见该目录 `SHA256SUMS.txt`）。

---

## 2. 目录与技术栈

### 2.1 目录结构与职责（以 `2026-11-27/arcdeck-studio/work/ArcDeck/` 为主）

- **`io/`**（`alpha.12` 新增）：
  - `core.hpp` / `core.cpp`：无 Windows API 依赖的纯 C++20 核心状态机（`PrimeStream`, `HidState`, `command`, `game_lights`, `GameButtons`, `choose` 保守路由与正则/格式校验）。
  - `windows.hpp` / `windows.cpp`：SetupAPI / CfgMgr32 / HID / 注册表及共享内存扫描（`inventory`, `load_binding`, `read_live_status`）。
  - `mai2.hpp` / `mai2.cpp` + `arcdeck_io.def`：`arcdeck_io.dll` 导出实现与多线程后台运行时（`discover_loop`, `player_loop`, `prime_loop`）。
  - `discover.cpp`：`ArcDeckDiscover.exe` CLI，输出供 Studio 解析的 `R` / `P` / `S` TSV 行。
  - `build.ps1`：一键编译 `ArcDeckDiscover.exe`、`arcdeck_io.dll`、`arcdeck_core_test.exe` 并运行核心自测；`io/out/` 存放构建产物。
- **`desktop/`**：
  - `src/`：主进程 `main.cjs`、预加载 `preload.cjs`、设备控制与连接态 `device.cjs`、新增发现与绑定模块 `discovery.cjs`、协议编解码 `protocol.cjs`、配置导入导出 `config-file.cjs`、灯效线格式 `lighting-wire.cjs`、COM 适配 `com-ports.cjs`、UF2 校验 `uf2.cjs`、竖屏布局 `display-layout.cjs`、UI 换算 `ui-model.js`、调色盘 `color-model.js`、34 区轮廓 `topology.js`、前端 `index.html` / `style.css` / `renderer.js`、模拟器与烟测 `simulator.cjs` / `smoke.cjs` / `current-layout.cjs` / `layout-previews.cjs`、5 个离线 WOFF2 字体 `src/fonts/`。
  - `native/`：`CurvaComHelper.cs`、`HelperTests.cs`、`build.cjs`、`bin/CurvaComHelper.exe` 与 `bin/ArcDeckDiscover.exe`（由 `io/build.ps1` 输出至此并随 `package.mjs` 复制入 `resources/`）。
  - `package.json`、`package-lock.json`、`package.mjs`、`开始使用.md`。
- **`firmware/`**：
  - `CMakeLists.txt`（新增 `ARCDECK_PRIME_KEYS` 选项）、`config_guard.ld`、C11 源码 `src/`（`main.c`, `core.c/.h`, `io_compat.c/.h`, `lighting.c/.h`, `status_led.c/.h`, `usb_descriptors.c`, `tusb_config.h`, `ws2812.pio`）。
- **`tests/`**：
  - 10 套 Node 测试（45 项用例，较 `alpha.11` 新增 `arcdeck-discovery.test.cjs` 6 项）、C++20 核心测试 `arcdeck_core_test.cpp`、Python ABI 测试 `arcdeck_abi_test.py`、4 套固件 C 单元测试（`core_test.c`, `lighting_test.c`, `status_led_test.c`, `io_compat_test.c`）、跨语言校验 `cross_wire.cjs`、ELF 描述符检查 `usb_layout_test.py`、6000 帧参考回放 `touch_replay.c` + `touch_reference_test.py`、夹具 `fixtures/curva-v08b.ini` & `fixtures/touch-v1.6.1.json`。
- **`docs/`、`scripts/`、`licenses/`、`release/`**：
  - `docs/ARCDECK_ALPHA12.md`（即便携包根目录 `开发预览.md`）为 `alpha.12` 主预览文档；其余 `PROTOCOL.md`, `BASELINE_CURRENT.json`, `DEVELOPMENT_HANDOFF.md`, `HARDWARE_CHECKLIST.md`, `UPDATE_ALPHA11_FW4.md`, `history/`, `previews/` 沿自 `alpha.11`。
  - `scripts/`：`build-firmware.ps1`, `release-firmware.py`, `package-artifacts.py`, `package-handoff.py`。
- **同级参考与验证目录**：
  - `2026-11-27/arcdeck-studio/work/`：`arcdeck-io-build/`、`firmware-OFF/`、`firmware-ON/`、`protocol-test-bin/`、`studio-final-smoke/`、`portable-unzipped-smoke/`、`final-smoke.{out,err}`、`package-smoke.{out,err}`。
  - `2026-10-26/new-chat/outputs/`：`Curva-RP2040/`、`Hub-v1.6.1-IO-analysis/`、`Curva_RP2040-Zero_小批量移植可行性方案.md`、`Universals_Hub_代码审查与Curva上位机方案.md`。

### 2.2 精确语言、依赖、编译器与 SDK 版本

| 层面 | 组件 / 依赖 | 精确版本 / 规格 |
|---|---|---|
| **上位机运行时** | Electron / Node.js | Electron `45.0.0` / Node.js `>=22.12.0`（本机实测 `v24.14.1`） |
| **上位机依赖与工具** | `serialport` / `@electron/packager` / `prettier` | `13.0.0` / `20.3.0` / `3.9.10`（锁定于 `desktop/package-lock.json`） |
| **Windows COM 原生助手** | .NET Framework x64 `csc.exe` | `C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe`（P/Invoke `setupapi.dll`, `cfgmgr32.dll`, `msports.dll`, `kernel32.dll`） |
| **IO DLL 与发现器** | Zig (`x86_64-windows-gnu` C++20) | `0.15.2`（`-std=c++20 -O2 -Wall -Wextra -Werror`；链接 `setupapi`, `cfgmgr32`, `hid`, `advapi32`, `user32`） |
| **内置字体** | Fredoka / ZCOOL KuaiLe / Noto Sans SC / DM Mono | SIL OFL 1.1，全字形 WOFF2 打包于 `desktop/src/fonts/` |
| **固件 SDK 与 USB 栈** | Raspberry Pi Pico SDK / TinyUSB | Pico SDK `2.2.0`（commit `a1438dff1d38bd9c65dbd693f0e5db4b9ae91779`）/ TinyUSB（commit `86ad6e56c1700e85f1c5678607a762cfe3aa2f47`） |
| **固件工具链与测试脚本** | xPack Arm GCC / CMake / Ninja / pioasm / picotool / Python | GCC `15.2.1-1.1` / CMake `4.4.4` / Ninja `1.13.2` / pioasm `2.2.0` / picotool `2.2.0-a4` / Python `3.12.10`（仅标准库与 `ctypes`） |
| **目标硬件蓝本** | Waveshare RP2040-Zero | RP2040 Cortex-M0+、12MHz 晶振、2MB Flash（`PICO_BOARD=waveshare_rp2040_zero`） |

---

## 3. 前后端现有接口与状态

### 3.1 Electron 主进程 ↔ Preload ↔ 渲染进程接口与状态流（`alpha.12` 更新）

- **安全模型**：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、严格 CSP（`connect-src 'none'`）；`handle()` 校验 `event.senderFrame.url === pathToFileURL(index.html)`，在 `comAdapting` 期间仅放行 `load-preferences`、`com-capabilities`、`com-current`。
- **IPC 通道白名单（`preload.cjs` `window.curva.call`，共 19 项）**：
  - 设备发现与绑定（**新增**）：`inventory`（调用 `ArcDeckDiscover.exe` 并结合 `p1.ini`/`p2.ini` 与已连接态生成设备清单）、`bind-board(port, target)`（要求断开 Studio 管理连接、`verifyBinding` 复核、弹出原生确认框、`discovery.bind` 原子写 `%LOCALAPPDATA%\ArcDeck\p{1,2}.ini`，`target="auto"` 则删除绑定）。
  - 设备连接与操作：`ports`、`connect`（仅 `--smoke-test` 允许 `"SIMULATOR"`；真机校验 `board.serial`/`board.role` 与协议 `info` 一致并设置 `backend="prime"|"psoc"`）、`disconnect`、`action`（`maintenance`, `read`, `apply`, `save`, `calibrate`, `psoc-link-read`, `psoc-link-apply`, `lights`, `lighting-read`, `lighting-apply`, `bootsel`；**当 `backend==="prime"` 时阻断 `calibrate`、`psoc-link-apply` 及任何修改前 102B 阈值/映射或第 120B `psocFormat` 的 `apply`**）。
  - 配置与采样：`export-config`、`import-config`、`export-csv`（最多 3000 行 × 69 列；Prime 模式不录入波形）。
  - 固件更新：`choose-firmware`、`install-firmware`、`enter-boot`。
  - 窗口与偏好：`load-preferences`、`save-preferences`（原子写 `preferences.json` 并触发 `syncLighting`）、`toggle-maximize`。
  - COM 适配：`com-capabilities`、`com-current`、`com-preview`（120s 令牌）、`com-apply`（**当 `backend==="prime"` 或 `--smoke-test` 时直接拒绝**）。
- **主进程推送事件（`window.curva.on`，共 7 项）**：`snapshot`（50Hz live + 1Hz 保活，使用 `psocOnline(state, 0)` 即 `frames > 0 && age <= 100` 判断在线）、`connection`（携带 `backend` 与 `path`）、`fault`、`update-result`、`window-state`、`com-status`、`lighting-status`。
- **前端交互与状态流增量**：
  - `renderer.js` 每 2 秒自动调用 `refresh()`（非 `busy` 且焦点不在 `#ports` / `#deck-binding` 时），无需手动点刷新即可更新在线/游戏共享内存态。
  - `renderDeck()` 区分显示顶部型号（`Prime Zero` / `Curva Zero` / `ArcDeck`）以及 `按键板`（在线 / 无输入帧 / 已发现未验证 / 离线）和 `触摸`（Prime 显示绑定与游戏状态；Curva 显示 PSoC 在线态）。
  - 触摸编辑仍通过 `Device.edit()` 串行维护短事务（`10[1]` → 写/读回校验 → `finally 10[0]`）；灯光保存遇游戏或按键忙（status `3`）记录 `pendingLighting` 并于闲时每秒重试落盘。

### 3.2 USB 复合接口、固件 `ARCDECK_PRIME_KEYS` 差异与协议

- **USB 复合枚举（9 接口：3 CDC + 3 HID，端点地址完全不变）**：VID **`0xAFF1`**、PID **`0x52A5` (1P) / `0x52A6` (2P)**（由 `boot_role` 启动锁定），序列号取自 `pico_get_unique_board_id_string`。
- **`ARCDECK_PRIME_KEYS=OFF` vs `ON` 编译开关实证差异**：
  - 两种构建的 USB 配置描述符、3 CDC + 3 HID 接口编号、端点地址、PSoC 处理逻辑、引脚定义、Flash 双槽结构及 `0xF0` 内部名称（`"Curva RP2040-Zero"`）**完全一致**。
  - `ON` 仅改变两处身份标识：1）`usb_descriptors.c` 字符串索引 2（`iProduct`）由 `"Curva RP2040-Zero"` 变为 **`"ArcDeck Prime Zero Keys"`**；2）`main.c` 管理命令 `1`（`info`）JSON 末尾追加 **`,"touchBackend":"prime"`**。

| 接口 | Windows 标识 / 名称 | 端点 | 承担协议与报文格式 |
|---|---|---|---|
| **CDC 0** | `MI_00` / 接口 0,1 / `Curva Game` | `0x81`, `0x02`/`0x82` | 历史游戏串口：`0x11` 心跳（1ms 发 14B `FF 01 0A btn[3] touch[7] 0A`）、`{STAT}`/`{HALT}` 启停 9B 5-bit 打包触摸流 `0x28 touch[7] 0x29`、`{L...}`/`{R...}`/`{RSET}`、旧阈值/映射/延迟/灯光命令 |
| **CDC 1** | `MI_02` / 接口 2,3 / `Curva Management` | `0x83`, `0x04`/`0x84` | 自有 **管理协议 v1**（`115200` 虚拟波特率），Studio 唯一连接口 |
| **CDC 2** | `MI_04` / 接口 4,5 / `Curva Lighting` | `0x85`, `0x06`/`0x86` | 游戏灯光串口：`0xE0` + `0xD0` 转义 + `sum8`；与 `UART1`（`GP20/21`）各有独立 parser（`lp[0]`, `lp[1]`） |
| **HID 0** | 接口 6 / `Curva Keys` | `0x87` (16B) | 14B 键码数组键盘报告（`Usage 0x00..0xDD`，logical max=221）；`maintenance || game_busy` 时抑制输出 |
| **HID 1** | 接口 7 / `Curva Mai Input` | `0x88` (24B) | `Usage Page 0xFFCA / Usage 0x01`，24B Input 无 Report ID，每 3ms 上报：`[0]` 8 主键、`[1]` 6 功能键(`&0x3F`)、`[2..3]` `io_sequence`(u16le)、`[4..8]` 34 路触摸紧凑位图（维护模式下清零） |
| **HID 2** | 接口 8 / `Curva Mai Command` | `0x09`/`0x89` (64B) | `Usage Page 0xFFCA / Usage 0x02`，64B Input/Output 无 Report ID；线上帧 `FF cmd len payload... sum8`；支持 `0x11` 心跳、`0x14`（24/25/32/56B 渐变）、`0x15`（24B 广告灯缓存）、`0x16`（3B PWM）、`0xF0`（板卡信息） |

- **管理协议 v1（`CDC 1`）与 PSoC 触摸链**：
  - 帧格式：`'C''V' + ver(1) + cmd + seq(1..254) + len(u16le<=256) + payload + CRC16-CCITT-FALSE(u16le)`，分片超时 200ms，5 秒管理租约与 `CDC 1` DTR 下降/卸载保护；命令 `1～16` 与 `0x40` 主动快照同 `alpha.11`/`alpha.4`。
  - PSoC 输入（`core.c`）：`psoc_format=0` 为 `00 00 + 34×u16le`（无校验，错帧需 `>100μs` 空闲重同步）；`psoc_format=1` 为 `00 + 68B + sum8`；波特率支持 `230400` / `222222`；100ms 断流释放；A/D 区动态峰值释放与 B/C/E 区 `fmaf(0.8, 0.2)` 基线跟随（与 v1.6.1 6000 帧回放 100% 一致）。

### 3.3 新增 `arcdeck_io.dll` 导出接口、通信方式与游戏集成状态（`io/`）

- **导出 ABI（14 个 `extern "C"` 函数，PE32+ x64，`mai2_io_get_api_version() == 0x0102`）**：
  - 初始化与轮询：`mai2_io_init()`、`mai2_io_poll()`、`mai2_io_led_init()`、`mai2_io_touch_init(MaiTouch cb)`（`void (__cdecl *)(uint8_t player, const uint8_t *seven_bytes)`）。
  - 输入读取：`mai2_io_get_opbtns(uint8_t *out)`、`mai2_io_get_gamebtns(uint16_t *p1, uint16_t *p2)`、`mai2_io_touch_update(uint8_t p1, uint8_t p2)`。
  - 灯效输出：`mai2_io_led_gs_update(uint8_t idx, const uint8_t *rgb_speed)`（32B 输入按 `game_lights()` 转 56B `0x14` 指令）、`mai2_io_led_billboard_set(uint8_t idx, const uint8_t *rgb)`（扩展 8×RGB 至 `0x15`）、`mai2_io_led_set_fet_output(uint8_t idx, const uint8_t *pwm)`（3B 至 `0x16`）。
  - 空操作（对齐 `affine_io.dll v1.2.0-rc.2`）：`mai2_io_touch_set_sens()`、`mai2_io_led_cam_set()`、`mai2_io_led_dc_update()`；**不导出 `aime_io_*`（不接管读卡器）**。
- **按键与边沿语义（`GameButtons::update`）**：
  - 合并 1P/2P 板的 `functions`（bit0=Test、bit1=Service、bit2=Coin 仅上升沿单帧脉冲、`bit4/bit5` 分别映射至 P1/P2 `bit8` 构成 9 位玩家按键）并叠加键盘 `VK_F1`/`VK_F2`/`VK_F3`。
- **双链路通信与保守配对机制**：
  - **绑定读取**：加载 `%LOCALAPPDATA%\ArcDeck\p1.ini` 与 `p2.ini`（严格校验 `serial=<16位大写HEX>\nprime=<位置或空>\n`）；若两角色 `prime` 位置相同则禁止启动 `prime_loop`。
  - **设备发现（`discover_loop`, 500ms）**：通过 `SetupDi`/`CM_*`/`HidD_*` 枚举 `VID_AFF1&PID_52A5/52A6`（`MI_02` 管理 COM + `MI_07`/`MI_08` `0xFFCA` HID，检测产品串 `"ArcDeck Prime Zero Keys"`）与 `VID_0416&PID_1100` PRIME CDC；记录各自 `DEVINST` 位置属性（`DEVPKEY_Device_LocationPaths` 索引 37）与直接父级 `USBHUB`/`USBHUB3` 位置。
  - **保守路由（`choose`）**：每角色仅当唯一候选时自动选定 RP2040（有绑定时按 `serial` 精确锁定）；**绝不因“同根控制器/同 Hub 发现 PRIME”而自动把 Curva 改为 Prime**；PRIME 必须显式绑定精确 USB 位置且全局唯一不冲突才启用 `prime_loop`。
  - **PRIME CDC 串口链（`prime_loop`）**：独占打开绑定的 PRIME COM 口（`CBR_9600` 8N1、DTR 启用、清 RX、写 `{STAT}`），解析 9B 帧 `'(' d0..d6 ')'`（7 字节各低 5 位打包，第 7 字节掩码忽略 bit7 `0x80`、`zones[6] &= 0x0f`）；100ms（`stale_ms`）未更新全释放；1000ms 无有效帧关闭并每 500ms 重开原位置；无退出回调，进程退出由 Windows 回收句柄。
  - **RP2040 HID 链（`player_loop`, 5ms 节拍）**：读取 `MI_07` 25B 报告（1B Report ID `0` + 24B 载荷，要求 `bytes[2] < 0x40`，100ms 超时清零），向 `MI_08` 65B 报告发送 250ms 心跳 `0x11` 及去重灯效 `0x14/0x15/0x16`；按 `player.enabled`（`mai2_io_touch_update`）向游戏回调输出 7B 触摸数据（停用时发送一次全零释放帧）。
  - **进程间实时状态共享内存**：为已锁定板创建 `Local\ArcDeckIOv1_<SERIAL>`（8B），原子写入 `(GetTickCount64() << 2) | (prime.online << 1) | hid.online`；`ArcDeckDiscover.exe` 读回校验 `<1000ms` 鲜活度供 Studio 展示。
- **游戏侧集成状态**：已通过 Windows x64 `ctypes` ABI 加载与并发回调测试（`arcdeck_abi_test.py`），尚未接入独立游戏副本（需 Segatools 风格加载器支持 `0x0102` 并在 `[mai2io]` 指定 `path=arcdeck_io.dll`）进行实机验证。

### 3.4 配置持久化与 UF2 流程

- **RP2040 配置布局（121B）与双扇区 Flash 轮换**：末尾 `0x1FE000` / `0x1FF000` 双 4KiB 扇区轮换（`config_guard.ld` 断言 `__flash_binary_end <= 0x101fe000`），每页存主记录 `CVR1`(0..136)、灯光子记录 `LTP1`(140..155)、PSoC 速率子记录 `CVU1`(160..171)；写前关中断擦写并回读校验。
- **桌面端存储与导入导出**：`preferences.json` 原子写于 `userData`；游戏绑定文件 `p1.ini`/`p2.ini` 原子写于 `%LOCALAPPDATA%\ArcDeck\`；支持旧 `v0.8b` INI、新版完整 INI 与 schema-1 JSON。
- **UF2 本地更新**：`validateUF2` 核对 `.uf2.json` SHA-256、连续 512B 块、`0x10000000..0x101FE000` 地址范围 → `enter-boot` 写 `expectedUpdate` 后发命令 8 `"BOOT"` → 校验盘符根目录 `INFO_UF2.TXT`（含 `Board-ID: RPI-RP2` 与 `UF2 Bootloader`）→ 写入 `CURVA.UF2` → 重连自动比对 `serial` 与 `version`。

### 3.5 全模块完成度与验证边界矩阵

| 模块 | 实现状态 | 已验证内容（软件 / ABI / 构建） | 未实测边界（需实物 / 真机验收） |
|---|---|---|---|
| **ArcDeck IO (`arcdeck_io.dll` & `ArcDeckDiscover.exe`)** | 已实现（`0x0102`） | `arcdeck_core_test.exe`（PRIME 9B 帧拆分/噪点/100ms 过期、HID 隔离、灯效、`GameButtons`、保守配对）与 `arcdeck_abi_test.py`（PE32+ 导出表 14 项、`0x0102`、指针越界保护、回调使能）全通过 | 真实游戏加载器（1P/2P、投币沿触发、长按/多点/近阈值）、真实 PRIME 2.47 CDC 串口与 RP2040 HID 并发枚举、拔插恢复与串口无争抢 |
| **ArcDeck Studio (`0.1.0-alpha.12`)** | 已实现（含便携包） | 10 套 45 项 Node 测试（含 `arcdeck-discovery.test.cjs` 6 项）；打包前及解压便携版 `ArcDeckStudio.exe --smoke-test`（`studio-final-smoke` & `portable-unzipped-smoke`）全通过 | 真实 `ArcDeckDiscover.exe` 枚举多套 Curva+Prime、真实 USB Hub 树、真实 UAC 提权改号与重启后识别、竖屏物理屏幕对齐 |
| **RP2040 固件（`OFF` / `ON`）** | 已实现（源码验证构建） | `firmware-OFF` 与 `firmware-ON` Release 编译均通过 `usb_layout_test.py`（9 接口/13 端点/`0xFFCA` 无 Report ID）；`core_test`/`lighting_test`/`status_led_test`/`io_compat_test`/`cross_wire`/`touch_replay`（6000 帧 100% 一致）全通过 | 实物上电枚举 `"ArcDeck Prime Zero Keys"`、PSoC 真实波形与 230400/222222 误码率、GP3/GP4-6 负载与发热、Flash 擦写掉电 |

---

## 4. 已知 Bug / 历史遗留坑与风险边界

### 4.1 `alpha.12` / `io/` / `firmware-ON/OFF` 新增风险与约束

1. **双路线真机与游戏联调全量未实测**：Curva 与 Prime 真实 USB 树、双人同 Hub、100ms 释放与重连、WS2812/PWM 实机表现及游戏对 `0x0102` 的实际调度均尚未验证（见 `docs/ARCDECK_ALPHA12.md` 验收清单）。
2. **PRIME 无序列号导致的位置绑定脆性**：PRIME 2.47 不提供 USB 序列号，只能按物理 USB 位置匹配；**更换 USB 物理口必须重新确认绑定，同一物理口换插另一块同型号 PRIME 无法靠软件区分**；因该批次未实机确认内置 Hub 签名，禁止以“同 Hub”自动初配。
3. **PRIME CDC 独占冲突与无退出回调**：游戏期间若同时开启原厂 PRIME 控制中心 HID 实时诊断会与 CDC 报告互斥；`mai2io` 协议无关闭回调，**在 Studio 修改游戏绑定后必须重启游戏进程生效**，退出清理依赖 Windows 关闭串口句柄。
4. **`mai2_io` 功能范围与空操作**：`arcdeck_io.dll` 只提供 `mai2io`，**不替代 `[aimeio]` 读卡**；`mai2_io_touch_set_sens`、`mai2_io_led_cam_set`、`mai2_io_led_dc_update` 为空实现；Prime 模式不提供实时触摸强度、校准或旧版 COM 改号向导。
5. **构建脚本、固件版本与工程细节技术债**：
   - **固件发布与打包脚本未随 `alpha.12` 同步升级**：`work/ArcDeck/release/firmware/` 仍仅存旧 `alpha.4` UF2（文档明确注明仅供清单兼容测试，**不是本次发布固件**），而 `firmware-OFF`/`firmware-ON` 尚未生成独立命名与 `.uf2.json` 清单。`scripts/package-artifacts.py` 仍硬编码归档名 `CurvaStudio-*`/`CurvaRP2040-*`；`scripts/package-handoff.py` 校验 `docs/BASELINE_CURRENT.json`（目前仍停留在 `2026-10-26` / `alpha.11`），直接运行会断言失败。
   - **品牌残留与包体积小债**：`desktop/src/main.cjs` 仍留有 `curva-studio-smoke-` 临时目录及 `curva.ini`/`curva-capture.csv` 默认文件名；`firmware/src/main.c` `0xF0` 回复内部板名仍为 `"Curva RP2040-Zero"`；`release/desktop-0.1.0-alpha.12/.../app.asar.unpacked/@serialport/bindings-cpp/prebuilds/` 携带了非 `win32-x64` 的多平台 `.node` 预编译文件；`work/` 下残留早期 `work/arcdeck_io.dll`（460,288 B），使用时须认准 `outputs/arcdeck_io.dll`（461,824 B）。

### 4.2 保留的历史硬件、接线、电气与协议遗留坑（`2026-10-26`）

1. **H3 vs CN9 引脚反序（高危烧板风险）**：PSoC `H3`（`1=+5V, 2=UART_TX, 3=GND, 4=XRES`）与原主板 `CN9`（`1=XRES, 2=GND, 3=UART_RX, 4=+5V`）**完全反序，严禁按针号直连**，须按信号交叉接线并实测 `GP2` XRES 复位极性。
2. **3.3V 不耐 5V 与电源防倒灌**：RP2040 GPIO 不耐 5V，5V 供电 `CH340N` 的 TX 电平不可假定为 3.3V，`GP3` 5V WS2812 建议加电平缓冲，`GP4/5/6` 禁止直驱灯带负载；`VBUS` 与 `VSYS` 直连，外接 5V 须防倒灌且严禁并联外部 3.3V 稳压；`GP20/21` 位于底部焊盘；仿制板须首件核实 2MB Flash、12MHz 晶振与 GP16 RGB 颜色序。
3. **PSoC 时序、波特率与状态灯陷阱**：`psoc_format=0` 无校验和，错帧依赖 `>100μs` 空闲恢复；G431 v1.6.1 为 `222222` 而旧样本为 `230400`（相差 ~3.7%，默认 `230400`），须用逻辑分析仪实测定夺；230400 8N1 传 70B 线耗时约 `3.04ms`（`HID 1` 上报周期 `3ms`）；GP16 蓝灯仅表明 100ms 内收到对齐帧，不保证无隐性误码。
4. **历史兼容限制与代码债**：`[Latency]` 与 `0x12`/`0x13` 不参与扫描延迟也不落盘；改 `1P/2P` 保存后须手动复位才改变 USB PID；旧 `v0.8b` INI 无法表达停用阈值 `65535`；无逐路按键接线检测与 UI 级 `key[0..7]`/逐路 `activeHigh`/`debounceMs` 编辑；固件管理命令 `13`/`16` 均调 `save_record(&persisted_config)` 并同时清除 `light_dirty` 与 `link_dirty`；无 Windows 代码签名、无在线更新、无固件双分区自动回滚，刷写 `RPI-RP2` 一次仅可接一块板。

---

## 5. 本地启动与测试 / 构建命令

> 以下命令以源码根目录 `C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\work\ArcDeck` 为基准；未在 PATH 全局安装的工具复用本机已验证的 `2026-10-26\new-chat\work` 工具链（Node `>=22.12.0`、Python `3.12+`、`.NET Framework64 v4.0.30319/csc.exe`、Zig `0.15.2`、Pico SDK `2.2.0`、xPack Arm GCC `15.2.1-1.1`、CMake `4.4.4`、Ninja `1.13.2`）。

### 5.1 构建 `arcdeck_io.dll`、`ArcDeckDiscover.exe` 与运行 ABI / 核心测试

```powershell
Set-Location "C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\work\ArcDeck"
$zig = "C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work\zig\zig-x86_64-windows-0.15.2\zig.exe"

# 1. 编译 desktop/native/bin/ArcDeckDiscover.exe、io/out/arcdeck_io.dll 及 arcdeck_core_test.exe（自动执行核心测试）
.\io\build.ps1 -Zig $zig -Output .\io\out

# 2. Windows x64 真实 LoadLibrary / 14 项 mai2_io 导出 / 0x0102 ABI / 并发回调测试
python .\tests\arcdeck_abi_test.py .\io\out\arcdeck_io.dll
```

### 5.2 上位机依赖恢复、开发启动、45 项测试、烟测与打包

```powershell
Set-Location "C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\work\ArcDeck\desktop"

# 1. 首次恢复依赖、Electron 45 二进制与编译 CurvaComHelper.exe（含纯内存 --self-test）
npm.cmd ci --include=dev
node node_modules/electron/install.js
node native/build.cjs

# 2. 启动开发模式 ArcDeck Studio
npm.cmd start

# 3. 运行全部 10 套 / 45 项 Node 单元测试（含 arcdeck-discovery.test.cjs）
npm.cmd test

# 4. 开发态离屏 GUI 冒烟测试（不修改真实 COM 口或绑定文件）
& '.\node_modules\electron\dist\electron.exe' . --smoke-test

# 5. 构建 Windows x64 便携目录至 ../release/desktop-0.1.0-alpha.12/ArcDeckStudio-win32-x64/
#    注意：打包前请先执行 5.1 确保 desktop/native/bin/ArcDeckDiscover.exe 为最新
npm.cmd run package
```

**打包后便携版 `ArcDeckStudio.exe` 离屏 GUI 冒烟验证（防控制台中文乱码）**：

```powershell
Set-Location "C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\work\ArcDeck"
@'
import subprocess
from pathlib import Path
root = Path.cwd()
exe = root / 'release/desktop-0.1.0-alpha.12/ArcDeckStudio-win32-x64/ArcDeckStudio.exe'
r = subprocess.run([str(exe), '--smoke-test'], cwd=root/'desktop', capture_output=True, timeout=150)
log = (r.stdout + r.stderr).decode('utf-8', errors='replace')
Path('smoke-alpha12.log').write_text(log, encoding='utf-8')
print(log)
raise SystemExit(r.returncode)
'@ | python -
```

### 5.3 固件双变体（`ARCDECK_PRIME_KEYS=OFF/ON`）构建与 C/Python 回归验证

```powershell
Set-Location "C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\work\ArcDeck"
$tools = "C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work"
$cmake = "$tools\build-python\cmake\data\bin\cmake.exe"
$env:PICO_SDK_PATH = "$tools\pico-sdk"
$env:PICO_TOOLCHAIN_PATH = "$tools\toolchain\xpack-arm-none-eabi-gcc-15.2.1-1.1\bin"

# 1. 分别配置与构建 Curva Zero (OFF) 与 Prime Zero Keys (ON) 固件，并用 usb_layout_test.py 校验 ELF
foreach ($mode in @('OFF', 'ON')) {
  $buildDir = "C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\work\firmware-$mode"
  & $cmake -S firmware -B $buildDir -G Ninja `
    -DPICO_BOARD=waveshare_rp2040_zero -DCMAKE_BUILD_TYPE=Release `
    -DCMAKE_MAKE_PROGRAM="$tools\build-python\bin\ninja.exe" `
    -Dpioasm_DIR="$tools\pico-tools\pioasm" `
    -Dpicotool_DIR="$tools\picotool\picotool" `
    "-DARCDECK_PRIME_KEYS=$mode"
  & $cmake --build $buildDir --parallel 8
  python tests/usb_layout_test.py "$buildDir\curva_rp2040.elf"
}

# 2. C11 单元测试、跨语言线格式校验与 6000 帧 v1.6.1 触摸参考回放
$chk = "C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio\work\protocol-test-bin"
$zig = "$tools\zig\zig-x86_64-windows-0.15.2\zig.exe"
New-Item -ItemType Directory -Force -Path $chk | Out-Null
& $zig cc -std=c11 -Wall -Wextra -Werror -I firmware/src tests/core_test.c firmware/src/core.c -o "$chk\core_test.exe"; & "$chk\core_test.exe"
node tests/cross_wire.cjs "$chk\core_test.exe"
& $zig cc -std=c11 -Wall -Wextra -Werror -I firmware/src tests/lighting_test.c firmware/src/lighting.c firmware/src/core.c -o "$chk\lighting_test.exe"; & "$chk\lighting_test.exe"
& $zig cc -std=c11 -Wall -Wextra -Werror -I firmware/src tests/status_led_test.c firmware/src/status_led.c firmware/src/core.c -o "$chk\status_led_test.exe"; & "$chk\status_led_test.exe"
& $zig cc -std=c11 -Wall -Wextra -Werror -I firmware/src tests/io_compat_test.c firmware/src/io_compat.c firmware/src/core.c -o "$chk\io_compat_test.exe"; & "$chk\io_compat_test.exe"
& $zig cc -std=c11 -Wall -Wextra -Werror -I firmware/src tests/touch_replay.c firmware/src/core.c -o "$chk\touch_replay.exe"
python tests/touch_reference_test.py "$chk\touch_replay.exe"
```

> 注：`scripts/build-firmware.ps1` 会默认向 `release/firmware/` 写入旧命名 UF2，且 `scripts/package-artifacts.py` / `scripts/package-handoff.py` 尚未适配 `ArcDeckStudio` / `arcdeck_io.dll` / `alpha.12` 基线清单，发布归档前需先同步更新脚本与 `docs/BASELINE_CURRENT.json`。

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "rg --files --hidden -g '"'!**/.git/**'"' -g '"'!**/node_modules/**'"' -g '"'!**/dist/**'"' -g '*AGENTS.md' -g '*CMakeLists.txt' -g '*package.json' -g '*build.zig*' -g '*Discover*' -g '*Manifest*' -g '*manifest*' -g '*usb*' -g '*protocol*' -g '*font*' -g '*FwMeta*' -g '*README*' -g '*.ps1' -g '*.cmd' -g '"'!**/third_party/**'"'" in C:\Users\admin\Documents\ArcDeck Studio
 exited 1 in 0ms:
rg : 无法将“rg”项识别为 cmdlet、函数、脚本文件或可运行程序的名称。请检查名称的拼写，如果包括路径，请确保路径正确，然后再试一次。
所在位置 行:2 字符: 1
+ rg --files --hidden -g '!**/.git/**' -g '!**/node_modules/**' -g '!** ...
+ ~~
    + CategoryInfo          : ObjectNotFound: (rg:String) [], CommandNotFoundException
    + FullyQualifiedErrorId : CommandNotFoundException
 

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content -LiteralPath '.trimind/PROJECT_BRIEF.md' -Encoding UTF8 -TotalCount 49; Get-ChildItem -Force -Name; Get-ChildItem -LiteralPath 'third_party/webview2/build/native' -Name -ErrorAction SilentlyContinue; Get-ChildItem -LiteralPath 'C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work/ArcDeck' -Force -Name" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
# ArcDeck Studio / Curva RP2040-Zero 项目交接简报

> 整理日期：2026-11-28（现行主基线：`2026-11-27`；历史参考基线：`2026-10-26`）  
> 实证来源：`C:\Users\admin\Documents\Codex\2026-11-27\arcdeck-studio`（`outputs/` 与 `work/ArcDeck/` 全量源码、文档、构建与校验产物）及 `C:\Users\admin\Documents\Codex\2026-10-26\new-chat\outputs`（`Curva-RP2040`、`Hub-v1.6.1-IO-analysis` 与硬件移植/审查方案）

---

## 1. 项目定位与核心功能

### 1.1 演进脉络与双硬件路线定位

本项目由 `2026-10-26` 的 **Curva-RP2040 / Curva Studio (`0.1.0-alpha.11` / 固件 `0.1.0-alpha.4`)** 演进为 `2026-11-27` 的 **ArcDeck Studio (`0.1.0-alpha.12`) + ArcDeck IO (`arcdeck_io.dll`, ABI `0x0102`)** 现行主基线。核心目标是用低成本 **Waveshare RP2040-Zero** 主控承担按键与灯效，并同时支持两套触摸架构：

| 实体 / 路线 | 定位与职责 | 与当前基线的关系 |
|---|---|---|
| **ArcDeck Studio + ArcDeck IO**（`2026-11-27/work/ArcDeck/` 与 `outputs/`） | **现行主源码与交付基线**：品牌由 `Curva Studio` 升级为 `ArcDeck Studio`；新增自研 C++20 `io/` 模块提供 `arcdeck_io.dll`（`mai2io 0x0102`）与 `ArcDeckDiscover.exe`，实现“配置控制台”与“游戏运行时 IO”解耦 | 统一管理 **Curva Zero** 与 **Prime Zero**；Studio 仅被动发现或按需连接 `MI_02` 管理口，玩游戏无需开启 Studio |
| **Curva Zero 路线**（沿用 PSoC） | 原 RP2040-Zero + 原装 PSoC (`CY8C4025AZI-S413`) 触摸板（硬件、电极与 PSoC 固件完全不动） | `arcdeck_io.dll` 默认经 RP2040 `FFCA` HID（`MI_07`/`MI_08`）获取 PSoC 触摸、按键与灯控；单一角色候选自动选择，多板需绑定序列号 |
| **Prime Zero 路线**（新增 PRIME CDC） | RP2040-Zero（8 主键 + 6 功能键 + 16 颗 WS2812 + 3 路 PWM + 心跳）+ 原厂 **PRIME 2.47 CDC** 触摸板（`VID_0416&PID_1100`） | 固件可通过 `-DARCDECK_PRIME_KEYS=ON` 声明 Prime 身份（亦可在 Studio 手动绑定旧身份板）；`arcdeck_io.dll` 直接以 `9600 8N1` 独占读取 PRIME CDC `{STAT}` 9B 帧，Studio 不占用 PRIME 串口 |
| **Curva-RP2040 `alpha.11 / fw alpha.4`**（`2026-10-26/outputs/Curva-RP2040/`） | 上一阶段基线，确立 RP2040-Zero 引脚映射、管理协议 v1、灯光策略、GP16 状态灯与 `FFCA/1` `FFCA/2` HID 报告 | 其核心协议、触摸算法、灯光、COM 改号及 UF2 校验逻辑完整保留在 `ArcDeck` 中 |
| **Hub v1.6.1 & Affine IO**（`2026-10-26/outputs/Hub-v1.6.1-IO-analysis/`） | 静态逆向与仿真参考：`Curva_G431_2607220629.bin`（82,000 B）与 `affine_io.dll`（`v1.2.0-rc.2` / `0x0102`，361,984 B） | 分别作为 34 路触摸算法、HID 协议及 `arcdeck_io.dll` `0x0102` ABI/回调语义的行为参照；第三方二进制与提取代码不进入交付包 |
| **原 STM32G431 / Universals Hub 0.2.6** | `QHPaeek/Mai_stm32`、`Curva_G431_2808281831.bin`、`curva_test_v0.8a.exe` 及本机 Tauri/React 上位机静态参考 | 仅作历史协议与 9:16 竖屏交互对照；**未复用** STM32 HAL/FreeRTOS、Universals Hub 资源或云服务；工作区 `C:\Users\admin\Documents\ArcDeck Studio` 目前仅含 `.trimind` 简报 |

### 1.2 现行版本基线与产品阶段（2026-11-27）

- **上位机**：`ArcDeck Studio` **`0.1.0-alpha.12`**（Windows x64 / Electron `45.0.0`）
- **游戏 IO DLL**：`arcdeck_io.dll`（`mai2io` API **`0x0102`**，14 个导出函数，Windows x64）
- **主控固件源码**：`0.1.0-alpha.4`（Pico SDK `2.2.0` / C11 / 2MB Flash / 12MHz 晶振；新增 CMake 编译开关 `ARCDECK_PRIME_KEYS=OFF|ON`）
- **协议与能力声明**：`protocol: 1`、`schema: 1`、`lightingPolicy: 1`、`touchModel: 161`、`ioHid: 1`、`psocLink: 1`；`ARCDECK_PRIME_KEYS=ON` 时追加 `"touchBackend":"prime"`
- **产品阶段**：**Windows x64 开发验证预览版**（未代码签名、未部署到真实游戏目录、未刷写实物开发板）。在 `2026-10-26` 原型（目标 2～3 套首件验证后再评估 10～50 台小批量）的基础上完成软件、ABI 与模拟回归，**尚未经过任何真机接线、PRIME 实物联调或真实游戏实测，严禁直接作量产定版**。

### 1.3 核心软硬件功能

- **硬件引脚蓝本（Waveshare RP2040-Zero，两版固件引脚完全一致）**：
  - `GP1`（`UART0 RX`, `230400`/`222222` 8N1）：Curva 模式接收 PSoC 触摸流；`GP2`：PSoC `XRES`（上电低 10ms 后拉高）。
  - `GP3`：16 颗外部 WS2812B（8 主键 × 2 颗，GRB，PIO0 SM0 + DMA）；`GP4/5/6`：Body / Ext / Side 框体灯 PWM（高有效，须接外部 MOS 驱动）。
  - `GP7～GP14`：8 路主按键；`GP0, GP15, GP26～GP29`：6 路功能键（默认内部上拉低有效，支持逐路 `activeHigh` 位掩码与 `0～20ms` 去抖，默认 2ms）。
  - `GP20/21`（底部焊盘，`UART1` `115200` 8N1）：可选 CH340 备用灯控串口；`GP16`：板载 WS2812 状态灯（无有效 PSoC 帧 10% 红常亮 `26/255`；100ms 内有有效帧 4s 蓝色呼吸 `2～26/255`）；`GP22` 未启用。
- **上位机（ArcDeck Studio `alpha.12`）**：
  - **设备识别与游戏绑定**：集成 `ArcDeckDiscover.exe` 每 2 秒轮询 Windows USB 树与游戏共享内存态，顶部动态呈现 `Prime Zero` / `Curva Zero` 型号与按键/触摸独立状态；设置页新增 **ArcDeck IO 游戏绑定**，以二次弹窗确认将 `serial` 与 `prime` USB 位置写入 `%LOCALAPPDATA%\ArcDeck\p1.ini`/`p2.ini`。
  - **设备概览 / 参数与映射 / 诊断 / 固件更新**（沿用并按后端隔离）：9:16 竖屏最大化贴底居中圆盘、34 区 SVG 单选与区块内 1～999 灵敏度直改（400ms 防抖/回车/Esc）、6 路功能键点击监听重绑、表格多选批量修改与 0～33 映射自动互换、1P/2P 切换、旧/新版 INI 与 schema-1 JSON 导入导出、3000 帧 Raw/Baseline 波形与 UTF-8 BOM CSV 导出、UF2 + `.uf2.json` 校验与 `BOOTSEL` 刷写流程。**当连接 `Prime Zero` 时，自动禁用校准、阈值/映射编辑、PSoC 格式/速率、COM 改号向导及波形录入**。
  - **灯光与 COM 适配**：设备端独立灯光策略（连接检测 + 不休眠单色/呼吸/渐变 + 1～30 分钟休眠，1～20% 亮度，二维 HSV 调色盘 + HEX/RGB）及异步延后保存；Curva 模式保留 `CurvaComHelper.exe` UAC 一键改号（1P `COM3`/`COM21`、2P `COM4`/`COM22`、管理 `COM30+`）。
- **游戏 IO 运行库（`arcdeck_io.dll`）**：
  - 免 Studio 后台独立运行，同时兼容 Curva HID 触摸与 PRIME CDC 串口触摸（`9600 8N1` `{STAT}`），100ms 超时全释放，每 250ms 发送 `0x11` 心跳、按版本差异发送 `0x14` 渐变灯效/`0x15` 广告灯/`0x16` PWM，并通过 `Local\ArcDeckIOv1_<SERIAL>` 共享内存向 Studio 汇报运行状态。

### 1.4 发布与构建产物清单

#### A. `2026-11-27/arcdeck-studio` 主交付与验证产物

| 分类 | 文件 / 目录路径（相对 `2026-11-27/arcdeck-studio/`） | 大小 (Bytes) | SHA-256（实测核验） | 说明 |
.git
.trimind
desktop
docs
firmware
io
licenses
release
scripts
tests
third_party
.gitignore
ARCDECK_ROUNDTABLE_HANDOFF.md
LICENSE
README.md
THIRD_PARTY.md
arm64
include
include-winrt
x64
x86
Microsoft.Web.WebView2.targets
desktop
docs
firmware
io
licenses
release
scripts
tests
.gitignore
LICENSE
README.md
THIRD_PARTY.md

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$lines = Get-Content -LiteralPath '"'ARCDECK_ROUNDTABLE_HANDOFF.md' -Encoding UTF8; "'$lines | Select-String '"'"'^#{2,4} '"'; "'$lines | Select-String '"'"'^### 8'"\\.1' -Context 0,46" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 23ms:

## 第 1 章 执行摘要、已拍板决策与全局红线
### 1.1 项目目标
### 1.2 已拍板核心决策清单（圆桌直接遵守，不重复推翻）
### 1.3 本机目录与离线工具链清单
## 第 2 章 现行基线全量盘点与实证缺陷清单
### 2.1 模块清单与精确字节规模
### 2.2 实证缺陷与代码债精准定位表（改造清单）
## 第 3 章 硬件架构、GPIO 可配置重构与 `PSOC_4025_34_V3` 审图结论
### 3.1 双硬件方案系统拓扑
### 3.2 RP2040-Zero 默认 GPIO 分配与 `board_pins.h` 集中重构规范
### 3.3 `PSOC_4025_34_V3` PCB、原理图与 HEX 固件全量审图实证
## 第 4 章 RP2040 固件工程与完整协议规范
### 4.1 USB 设备描述符布局（3 CDC + 3 HID，共 9 个 USB 接口）
### 4.2 管理协议 v1（CDC1 `'CV'` 帧）、配置与快照字节布局
### 4.3 Flash 双扇区布局与游戏 HID 协议
### 4.4 Curva PSoC 核心触摸算法（G431 v1.6.1 精确移植）
### 4.5 【新增规范】UF2 `.rodata` 内嵌自识别结构设计
## 第 5 章 PRIME 2.47 静态逆向全量协议与核心算法规范
### 5.1 USB 枚举与无序列号实证
### 5.2 HID 厂商命令帧与完整命令字速查表
#### PRIME AP 模式完整命令字矩阵（对齐 `prime_center.pyc` + `PrimeTouch2.47.bin` 分发表 `0x0800EAFC`）
### 5.3 PRIME Shaping 定点算法、`ZoneOptimiser` 与预设档位
### 5.4 CDC 游戏流协议与互斥状态机陷阱
### 5.5 Bootloader (`0x2101`) 烧录协议与 **MD5 双模强制校验规范**
#### PRIME 固件更新强制 MD5 白名单校验规范（贯彻决策 D3）
## 第 6 章 Studio 统一控制台、显隐隔离矩阵与原生助手扩展设计
### 6.1 统一交互哲学：设计规范不变 + 双套机制严格显隐
### 6.2 页面级 UI 控件显隐与严格隔离矩阵
### 6.3 原生辅助工具 `ArcDeckDiscover.exe` 扩展设计
### 6.4 同 Hub 免绑定规则、双 P 四类混搭与 `arcdeck_io.dll` 路由状态机
### 6.5 前端通信抽象（预留未来 Web 基础调参双并行口子）
## 第 7 章 安装包极致轻量化方案（已拍板 WebView2 路线 `< 15 MB`）
### 7.1 当前体积拆解详单（实测字节）与字体保留承诺
### 7.2 已选定轻外壳架构（WebView2 `< 15 MB`）与运行库缺失自检规范
## 第 8 章 三方 AI 圆桌评审清单、并行分工建议与验收门禁
### 8.1 必审圆桌议题清单（部分已拍板，聚焦待定技术细节）
### 8.2 三角色并行分工方案（冻结契约后即可在 `C:\Users\admin\Documents\ArcDeck Studio\` 同步开工）
### 8.3 阶段里程碑与本地可复现验收门禁
> ### 8.1 必审圆桌议题清单（部分已拍板，聚焦待定技术细节）
  
  > [!NOTE]
  > 用户已明确拍板：**采用路线 II（WebView2 轻外壳 `< 15 MB`）+ WebView2 缺失弹窗跳转微软官网 + 100% 保留 `ZCOOLKuaiLe`/`Fredoka` 可爱字体 + 全四类双 P 混搭及双
 `1P` 一键分 P 向导**；且 **PRIME `0x5B` 长度差异与离线 Manifest 方案**授权按工程最佳实践直接定稿。圆桌会议重点评审以下技术落地细节：
  
  1. **WebView2 轻量宿主选型拍板**：前端原封不动走 `index.html + style.css + renderer.js`，外层原生宿主在 **「纯 Zig/C++20 Win32 + WebView2 SDK 直
接合并 `ArcDeckDiscover`（无 Rust 工具链依赖、与 `io/` 完全同语言）」** 与 **「Rust/Tauri v2 + Sidecar `ArcDeckDiscover`」** 间二选一拍板（推荐前者，沿用本机
已验证的 Zig `0.15.2` + Windows SDK 零新增大型工具链！）。
  2. **`NotoSansSC.woff2` 字符集裁剪范围**：决定保留 `NotoSansSC` 原文件（总包仍在 `~10-15 MB` 级）还是用本机 `font-tools`（`fontTools.subset`）裁剪至常
用 ~7000 汉字 + UI 全符号，同时严格验证 `ZCOOLKuaiLe.woff2` 与 `Fredoka.woff2` **原封不动零改动**。
  3. **PRIME `0x5B (CMD_TP_A_DELAY_ALL)` 字节长度核对**：静态反汇编 `PrimeTouch2.47.bin` 分发表项 `0x0800EC7C` 含字面长度 `16`，而 `prime_cent
er.pyc` 预期为 `17`（`retcode + 8×u16`），由固件/逆向负责方核对 `0x08006791` 并在主机侧实现 **`16` 或 `17` 兼容容错**。
  4. **PRIME 离线 Manifest 防篡改定案**：采用内置公钥验签（Ed25519）或随主控内联白名单哈希表，并与在线 JSON 拉取逻辑共享同一套 MD5/SHA-256 强制门禁。
  5. **`Prime-Keys` 在游戏态的串口策略**：组合模式下，Prime-Keys 的虚拟游戏 CDC0（`MI_00`）推荐在 `ARCDECK_PRIME_KEYS=1` 下静态禁用触摸输出（仅走 `FFCA/1+2` 
HID），避免误导游戏读取空触摸口。
  6. **`ArcDeckFwMeta` 二进制自识别头字段校验**：确认 `64B` Meta 结构在 Pico SDK `.rodata` 的段布局与 `uf2.cjs`/原生 UF2 解析器严格匹配（`CURVA=1` / `P
RIME_KEYS=2` 绝不互刷）。
  7. **双 `1P` 一键切换 `2P` 与 `p1.ini`/`p2.ini` 交互细节**：确认串口发 `config.role=2 + save` 触发设备重启后 `VID_AFF1&PID_52A6` 重枚举的衔接体验，以及
 DIY 无 Hub 散件共 Hub 时的引导流程。
  8. **`PSOC_4025_34_V3` 产前微调确认**：是否维持 `LED1 + R4(5.1kΩ)` 现状，以及新 Hub 底板是否给 `WS2812` 加 `74AHCT1G125` 5V 电平缓冲芯片。
  
  ### 8.2 三角色并行分工方案（冻结契约后即可在 `C:\Users\admin\Documents\ArcDeck Studio\` 同步开工）
  
  | 角色 | 负责疆域 | 核心交付物 | 严禁越界触碰 |
  |---|---|---|---|
  | **AI-1：嵌入式固件工程师** | `firmware/` + `scripts/release-firmware.py` + `tests/*core/io/usb*` | 1. 抽出 `board_pins.h`（保留默认
脚位）<br>2. 彻底删掉 `GP4/5/6` PWM<br>3. 修复 `ARCDECK_PRIME_KEYS=1` 下 `psocLink:0` 与产品字符串<br>4. 加入 `.rodata` `ARCDECK_FW_META`
（`curva` / `prime-keys`）<br>5. 通过 ARM-GCC 编译、`usb_layout_test.py`、6,000 帧 `touch_reference_test.py` | 不修改前端 UI 与 `io/ma
i2.cpp` |
  | **AI-2：Windows 原生、轻壳后台 & 游戏 IO 工程师** | `io/` + WebView2 原生宿主 + `desktop/native/` + `tests/*abi/discovery/core*` | 1
. 实现 WebView2 轻壳入口（含 `GetAvailableCoreWebView2BrowserVersionString` 缺失检测与微软官方下载弹窗引导）+ 原生串口/HID/UF2 服务<br>2. 重写 `ArcDeck
Discover` 支持枚举 `0x0416:0x1100/0x2101` + PRIME `0xFF/0x01` 与 `0x8A/0xB9` Flash 写入 + MD5 校验<br>3. 扩展 `io/core.cpp` 同 Hub 
免绑四场景防错配与 `mai2.cpp` 混行读取 + `mai2_io_led_set_fet_output` 无害空桩<br>4. 通过 Zig 编译、`arcdeck_abi_test.py` & C++ 单测 | 不修改 `fir
mware/` 与前端 CSS 字体 |
  | **AI-3：上位机前端与集成测试工程师** | Web 前端 (`index.html`, `style.css`, `renderer.js`, `fonts/`) + `scripts/` + `tests/` | 1. 抽
出统一 `Transport` 通信契约（预留 Web 调参扩展口子），**100% 原样保留 `ZCOOLKuaiLe`/`Fredoka`/`DMMono` 字体**（可选子集化 `NotoSansSC`）<br>2. 实现严格 `d
ata-cap` 显隐隔离矩阵，清剿所有漏网控件<br>3. 新增 PRIME 预设 `-5..+5` / `ZoneOptimiser` 一键优化 / 二级高级参数与 MD5 双模校验升级抽屉<br>4. 实现**双台 `1P` 碰撞一
键改 `2P` 向导**与无 Hub 散件引导 + 清理全仓库 `curva-*` 残留 + 多后端自动化烟测 | 不私自修改底层协议字节定义 |
  
  ### 8.3 阶段里程碑与本地可复现验收门禁
  
  1. **M1 — 固件工程封板门禁（先于上位机）**：
     - 使用 `C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work` 下的 ARM-GCC + CMake + Ninja + Pico SDK 编译 **双目标固件**（
`curva-zero` & `prime-keys`）；
     - `tests/touch_reference_test.py`：6 组参考回放 / 6,000 帧比特级 0 差异通过；
     - `tests/usb_layout_test.py`：双方 ELF 的 3 CDC + 3 HID 描述符与端点唯一性 100% 通过；
     - UF2 自识别测试验证：`curva` 含 `target_kind=1`，`prime-keys` 含 `target_kind=2`，配置扇区 `0x1FE000` 不越界。
  2. **M2 — 轻壳上位机、原生 IO 与包体积封板门禁**：
     - Zig `0.15.2` 编译 WebView2 宿主 / `arcdeck_io.dll` / `ArcDeckDiscover`（`-Wall -Wextra -Werror` 0 警告）；
     - WebView2 缺失检测测试（模拟无 Runtime 环境确认弹出微软官方下载引导窗而不白屏崩溃）；
     - `tests/arcdeck_abi_test.py` 与 C++ 单测全绿，`node --test` / 前端测试全量通过；
     - 模拟烟测矩阵：验证 `curva`、`prime-combo`、`prime-keys-only`、`prime-touch-only` 与 **双台 `1P` 碰撞（Curva+Prime / 双 Curva / 双 Pr
ime）** 下显隐隔离、一键设 `2P`、跨硬件 UF2 阻断与 MD5 错误阻断；
     - 发布目录无任何 `curva-*` 旧命名残余，**总包体积 `< 15 MB`** 且可爱字体渲染与现版视觉一致。
  3. **M3 — 硬件画板与实机联调门禁（硬件到手后执行）**：
     - 依定稿 `board_pins.h` 完成 `Prime Zero Keys + Hub` 及修订主板画板打样；
     - 实机复核：CY8C4025 `222,222 bps` 长时零丢帧 / `PSOC_4025_34_V3` 状态灯 / `PrimeTouch 2.47` CMD `0x5B` 回包长度实测 / **单机与双打（双 Curv
a / Curva+Prime / 双 Prime）即插即玩实测**。



exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$l=Get-Content -LiteralPath '"'ARCDECK_ROUNDTABLE_HANDOFF.md' -Encoding UTF8; "'$i=($l | Select-String '"'"'^## 第 5 章'"').LineNumber; "'$j=($l | Select-String '"'"'^## 第 6 章'"').LineNumber; "'$l[($i-1)..($j-2)]' in C:\Users\admin\Documents\ArcDeck Studio
exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$l=Get-Content -LiteralPath '"'ARCDECK_ROUNDTABLE_HANDOFF.md' -Encoding UTF8; "'$i=($l | Select-String '"'"'^## 第 4 章'"').LineNumber; "'$j=($l | Select-String '"'"'^## 第 5 章'"').LineNumber; "'$l[($i-1)..($j-2)]' in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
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


 succeeded in 0ms:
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


exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-ChildItem -Force -Name -Path 'firmware/src','io','desktop','desktop/src','desktop/native','scripts','tests','docs','.trimind','third_party/webview2/build/native/x64'; git status --short; Get-ChildItem -Recurse -File -Filter AGENTS.md -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 84ms:
core.c
core.h
io_compat.c
io_compat.h
lighting.c
lighting.h
main.c
status_led.c
status_led.h
tusb_config.h
usb_descriptors.c
ws2812.pio
out
arcdeck_io.def
build.ps1
core.cpp
core.hpp
discover.cpp
mai2.cpp
mai2.hpp
windows.cpp
windows.hpp
native
node_modules
src
package-lock.json
package.json
package.mjs
开始使用.md
fonts
color-model.js
com-ports.cjs
config-file.cjs
current-layout.cjs
device.cjs
discovery.cjs
display-layout.cjs
index.html
layout-previews.cjs
lighting-wire.cjs
main.cjs
preload.cjs
protocol.cjs
renderer.js
simulator.cjs
smoke.cjs
style.css
topology.js
uf2.cjs
ui-model.js
bin
build.cjs
CurvaComHelper.cs
HelperTests.cs
build-firmware.ps1
package-artifacts.py
package-handoff.py
release-firmware.py
fixtures
arcdeck-discovery.test.cjs
arcdeck_abi_test.py
arcdeck_core_test.cpp
color.test.cjs
com-ports.test.cjs
config-file.test.cjs
core_test.c
cross_wire.cjs
display-layout.test.cjs
io_compat_test.c
lighting.test.cjs
lighting_test.c
protocol.test.cjs
psoc-link.test.cjs
status_led_test.c
topology.test.cjs
touch_reference_test.py
touch_replay.c
ui-model.test.cjs
usb_layout_test.py
examples
history
previews
reference
ARCDECK_ALPHA12.md
BASELINE_CURRENT.json
CLEANUP_2026-10-26.md
DEVELOPMENT_HANDOFF.md
HARDWARE_CHECKLIST.md
KEY_DETECTION_REVIEW.md
NEW_WINDOW_PROMPT.md
PROTOCOL.md
UI_DESIGN_ALPHA10.md
UPDATE_ALPHA11_FW4.md
roundtables
MORNING_REPORT.md
overnight-state.json
overnight-stderr.log
overnight-stdout.log
overnight.log
PROJECT_BRIEF.md
WebView2Loader.dll
WebView2Loader.dll.lib
WebView2LoaderStatic.lib
fatal: detected dubious ownership in repository at 'C:/Users/admin/Documents/ArcDeck Studio'
'C:/Users/admin/Documents/ArcDeck Studio' is owned by:
	'S-1-5-21-4120515567-2827140972-4097404783-1001'
but the current user is:
	'S-1-5-21-4120515567-2827140972-4097404783-1003'
To add an exception for this directory, call:

	git config --global --add safe.directory 'C:/Users/admin/Documents/ArcDeck Studio'

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$l=Get-Content -LiteralPath '"'ARCDECK_ROUNDTABLE_HANDOFF.md' -Encoding UTF8; "'$i=($l | Select-String '"'"'^## 第 6 章'"').LineNumber; "'$j=($l | Select-String '"'"'^## 第 8 章'"').LineNumber; "'$l[($i-1)..($j-2)]' in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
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


exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-ChildItem -LiteralPath 'C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio' -Force -Name; Get-ChildItem -LiteralPath 'C:/Users/admin/Documents/ArcDeck Studio/firmware' -Force -Name; Get-Content -LiteralPath 'desktop/src/uf2.cjs' -Encoding UTF8; Get-Content -LiteralPath 'firmware/src/status_led.c' -Encoding UTF8" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
outputs
work
src
CMakeLists.txt
config_guard.ld
"use strict";
const crypto = require("node:crypto");
const TARGET = "curva-rp2040-zero-v1";
function validateUF2(bytes, manifest) {
  const b = Buffer.from(bytes);
  if (
    !manifest ||
    manifest.target !== TARGET ||
    manifest.family !== "0xe48bff56" ||
    manifest.flashSize !== 2097152 ||
    manifest.schema !== 1 ||
    typeof manifest.version !== "string"
  )
    throw Error("固件清单目标或规格不匹配");
  if (!b.length || b.length % 512 || b.length > 4 * 1024 * 1024)
    throw Error("UF2 文件长度无效");
  if (crypto.createHash("sha256").update(b).digest("hex") !== manifest.sha256)
    throw Error("UF2 SHA-256 校验失败");
  const count = b.length / 512,
    addresses = new Set(),
    blocks = new Set();
  for (let i = 0; i < count; i++) {
    const p = b.subarray(i * 512, (i + 1) * 512),
      address = p.readUInt32LE(12),
      size = p.readUInt32LE(16),
      block = p.readUInt32LE(20);
    if (
      p.readUInt32LE(0) !== 0x0a324655 ||
      p.readUInt32LE(4) !== 0x9e5d5157 ||
      p.readUInt32LE(508) !== 0x0ab16f30 ||
      p.readUInt32LE(8) !== 0x2000 ||
      p.readUInt32LE(28) !== 0xe48bff56
    )
      throw Error("UF2 格式或 RP2040 family 无效");
    if (
      size !== 256 ||
      address < 0x10000000 ||
      address + size > 0x101fe000 ||
      address % 256 ||
      blocks.has(block) ||
      addresses.has(address) ||
      block >= count ||
      p.readUInt32LE(24) !== count
    )
      throw Error("UF2 地址、配置保留区或分块校验失败");
    blocks.add(block);
    addresses.add(address);
  }
  if (!addresses.has(0x10000000)) throw Error("UF2 缺少启动块");
  return {
    version: manifest.version,
    sha256: manifest.sha256,
    bytes: b.length,
    blocks: count,
    target: TARGET,
  };
}
function validateBootInfo(s) {
  return /Board-ID:\s*RPI-RP2\b/.test(s) && /UF2 Bootloader/.test(s);
}
module.exports = { validateUF2, validateBootInfo, TARGET };
#include "status_led.h"

uint32_t psoc_status_pixel(const Touch *touch, uint32_t now) {
  // Match the touch input's 100 ms stale-frame limit. USB/game activity does
  // not establish a PSoC connection; only a recently accepted frame does.
  if (!touch->frames || now - touch->last_frame_ms > 100)
    return 26u << 16; // Red, approximately 10% of full scale, in GRB order.

  // A four-second blue breath, with a small visible floor and a 10% peak.
  uint32_t phase = now % 4000;
  uint32_t ramp = phase < 2000 ? phase : 4000 - phase;
  uint32_t blue = 2 + 24 * ramp * ramp / 4000000;
  return blue << 8;
}

web search: 
exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Select-String -Path 'firmware/src/main.c','firmware/src/status_led.c','firmware/src/usb_descriptors.c','firmware/CMakeLists.txt','firmware/config_guard.ld' -Pattern 'case 4:|case 6:|case 7:|case 8:|case 10:|case 17:|role|watchdog_|game_busy|0x11|0x15|0x16|keyboard_|status_led|add_executable|target_link_options|read_record|save_record|psocLink' | Select-Object -First 126; Get-Content -LiteralPath 'io/build.ps1' -Encoding UTF8; Get-Content -LiteralPath 'scripts/build-firmware.ps1' -Encoding UTF8 -TotalCount 85; Get-Content -LiteralPath 'desktop/package.json' -Encoding UTF8" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 18ms:

firmware\src\main.c:16:#include "status_led.h"
firmware\src\main.c:22:#define STATUS_LED_PIN 16
firmware\src\main.c:23:#define STATUS_LED_SM 1
firmware\src\main.c:26:uint8_t boot_role;
firmware\src\main.c:53:static uint32_t status_led_last;
firmware\src\main.c:64:static bool game_busy(uint32_t now) {
firmware\src\main.c:132:static bool save_record(const Config *record_config) {
firmware\src\main.c:167:  if (!save_record(&config))
firmware\src\main.c:197:            (dirty ? 4 : 0) | (game_busy(now) ? 8 : 0);
firmware\src\main.c:234:                   "\"protocol\":1,\"schema\":1,\"flash\":%u,\"bootRole\":%u,"
firmware\src\main.c:235:                   "\"lightingPolicy\":1,\"touchModel\":161,\"ioHid\":1,\"psocLink\":1"
firmware\src\main.c:240:                   VERSION, id, PICO_FLASH_SIZE_BYTES, boot_role);
firmware\src\main.c:251:  case 4: {
firmware\src\main.c:278:  case 6:
firmware\src\main.c:284:  case 7:
firmware\src\main.c:294:  case 8:
firmware\src\main.c:313:  case 10:
firmware\src\main.c:316:    else if (p[0] && (game_busy(now) || buttons))
firmware\src\main.c:326:    out[8] = lighting_state(&light_policy, &light_runtime, now, game_busy(now),
firmware\src\main.c:348:    else if (light_dirty && !save_record(&persisted_config))
firmware\src\main.c:374:    else if (link_dirty && !save_record(&persisted_config))
firmware\src\main.c:406:  if (cmd == 0x11) {
firmware\src\main.c:430:  case 4:
firmware\src\main.c:443:  case 6:
firmware\src\main.c:444:    if (n == 3 && b[3] < 34 && !game_busy(now)) {
firmware\src\main.c:450:  case 7:
firmware\src\main.c:454:  case 8:
firmware\src\main.c:455:    if (n == 34 && !game_busy(now)) {
firmware\src\main.c:486:  case 0x15:
firmware\src\main.c:492:  case 0x16:
firmware\src\main.c:767:  pio_sm_claim(pio0, STATUS_LED_SM);
firmware\src\main.c:768:  ws2812_init(STATUS_LED_SM, STATUS_LED_PIN, off);
firmware\src\main.c:769:  pio_sm_put(pio0, STATUS_LED_SM, psoc_status_pixel(&touch, 0));
firmware\src\main.c:786:static void status_led_tick(uint32_t now) {
firmware\src\main.c:787:  if (now - status_led_last < 10 || pio_sm_is_tx_fifo_full(pio0, STATUS_LED_SM))
firmware\src\main.c:789:  status_led_last = now;
firmware\src\main.c:790:  pio_sm_put(pio0, STATUS_LED_SM, psoc_status_pixel(&touch, now));
firmware\src\main.c:799:                                 game_busy(now), live && now - mgmt_ms < 5000);
firmware\src\main.c:922:  boot_role = config.role;
firmware\src\main.c:943:  watchdog_enable(2000, true);
firmware\src\main.c:948:    watchdog_update();
firmware\src\main.c:1016:      if (!maintenance && !game_busy(now))
firmware\src\main.c:1061:    status_led_tick(now);
firmware\src\status_led.c:1:#include "status_led.h"
firmware\src\usb_descriptors.c:6:extern uint8_t boot_role;
firmware\src\usb_descriptors.c:22:  device.idProduct = boot_role == 2 ? 0x52a6 : 0x52a5;
firmware\src\usb_descriptors.c:29:                              0x19, 0x00, 0x29, 0xdd, 0x15, 0x00, 0x26, 0xdd,
firmware\src\usb_descriptors.c:32:    0x06, 0xca, 0xff, 0x09, 0x01, 0xa1, 0x01, 0x15, 0x00, 0x26, 0xff,
firmware\src\usb_descriptors.c:35:    0x06, 0xca, 0xff, 0x09, 0x02, 0xa1, 0x01, 0x15, 0x00, 0x26, 0xff,
firmware\CMakeLists.txt:9:add_executable(curva_rp2040 src/main.c src/core.c src/io_compat.c src/lighting.c src/status_l
ed.c src/usb_descriptors.c)
firmware\CMakeLists.txt:24:target_link_options(curva_rp2040 PRIVATE "-Wl,-T,${CMAKE_CURRENT_LIST_DIR}/config_guard.ld")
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
{
  "name": "arcdeck-studio",
  "productName": "ArcDeck Studio",
  "version": "0.1.0-alpha.12",
  "private": true,
  "description": "ArcDeck Studio controller setup and diagnostics",
  "main": "src/main.cjs",
  "scripts": {
    "start": "electron .",
    "test": "node --test ../tests/*.test.cjs",
    "package": "node package.mjs"
  },
  "dependencies": {
    "serialport": "13.0.0"
  },
  "devDependencies": {
    "@electron/packager": "20.3.0",
    "electron": "45.0.0",
    "prettier": "3.9.10"
  }
}



exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$brief=Get-Content -LiteralPath '"'.trimind/PROJECT_BRIEF.md' -Encoding UTF8; "'$brief.Count; $brief | Select-String '"'"'^#{2,4} '"'; Get-ChildItem -Force -Directory -Name; Get-ChildItem -Force -File -Name -Path 'third_party/webview2/build/native/include'; Get-Item -Path 'desktop/src/fonts/*' | Format-Table Name,Length -HideTableHeaders; git -c 'safe.directory=C:/Users/admin/Documents/ArcDeck Studio' status --short" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 64ms:
289

## 1. 项目定位与核心功能
### 1.1 演进脉络与双硬件路线定位
### 1.2 现行版本基线与产品阶段（2026-11-27）
### 1.3 核心软硬件功能
### 1.4 发布与构建产物清单
#### A. `2026-11-27/arcdeck-studio` 主交付与验证产物
#### B. `2026-10-26/new-chat/outputs/Curva-RP2040/release/` 历史基线归档对照
## 2. 目录与技术栈
### 2.1 目录结构与职责（以 `2026-11-27/arcdeck-studio/work/ArcDeck/` 为主）
### 2.2 精确语言、依赖、编译器与 SDK 版本
## 3. 前后端现有接口与状态
### 3.1 Electron 主进程 ↔ Preload ↔ 渲染进程接口与状态流（`alpha.12` 更新）
### 3.2 USB 复合接口、固件 `ARCDECK_PRIME_KEYS` 差异与协议
### 3.3 新增 `arcdeck_io.dll` 导出接口、通信方式与游戏集成状态（`io/`）
### 3.4 配置持久化与 UF2 流程
### 3.5 全模块完成度与验证边界矩阵
## 4. 已知 Bug / 历史遗留坑与风险边界
### 4.1 `alpha.12` / `io/` / `firmware-ON/OFF` 新增风险与约束
### 4.2 保留的历史硬件、接线、电气与协议遗留坑（`2026-10-26`）
## 5. 本地启动与测试 / 构建命令
### 5.1 构建 `arcdeck_io.dll`、`ArcDeckDiscover.exe` 与运行 ABI / 核心测试
### 5.2 上位机依赖恢复、开发启动、45 项测试、烟测与打包
### 5.3 固件双变体（`ARCDECK_PRIME_KEYS=OFF/ON`）构建与 C/Python 回归验证
.git
.trimind
desktop
docs
firmware
io
licenses
release
scripts
tests
third_party
WebView2.h
WebView2EnvironmentOptions.h



DMMono-Medium.woff2    20888
DMMono-Regular.woff2   20708
Fredoka.woff2          86144
NotoSansSC.woff2     7782360
ZCOOLKuaiLe.woff2     870868


 M .gitignore
?? .trimind/MORNING_REPORT.md
?? .trimind/overnight-state.json
?? .trimind/roundtables/

web search: site:learn.microsoft.com Microsoft WebView2 Win32 WebView2LoaderStatic.lib static linking WebMessageReceived source PostWebMessageAsJson security trusted origin ...
exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$l=Get-Content -LiteralPath '"'firmware/src/main.c' -Encoding UTF8; "'$l[48..82]; $l[122..179]; $l[241..326]; $l[400..423]; $l[468..509]; $l[945..1049]; Get-Content -LiteralPath '"'io/mai2.hpp' -Encoding UTF8; Select-String -LiteralPath 'firmware/src/tusb_config.h' -Pattern 'CFG_TUD'; Get-Content -LiteralPath 'firmware/config_guard.ld' -Encoding UTF8" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
static uint32_t led_pixels[16];
static uint8_t rgb[24], fet[3];
static int led_dma;
static uint32_t led_last;
static uint32_t status_led_last;
static uint32_t boot_at;
static void stop_lights(void);
static void stop_legacy_fade(void);
static void set_psoc_baud(uint32_t baud, uint32_t now);
static struct {
  uint8_t byte;
  uint32_t us;
} ring[512];
static volatile uint16_t head, tail;
static volatile uint32_t uart_dropped, uart_errors;
static bool game_busy(uint32_t now) {
  return scan || (io_seen && now - io_last_ms < 250) ||
         (heartbeat_seen && now - heartbeat_ms < 250) ||
         (light_runtime.seen && !light_runtime.closed &&
          now - light_runtime.last < 1000);
}
static void wr32(uint8_t *p, uint32_t v) {
  for (int i = 0; i < 4; i++)
    p[i] = v >> (8 * i);
}
static uint32_t rd32(const uint8_t *p) {
  return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 |
         (uint32_t)p[3] << 24;
}
static void on_uart(void) {
  while (uart_is_readable(uart0)) {
    uint32_t dr = uart_get_hw(uart0)->dr;
    if (dr & 0xf00) {
      uart_errors++;
      continue;
        (const uint8_t *)(XIP_BASE + CFG_OFFSET + loaded_slot * 4096 + 140);
    lighting_record_decode(&light_policy, p);
    const uint8_t *link = p + 20;
    uint32_t baud = rd32(link + 4);
    if (!memcmp(link, "CVU1", 4) && rd32(link + 8) == crc32(link, 8) &&
        (baud == 230400 || baud == 222222))
      psoc_baud = baud;
  }
}
static bool save_record(const Config *record_config) {
  uint8_t page[256];
  memset(page, 0xff, sizeof page);
  memcpy(page, "CVR1", 4);
  wr32(page + 4, 1);
  wr32(page + 8, sequence + 1);
  config_encode(record_config, page + 12);
  wr32(page + 133, crc32(page, 133));
  lighting_record_encode(&light_policy, page + 140);
  memcpy(page + 160, "CVU1", 4);
  wr32(page + 164, psoc_baud);
  wr32(page + 168, crc32(page + 160, 8));
  int slot = 1 - loaded_slot;
  /* Only core 0 is running. Interrupts are disabled while XIP is unavailable.
     The other sector remains valid if power fails during erase/program. */
  uint32_t ints = save_and_disable_interrupts();
  flash_range_erase(CFG_OFFSET + slot * 4096, 4096);
  flash_range_program(CFG_OFFSET + slot * 4096, page, 256);
  restore_interrupts(ints);
  Config check;
  uint32_t seq;
  if (!record_read(slot, &check, &seq))
    return false;
  const uint8_t *policy =
      (const uint8_t *)(XIP_BASE + CFG_OFFSET + slot * 4096 + 140);
  if (memcmp(policy, page + 140, 16) || memcmp(policy + 20, page + 160, 12))
    return false;
  sequence = seq;
  loaded_slot = slot;
  persisted_config = check;
  light_dirty = false;
  link_dirty = false;
  return true;
}
static bool save_config(void) {
  if (!save_record(&config))
    return false;
  dirty = false;
  return true;
}
static void send_cdc(uint8_t port, const uint8_t *p, size_t n) {
  if (tud_ready() && tud_cdc_n_write_available(port) >= n) {
    tud_cdc_n_write(port, p, n);
    tud_cdc_n_write_flush(port);
  }
}
static void reply(uint8_t cmd, uint8_t seq, uint8_t status, const uint8_t *p,
                  uint16_t n) {
  uint8_t data[MGMT_MAX], out[MGMT_MAX + 9];
  }
  case 2:
    snapshot(out, now);
    len = 164;
    break;
  case 3:
    config_encode(&config, out);
    len = CONFIG_SIZE;
    break;
  case 4: {
    uint8_t previous_format = config.psoc_format;
    if (!maintenance)
      status = 3;
    else if (!config_decode(&config, p, n))
      status = 2;
    else {
      dirty = true;
      touch_release(&touch);
      if (previous_format != config.psoc_format) {
        psoc.used = 0;
        psoc.discard = true;
        touch.calibrated = false;
        touch.last_frame_ms = now - 101;
      }
      inputs_configure();
    }
    break;
  }
  case 5:
    if (!maintenance)
      status = 3;
    else if (!touch.frames || now - touch.last_frame_ms > 100)
      status = 4;
    else
      touch_calibrate(&touch);
    break;
  case 6:
    if (!maintenance)
      status = 3;
    else if (!save_config())
      status = 5;
    break;
  case 7:
    if (!maintenance)
      status = 3;
    else if (n != 27)
      status = 2;
    else {
      memcpy(rgb, p, 24);
      memcpy(fet, p + 24, 3);
    }
    break;
  case 8:
    if (!maintenance)
      status = 3;
    else if (n != 4 || memcmp(p, "BOOT", 4))
      status = 2;
    else {
      reply(cmd, seq, 0, NULL, 0);
      boot_at = now + 150;
      return;
    }
    break;
  case 9:
    if (n != 1 || p[0] > 1)
      status = 2;
    else {
      live = p[0];
      light_runtime.detection_session = live;
    }
    break;
  case 10:
    if (n != 1 || p[0] > 1)
      status = 2;
    else if (p[0] && (game_busy(now) || buttons))
      status = 3;
    else {
      maintenance = p[0];
      touch_release(&touch);
      stop_lights();
    }
    break;
  case 11:
    lighting_encode(&light_policy, out);
    out[8] = lighting_state(&light_policy, &light_runtime, now, game_busy(now),
                            live);
  } else
    send_cdc(0, out, n + 4);
}
static void game_command(const uint8_t *b, uint32_t now) {
  uint8_t cmd = b[1], n = b[2], v = 1, p[3];
  if (cmd == 0x11) {
    if (legacy_hid) {
      io_last_ms = now;
      io_seen = true;
    } else {
      heartbeat_ms = now;
      heartbeat_seen = true;
    }
    return;
  }
  switch (cmd) {
  case 2:
    if (n == 27 && !maintenance) {
      memset(&io_fade, 0, sizeof io_fade);
      stop_legacy_fade();
      memcpy(rgb, b + 3, 24);
      memcpy(fet, b + 27, 3);
      lighting_control(&light_runtime, now);
    }
      legacy_reply(cmd, p, 2);
    }
    break;
  /* Retain read/write compatibility, but these historical settings are not scan
   * delays. */
  case 0x13:
    if (n == 2 && b[3] < 2 && b[4] < 10) {
      delays[b[3]] = b[4];
      legacy_reply(cmd, b + 3, 1);
    }
    break;
  case 0x14:
    if (!maintenance && io_button_lights(&io_fade, rgb, b + 3, n, now)) {
      stop_legacy_fade();
      lighting_control(&light_runtime, now);
    }
    break;
  case 0x15:
    if (!maintenance && n == 24) {
      memcpy(billboard, b + 3, 24);
      /* This mainboard has no separate billboard output pin. */
    }
    break;
  case 0x16:
    if (!maintenance && n == 3) {
      memcpy(fet, b + 3, 3);
      lighting_control(&light_runtime, now);
    }
    break;
  case 0xf0: {
    if (n)
      break;
    const char version[] = VERSION, name[] = "Curva RP2040-Zero";
    pico_unique_board_id_t id;
    pico_get_unique_board_id(&id);
    uint8_t info[60], at = 0;
    info[at++] = sizeof version - 1;
    memcpy(info + at, version, sizeof version - 1);
    at += sizeof version - 1;
    info[at++] = sizeof name - 1;
    memcpy(info + at, name, sizeof name - 1);
    at += sizeof name - 1;
  bool hid_sent = false;
  while (true) {
    watchdog_update();
    tud_task();
    uint32_t now = to_ms_since_boot(get_absolute_time());
    static uint32_t dropped, errors;
    if (dropped != uart_dropped || errors != uart_errors) {
      psoc.used = 0;
      psoc.discard = true;
      tail = head;
      psoc.last_us = time_us_32();
      dropped = uart_dropped;
      errors = uart_errors;
      touch_release(&touch);
      touch.calibrated = false;
    }
    while (tail != head) {
      uint16_t pos = tail;
      __dmb();
      if (psoc_feed(&psoc, &touch, ring[pos].byte, ring[pos].us,
                    config.psoc_format)) {
        touch.last_frame_ms = now;
        touch_tick(&touch, &config, now);
      }
      tail = (pos + 1) & 511;
    }
    uint8_t b[64];
    for (int port = 0; port < 3; port++)
      if (tud_cdc_n_available(port)) {
        uint32_t n = tud_cdc_n_read(port, b, sizeof b);
        for (uint32_t i = 0; i < n; i++) {
          if (port == 0)
            game_feed(b[i], now);
          else if (port == 1)
            mgmt_feed(&management, b[i], now, manage, NULL);
          else
            light_feed(0, b[i], now);
        }
      }
    for (int count = 0; count < 64 && uart_is_readable(uart1); count++)
      light_feed(1, uart_getc(uart1), now);
    while (light_tx_tail != light_tx_head && uart_is_writable(uart1)) {
      uart_get_hw(uart1)->dr = light_tx[light_tx_tail];
      light_tx_tail = (light_tx_tail + 1) & 511;
    }
    io_tick(now);
    if (now - mgmt_ms > 5000) {
      live = false;
      if (maintenance) {
        maintenance = false;
        stop_lights();
      }
    }
    if (now != tick) {
      tick = now;
      touch_tick(&touch, &config, now);
      for (int i = 0; i < 14; i++) {
        bool v = gpio_get(pins[i]) == !!(config.active_high & (1 << i));
        if (v != !!(candidate & (1 << i))) {
          candidate ^= 1 << i;
          changed[i] = now;
        }
        if (now - changed[i] >= config.debounce_ms) {
          if (v)
            buttons |= 1 << i;
          else
            buttons &= ~(1 << i);
        }
      }
      uint8_t keys[14] = {0};
      if (!maintenance && !game_busy(now))
        for (int i = 0; i < 14; i++)
          if (buttons & (1 << i))
            keys[i] = config.key[i];
      if (tud_hid_ready() && (!hid_sent || memcmp(keys, previous_keys, 14))) {
        if (tud_hid_report(0, keys, 14)) {
          memcpy(previous_keys, keys, 14);
          hid_sent = true;
        }
      }
      if (!tud_mounted())
        hid_sent = false;
    }
    if (now - game_tick >= 1 && !maintenance) {
      game_tick = now;
      if (heartbeat_seen && now - heartbeat_ms < 250) {
        uint8_t out[14] = {0xff,
                           1,
                           10,
                           buttons & 15,
                           buttons & 0xf0,
                           buttons >> 8,
                           0,
                           0,
                           0,
                           0,
                           0,
                           0,
                           0,
                           10};
        touch_pack5(&touch, out + 6);
        send_cdc(0, out, 14);
      } else if (scan) {
        uint8_t out[9] = {0x28, 0, 0, 0, 0, 0, 0, 0, 0x29};
        touch_pack5(&touch, out + 1);
#pragma once

#include "windows.hpp"

using MaiTouch = void (__cdecl *)(uint8_t player, const uint8_t *seven_bytes);

extern "C" {
uint16_t mai2_io_get_api_version();
HRESULT mai2_io_init();
HRESULT mai2_io_poll();
void mai2_io_get_opbtns(uint8_t *out);
void mai2_io_get_gamebtns(uint16_t *player_one, uint16_t *player_two);
HRESULT mai2_io_touch_init(MaiTouch callback);
void mai2_io_touch_update(uint8_t player_one, uint8_t player_two);
void mai2_io_touch_set_sens();
HRESULT mai2_io_led_init();
void mai2_io_led_gs_update(uint8_t player, const uint8_t *rgb_speed);
void mai2_io_led_set_fet_output(uint8_t player, const uint8_t *three_bytes);
void mai2_io_led_billboard_set(uint8_t player, const uint8_t *rgb);
void mai2_io_led_cam_set();
void mai2_io_led_dc_update();
}

firmware\src\tusb_config.h:7:#define CFG_TUD_ENDPOINT0_SIZE 64
firmware\src\tusb_config.h:8:#define CFG_TUD_CDC 3
firmware\src\tusb_config.h:9:#define CFG_TUD_HID 3
firmware\src\tusb_config.h:10:#define CFG_TUD_CDC_RX_BUFSIZE 512
firmware\src\tusb_config.h:11:#define CFG_TUD_CDC_TX_BUFSIZE 512
firmware\src\tusb_config.h:12:#define CFG_TUD_CDC_EP_BUFSIZE 64
firmware\src\tusb_config.h:13:#define CFG_TUD_HID_EP_BUFSIZE 64
ASSERT(__flash_binary_end <= 0x101fe000, "Firmware overlaps configuration journal")



exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$p = '"'C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47正式版.bin'; if (Test-Path -LiteralPath "'$p) { Get-Item -LiteralPath $p | Select-Object Length; Get-FileHash -LiteralPath $p -Algorithm MD5; Get-FileHash -LiteralPath $p -Algorithm SHA256 }; Get-ChildItem -LiteralPath '"'C:/Users/admin/Documents/Codex/2026-11-27/arcdeck-studio/work' -Name; Get-ChildItem -LiteralPath 'C:/Users/admin/Documents/Codex/2026-10-26/new-chat/work' -Name; Get-ChildItem -Path 'C:/Users/admin/Documents/Tencent Files/404725867/FileRecv' -Filter '*2.47*' | Select-Object -ExpandProperty Name; Get-ChildItem -Path 'docs/reference','third_party' -Name" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 53ms:

Length
------
 83428
      
      
ArcDeck
arcdeck-io-build
firmware-OFF
firmware-ON
portable-unzipped-smoke
portable-zip-check
protocol-test-bin
studio-final-smoke
studio-smoke-profile
arcdeck_io.dll
arcdeck_io.pdb
core.lib
final-smoke.err
final-smoke.out
package-smoke.err
package-smoke.out
alpha5-ui-backup
build-python
design-fonts
design-reference
downloads
firmware-build
font-tools
format-python
geometry-python
hub-firmware-reference
hub-latest-analysis
hub-reference
inspect-python
pico-sdk
pico-tools
picotool
toolchain
topology-references
zig
apply-alpha8-layout.py
apply_design_alpha6.py
assemble-layout-comparisons.py
assemble-same-row-preview.py
candy-alpha6.css
clean-curva-project.ps1
cleanup-alpha9-model.py
com-adapt-readonly-plan.json
com-inventory-initial.json
core-test-alpha4.exe
core-test-alpha4.pdb
core-test.exe
core-test.pdb
curva-cleanup-plan.json
curva-cleanup-result.json
design-freeze-alpha6.json
desktop-smoke-alpha10.log
desktop-smoke-alpha2.log
desktop-smoke-alpha4.log
desktop-smoke-alpha5.log
desktop-smoke-alpha6.log
desktop-smoke-alpha7.log
desktop-smoke-alpha8.log
desktop-smoke-alpha9-style.log
desktop-smoke-alpha9.log
desktop-smoke.log
eda-bridge.err.log
eda-bridge.out.log
eda-project.json
extract_hub_assets.cjs
final-firmware-build.log
final-node-alpha2.log
final-node-tests.log
firmware-build.log
firmware-freeze-alpha3.json
firmware-freeze.json
generate_topology_alpha3.py
handoff-example-0.ps1
handoff-example-1.ps1
handoff-example-2.ps1
handoff-example-3.ps1
handoff-example-4.ps1
handoff-example-5.ps1
handoff-example-6.ps1
handoff-start.md
hub-asset-extraction.json
hub-feature-evidence.json
hub-static-inventory.json
hub_asset_refs.py
hub_feature_evidence.py
inspect_hub.py
io-compat-test.exe
io-compat-test.pdb
lighting-test-alpha4.exe
lighting-test-alpha4.pdb
lighting-test.exe
lighting-test.pdb
mainboard-components.json
mainboard-netlist-response.json
mainboard-netlist.txt
mainboard-sheet1-all.png
mainboard-sheet1-fit.png
mainboard-sheet1.png
package-alpha2.log
package-alpha3.log
package-first-firmware.py
package-handoff.py
package.log
packaged-smoke-alpha10.log
packaged-smoke-alpha11-final.err
packaged-smoke-alpha11-final.log
packaged-smoke-alpha11.err
packaged-smoke-alpha11.log
packaged-smoke-alpha2.log
packaged-smoke-alpha3.log
packaged-smoke-alpha4.log
packaged-smoke-alpha5.log
packaged-smoke-alpha6.log
packaged-smoke-alpha7.log
packaged-smoke-alpha8.log
packaged-smoke-alpha9-final.log
packaged-smoke-alpha9.log
packaged-smoke.log
portrait-alpha6.css
psoc-netlist.txt
read-only-com-plan.cjs
remake_topology_alpha4.py
renderer-head.js
renderer-tail.js
same-row-preview.log
status-led-test.exe
status-led-test.pdb
status-test-alpha4.exe
status-test-alpha4.pdb
summarize_hub_assets.py
touch-bridge.c
touch-bridge.dll
touch-bridge.lib
touch-bridge.pdb
touch-replay.exe
touch-replay.pdb
traced-topology.json
trace_topology.py
trace_topology_exact.py
update-alpha9-ui.py
update_desktop_alpha5.py
wave-draw.js
PrimeTouch2.47正式版.bin
curva-legacy.ini
curva-studio-design.zip
README.md
webview2



exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$l=Get-Content -LiteralPath '"'.trimind/PROJECT_BRIEF.md' -Encoding UTF8; "'$l[49..170]' in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
|---|---|---:|---|---|
| **IO 运行库** | `outputs/arcdeck_io.dll` | 461,824 | `12b2e973c28a8002ff1b21ef82b6ad75915d51a3a099fc53b8cf0639e4a26c93` | 与 `work/arcdeck-io-build/arcdeck_io.dll` 字节完全一致；`work/ArcDeck/io/out/arcdeck_io.dll`（461,824 B / `267fa65f...`）同源码构建仅 PDB 路径/时间戳不同；`work/arcdeck_io.dll`（460,288 B / `5e82e776...`）为早期中间构建 |
| **便携版运行目录** | `outputs/ArcDeckStudio-0.1.0-alpha.12-windows-x64/ArcDeckStudio-win32-x64/` | — | EXE: `82199d38...` / `app.asar`: `91033b73...` | 与 `work/ArcDeck/release/desktop-0.1.0-alpha.12/ArcDeckStudio-win32-x64/` 全文件哈希一致；含 `ArcDeckStudio.exe` (249,798,144 B)、`resources/app.asar` (9,852,158 B)、`resources/ArcDeckDiscover.exe` (432,640 B / `5843fc06...`)、`resources/CurvaComHelper.exe` (39,936 B / `b67d7c94...`)、`开发预览.md`、`开始使用.md`、`THIRD_PARTY.md` |
| **便携版 ZIP** | `outputs/ArcDeckStudio-0.1.0-alpha.12-windows-x64.zip` | 169,816,203 | `8e3d4a30cb59d8f0277a0155b513230c6c683fc9eb2de9ef327897a9a5dd4f71` | 96 条目，压缩根为 `ArcDeckStudio-win32-x64/`；**不含 UF2**，未做代码签名 |
| **源码包 ZIP** | `outputs/ArcDeck-0.1.0-alpha.12-source.zip` | 14,696,575 | `3ef4cc144aecd6c52921089e5e05417c56d7304179b8bb49bad711bd11c9723c` | 169 条目，压缩根 `ArcDeck/`；含 `io/`, `desktop/src/`, `desktop/native/`, `firmware/`, `docs/`, `scripts/`, `tests/`, `licenses/`, 兼容测试用 `release/firmware/*alpha.4*`；不含 `node_modules`、`io/out` 与桌面构建目录 |
| **固件验证构建** | `work/firmware-OFF/curva_rp2040.uf2` / `work/firmware-ON/curva_rp2040.uf2` | 103,936 / 103,936 | `eb4a5057...` / `6470cc33...` | 分别以 `-DARCDECK_PRIME_KEYS=OFF` 与 `ON` 编译的验证产物（`.bin` 51,888 B vs 51,936 B）；`work/ArcDeck/release/firmware/curva-rp2040-zero-v0.1.0-alpha.4.uf2`（103,936 B / `92aab873...`）为保留的旧 `alpha.4` 清单测试固件，**非本次新发布固件** |

#### B. `2026-10-26/new-chat/outputs/Curva-RP2040/release/` 历史基线归档对照

- `CurvaStudio-0.1.0-alpha.11-windows-x64.zip`（173,516,498 B / `96158d9f...`）、`CurvaRP2040-0.1.0-alpha.11-source.zip`（14,703,688 B / `50050341...`）、`Curva-RP2040-Zero-0.1.0-alpha.4-firmware.zip`（50,024 B / `1cd161c8...`）、`Curva-开发交接包-2026-10-26.zip`（20,273,696 B / `203dbfe6...`）及更早已被取代的 `alpha.10`/`alpha.3` 残留文件（见该目录 `SHA256SUMS.txt`）。

---

## 2. 目录与技术栈

### 2.1 目录结构与职责（以 `2026-11-27/arcdeck-studio/work/ArcDeck/` 为主）

- **`io/`**（`alpha.12` 新增）：
  - `core.hpp` / `core.cpp`：无 Windows API 依赖的纯 C++20 核心状态机（`PrimeStream`, `HidState`, `command`, `game_lights`, `GameButtons`, `choose` 保守路由与正则/格式校验）。
  - `windows.hpp` / `windows.cpp`：SetupAPI / CfgMgr32 / HID / 注册表及共享内存扫描（`inventory`, `load_binding`, `read_live_status`）。
  - `mai2.hpp` / `mai2.cpp` + `arcdeck_io.def`：`arcdeck_io.dll` 导出实现与多线程后台运行时（`discover_loop`, `player_loop`, `prime_loop`）。
  - `discover.cpp`：`ArcDeckDiscover.exe` CLI，输出供 Studio 解析的 `R` / `P` / `S` TSV 行。
  - `build.ps1`：一键编译 `ArcDeckDiscover.exe`、`arcdeck_io.dll`、`arcdeck_core_test.exe` 并运行核心自测；`io/out/` 存放构建产物。
- **`desktop/`**：
  - `src/`：主进程 `main.cjs`、预加载 `preload.cjs`、设备控制与连接态 `device.cjs`、新增发现与绑定模块 `discovery.cjs`、协议编解码 `protocol.cjs`、配置导入导出 `config-file.cjs`、灯效线格式 `lighting-wire.cjs`、COM 适配 `com-ports.cjs`、UF2 校验 `uf2.cjs`、竖屏布局 `display-layout.cjs`、UI 换算 `ui-model.js`、调色盘 `color-model.js`、34 区轮廓 `topology.js`、前端 `index.html` / `style.css` / `renderer.js`、模拟器与烟测 `simulator.cjs` / `smoke.cjs` / `current-layout.cjs` / `layout-previews.cjs`、5 个离线 WOFF2 字体 `src/fonts/`。
  - `native/`：`CurvaComHelper.cs`、`HelperTests.cs`、`build.cjs`、`bin/CurvaComHelper.exe` 与 `bin/ArcDeckDiscover.exe`（由 `io/build.ps1` 输出至此并随 `package.mjs` 复制入 `resources/`）。
  - `package.json`、`package-lock.json`、`package.mjs`、`开始使用.md`。
- **`firmware/`**：
  - `CMakeLists.txt`（新增 `ARCDECK_PRIME_KEYS` 选项）、`config_guard.ld`、C11 源码 `src/`（`main.c`, `core.c/.h`, `io_compat.c/.h`, `lighting.c/.h`, `status_led.c/.h`, `usb_descriptors.c`, `tusb_config.h`, `ws2812.pio`）。
- **`tests/`**：
  - 10 套 Node 测试（45 项用例，较 `alpha.11` 新增 `arcdeck-discovery.test.cjs` 6 项）、C++20 核心测试 `arcdeck_core_test.cpp`、Python ABI 测试 `arcdeck_abi_test.py`、4 套固件 C 单元测试（`core_test.c`, `lighting_test.c`, `status_led_test.c`, `io_compat_test.c`）、跨语言校验 `cross_wire.cjs`、ELF 描述符检查 `usb_layout_test.py`、6000 帧参考回放 `touch_replay.c` + `touch_reference_test.py`、夹具 `fixtures/curva-v08b.ini` & `fixtures/touch-v1.6.1.json`。
- **`docs/`、`scripts/`、`licenses/`、`release/`**：
  - `docs/ARCDECK_ALPHA12.md`（即便携包根目录 `开发预览.md`）为 `alpha.12` 主预览文档；其余 `PROTOCOL.md`, `BASELINE_CURRENT.json`, `DEVELOPMENT_HANDOFF.md`, `HARDWARE_CHECKLIST.md`, `UPDATE_ALPHA11_FW4.md`, `history/`, `previews/` 沿自 `alpha.11`。
  - `scripts/`：`build-firmware.ps1`, `release-firmware.py`, `package-artifacts.py`, `package-handoff.py`。
- **同级参考与验证目录**：
  - `2026-11-27/arcdeck-studio/work/`：`arcdeck-io-build/`、`firmware-OFF/`、`firmware-ON/`、`protocol-test-bin/`、`studio-final-smoke/`、`portable-unzipped-smoke/`、`final-smoke.{out,err}`、`package-smoke.{out,err}`。
  - `2026-10-26/new-chat/outputs/`：`Curva-RP2040/`、`Hub-v1.6.1-IO-analysis/`、`Curva_RP2040-Zero_小批量移植可行性方案.md`、`Universals_Hub_代码审查与Curva上位机方案.md`。

### 2.2 精确语言、依赖、编译器与 SDK 版本

| 层面 | 组件 / 依赖 | 精确版本 / 规格 |
|---|---|---|
| **上位机运行时** | Electron / Node.js | Electron `45.0.0` / Node.js `>=22.12.0`（本机实测 `v24.14.1`） |
| **上位机依赖与工具** | `serialport` / `@electron/packager` / `prettier` | `13.0.0` / `20.3.0` / `3.9.10`（锁定于 `desktop/package-lock.json`） |
| **Windows COM 原生助手** | .NET Framework x64 `csc.exe` | `C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe`（P/Invoke `setupapi.dll`, `cfgmgr32.dll`, `msports.dll`, `kernel32.dll`） |
| **IO DLL 与发现器** | Zig (`x86_64-windows-gnu` C++20) | `0.15.2`（`-std=c++20 -O2 -Wall -Wextra -Werror`；链接 `setupapi`, `cfgmgr32`, `hid`, `advapi32`, `user32`） |
| **内置字体** | Fredoka / ZCOOL KuaiLe / Noto Sans SC / DM Mono | SIL OFL 1.1，全字形 WOFF2 打包于 `desktop/src/fonts/` |
| **固件 SDK 与 USB 栈** | Raspberry Pi Pico SDK / TinyUSB | Pico SDK `2.2.0`（commit `a1438dff1d38bd9c65dbd693f0e5db4b9ae91779`）/ TinyUSB（commit `86ad6e56c1700e85f1c5678607a762cfe3aa2f47`） |
| **固件工具链与测试脚本** | xPack Arm GCC / CMake / Ninja / pioasm / picotool / Python | GCC `15.2.1-1.1` / CMake `4.4.4` / Ninja `1.13.2` / pioasm `2.2.0` / picotool `2.2.0-a4` / Python `3.12.10`（仅标准库与 `ctypes`） |
| **目标硬件蓝本** | Waveshare RP2040-Zero | RP2040 Cortex-M0+、12MHz 晶振、2MB Flash（`PICO_BOARD=waveshare_rp2040_zero`） |

---

## 3. 前后端现有接口与状态

### 3.1 Electron 主进程 ↔ Preload ↔ 渲染进程接口与状态流（`alpha.12` 更新）

- **安全模型**：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、严格 CSP（`connect-src 'none'`）；`handle()` 校验 `event.senderFrame.url === pathToFileURL(index.html)`，在 `comAdapting` 期间仅放行 `load-preferences`、`com-capabilities`、`com-current`。
- **IPC 通道白名单（`preload.cjs` `window.curva.call`，共 19 项）**：
  - 设备发现与绑定（**新增**）：`inventory`（调用 `ArcDeckDiscover.exe` 并结合 `p1.ini`/`p2.ini` 与已连接态生成设备清单）、`bind-board(port, target)`（要求断开 Studio 管理连接、`verifyBinding` 复核、弹出原生确认框、`discovery.bind` 原子写 `%LOCALAPPDATA%\ArcDeck\p{1,2}.ini`，`target="auto"` 则删除绑定）。
  - 设备连接与操作：`ports`、`connect`（仅 `--smoke-test` 允许 `"SIMULATOR"`；真机校验 `board.serial`/`board.role` 与协议 `info` 一致并设置 `backend="prime"|"psoc"`）、`disconnect`、`action`（`maintenance`, `read`, `apply`, `save`, `calibrate`, `psoc-link-read`, `psoc-link-apply`, `lights`, `lighting-read`, `lighting-apply`, `bootsel`；**当 `backend==="prime"` 时阻断 `calibrate`、`psoc-link-apply` 及任何修改前 102B 阈值/映射或第 120B `psocFormat` 的 `apply`**）。
  - 配置与采样：`export-config`、`import-config`、`export-csv`（最多 3000 行 × 69 列；Prime 模式不录入波形）。
  - 固件更新：`choose-firmware`、`install-firmware`、`enter-boot`。
  - 窗口与偏好：`load-preferences`、`save-preferences`（原子写 `preferences.json` 并触发 `syncLighting`）、`toggle-maximize`。
  - COM 适配：`com-capabilities`、`com-current`、`com-preview`（120s 令牌）、`com-apply`（**当 `backend==="prime"` 或 `--smoke-test` 时直接拒绝**）。
- **主进程推送事件（`window.curva.on`，共 7 项）**：`snapshot`（50Hz live + 1Hz 保活，使用 `psocOnline(state, 0)` 即 `frames > 0 && age <= 100` 判断在线）、`connection`（携带 `backend` 与 `path`）、`fault`、`update-result`、`window-state`、`com-status`、`lighting-status`。
- **前端交互与状态流增量**：
  - `renderer.js` 每 2 秒自动调用 `refresh()`（非 `busy` 且焦点不在 `#ports` / `#deck-binding` 时），无需手动点刷新即可更新在线/游戏共享内存态。
  - `renderDeck()` 区分显示顶部型号（`Prime Zero` / `Curva Zero` / `ArcDeck`）以及 `按键板`（在线 / 无输入帧 / 已发现未验证 / 离线）和 `触摸`（Prime 显示绑定与游戏状态；Curva 显示 PSoC 在线态）。
  - 触摸编辑仍通过 `Device.edit()` 串行维护短事务（`10[1]` → 写/读回校验 → `finally 10[0]`）；灯光保存遇游戏或按键忙（status `3`）记录 `pendingLighting` 并于闲时每秒重试落盘。

### 3.2 USB 复合接口、固件 `ARCDECK_PRIME_KEYS` 差异与协议

- **USB 复合枚举（9 接口：3 CDC + 3 HID，端点地址完全不变）**：VID **`0xAFF1`**、PID **`0x52A5` (1P) / `0x52A6` (2P)**（由 `boot_role` 启动锁定），序列号取自 `pico_get_unique_board_id_string`。
- **`ARCDECK_PRIME_KEYS=OFF` vs `ON` 编译开关实证差异**：
  - 两种构建的 USB 配置描述符、3 CDC + 3 HID 接口编号、端点地址、PSoC 处理逻辑、引脚定义、Flash 双槽结构及 `0xF0` 内部名称（`"Curva RP2040-Zero"`）**完全一致**。
  - `ON` 仅改变两处身份标识：1）`usb_descriptors.c` 字符串索引 2（`iProduct`）由 `"Curva RP2040-Zero"` 变为 **`"ArcDeck Prime Zero Keys"`**；2）`main.c` 管理命令 `1`（`info`）JSON 末尾追加 **`,"touchBackend":"prime"`**。

| 接口 | Windows 标识 / 名称 | 端点 | 承担协议与报文格式 |
|---|---|---|---|
| **CDC 0** | `MI_00` / 接口 0,1 / `Curva Game` | `0x81`, `0x02`/`0x82` | 历史游戏串口：`0x11` 心跳（1ms 发 14B `FF 01 0A btn[3] touch[7] 0A`）、`{STAT}`/`{HALT}` 启停 9B 5-bit 打包触摸流 `0x28 touch[7] 0x29`、`{L...}`/`{R...}`/`{RSET}`、旧阈值/映射/延迟/灯光命令 |
| **CDC 1** | `MI_02` / 接口 2,3 / `Curva Management` | `0x83`, `0x04`/`0x84` | 自有 **管理协议 v1**（`115200` 虚拟波特率），Studio 唯一连接口 |
| **CDC 2** | `MI_04` / 接口 4,5 / `Curva Lighting` | `0x85`, `0x06`/`0x86` | 游戏灯光串口：`0xE0` + `0xD0` 转义 + `sum8`；与 `UART1`（`GP20/21`）各有独立 parser（`lp[0]`, `lp[1]`） |
| **HID 0** | 接口 6 / `Curva Keys` | `0x87` (16B) | 14B 键码数组键盘报告（`Usage 0x00..0xDD`，logical max=221）；`maintenance || game_busy` 时抑制输出 |
| **HID 1** | 接口 7 / `Curva Mai Input` | `0x88` (24B) | `Usage Page 0xFFCA / Usage 0x01`，24B Input 无 Report ID，每 3ms 上报：`[0]` 8 主键、`[1]` 6 功能键(`&0x3F`)、`[2..3]` `io_sequence`(u16le)、`[4..8]` 34 路触摸紧凑位图（维护模式下清零） |
| **HID 2** | 接口 8 / `Curva Mai Command` | `0x09`/`0x89` (64B) | `Usage Page 0xFFCA / Usage 0x02`，64B Input/Output 无 Report ID；线上帧 `FF cmd len payload... sum8`；支持 `0x11` 心跳、`0x14`（24/25/32/56B 渐变）、`0x15`（24B 广告灯缓存）、`0x16`（3B PWM）、`0xF0`（板卡信息） |

- **管理协议 v1（`CDC 1`）与 PSoC 触摸链**：
  - 帧格式：`'C''V' + ver(1) + cmd + seq(1..254) + len(u16le<=256) + payload + CRC16-CCITT-FALSE(u16le)`，分片超时 200ms，5 秒管理租约与 `CDC 1` DTR 下降/卸载保护；命令 `1～16` 与 `0x40` 主动快照同 `alpha.11`/`alpha.4`。
  - PSoC 输入（`core.c`）：`psoc_format=0` 为 `00 00 + 34×u16le`（无校验，错帧需 `>100μs` 空闲重同步）；`psoc_format=1` 为 `00 + 68B + sum8`；波特率支持 `230400` / `222222`；100ms 断流释放；A/D 区动态峰值释放与 B/C/E 区 `fmaf(0.8, 0.2)` 基线跟随（与 v1.6.1 6000 帧回放 100% 一致）。

### 3.3 新增 `arcdeck_io.dll` 导出接口、通信方式与游戏集成状态（`io/`）

- **导出 ABI（14 个 `extern "C"` 函数，PE32+ x64，`mai2_io_get_api_version() == 0x0102`）**：
  - 初始化与轮询：`mai2_io_init()`、`mai2_io_poll()`、`mai2_io_led_init()`、`mai2_io_touch_init(MaiTouch cb)`（`void (__cdecl *)(uint8_t player, const uint8_t *seven_bytes)`）。
  - 输入读取：`mai2_io_get_opbtns(uint8_t *out)`、`mai2_io_get_gamebtns(uint16_t *p1, uint16_t *p2)`、`mai2_io_touch_update(uint8_t p1, uint8_t p2)`。
  - 灯效输出：`mai2_io_led_gs_update(uint8_t idx, const uint8_t *rgb_speed)`（32B 输入按 `game_lights()` 转 56B `0x14` 指令）、`mai2_io_led_billboard_set(uint8_t idx, const uint8_t *rgb)`（扩展 8×RGB 至 `0x15`）、`mai2_io_led_set_fet_output(uint8_t idx, const uint8_t *pwm)`（3B 至 `0x16`）。
  - 空操作（对齐 `affine_io.dll v1.2.0-rc.2`）：`mai2_io_touch_set_sens()`、`mai2_io_led_cam_set()`、`mai2_io_led_dc_update()`；**不导出 `aime_io_*`（不接管读卡器）**。
- **按键与边沿语义（`GameButtons::update`）**：
  - 合并 1P/2P 板的 `functions`（bit0=Test、bit1=Service、bit2=Coin 仅上升沿单帧脉冲、`bit4/bit5` 分别映射至 P1/P2 `bit8` 构成 9 位玩家按键）并叠加键盘 `VK_F1`/`VK_F2`/`VK_F3`。
- **双链路通信与保守配对机制**：
  - **绑定读取**：加载 `%LOCALAPPDATA%\ArcDeck\p1.ini` 与 `p2.ini`（严格校验 `serial=<16位大写HEX>\nprime=<位置或空>\n`）；若两角色 `prime` 位置相同则禁止启动 `prime_loop`。
  - **设备发现（`discover_loop`, 500ms）**：通过 `SetupDi`/`CM_*`/`HidD_*` 枚举 `VID_AFF1&PID_52A5/52A6`（`MI_02` 管理 COM + `MI_07`/`MI_08` `0xFFCA` HID，检测产品串 `"ArcDeck Prime Zero Keys"`）与 `VID_0416&PID_1100` PRIME CDC；记录各自 `DEVINST` 位置属性（`DEVPKEY_Device_LocationPaths` 索引 37）与直接父级 `USBHUB`/`USBHUB3` 位置。
  - **保守路由（`choose`）**：每角色仅当唯一候选时自动选定 RP2040（有绑定时按 `serial` 精确锁定）；**绝不因“同根控制器/同 Hub 发现 PRIME”而自动把 Curva 改为 Prime**；PRIME 必须显式绑定精确 USB 位置且全局唯一不冲突才启用 `prime_loop`。
  - **PRIME CDC 串口链（`prime_loop`）**：独占打开绑定的 PRIME COM 口（`CBR_9600` 8N1、DTR 启用、清 RX、写 `{STAT}`），解析 9B 帧 `'(' d0..d6 ')'`（7 字节各低 5 位打包，第 7 字节掩码忽略 bit7 `0x80`、`zones[6] &= 0x0f`）；100ms（`stale_ms`）未更新全释放；1000ms 无有效帧关闭并每 500ms 重开原位置；无退出回调，进程退出由 Windows 回收句柄。
  - **RP2040 HID 链（`player_loop`, 5ms 节拍）**：读取 `MI_07` 25B 报告（1B Report ID `0` + 24B 载荷，要求 `bytes[2] < 0x40`，100ms 超时清零），向 `MI_08` 65B 报告发送 250ms 心跳 `0x11` 及去重灯效 `0x14/0x15/0x16`；按 `player.enabled`（`mai2_io_touch_update`）向游戏回调输出 7B 触摸数据（停用时发送一次全零释放帧）。
  - **进程间实时状态共享内存**：为已锁定板创建 `Local\ArcDeckIOv1_<SERIAL>`（8B），原子写入 `(GetTickCount64() << 2) | (prime.online << 1) | hid.online`；`ArcDeckDiscover.exe` 读回校验 `<1000ms` 鲜活度供 Studio 展示。
- **游戏侧集成状态**：已通过 Windows x64 `ctypes` ABI 加载与并发回调测试（`arcdeck_abi_test.py`），尚未接入独立游戏副本（需 Segatools 风格加载器支持 `0x0102` 并在 `[mai2io]` 指定 `path=arcdeck_io.dll`）进行实机验证。

### 3.4 配置持久化与 UF2 流程

- **RP2040 配置布局（121B）与双扇区 Flash 轮换**：末尾 `0x1FE000` / `0x1FF000` 双 4KiB 扇区轮换（`config_guard.ld` 断言 `__flash_binary_end <= 0x101fe000`），每页存主记录 `CVR1`(0..136)、灯光子记录 `LTP1`(140..155)、PSoC 速率子记录 `CVU1`(160..171)；写前关中断擦写并回读校验。
- **桌面端存储与导入导出**：`preferences.json` 原子写于 `userData`；游戏绑定文件 `p1.ini`/`p2.ini` 原子写于 `%LOCALAPPDATA%\ArcDeck\`；支持旧 `v0.8b` INI、新版完整 INI 与 schema-1 JSON。
- **UF2 本地更新**：`validateUF2` 核对 `.uf2.json` SHA-256、连续 512B 块、`0x10000000..0x101FE000` 地址范围 → `enter-boot` 写 `expectedUpdate` 后发命令 8 `"BOOT"` → 校验盘符根目录 `INFO_UF2.TXT`（含 `Board-ID: RPI-RP2` 与 `UF2 Bootloader`）→ 写入 `CURVA.UF2` → 重连自动比对 `serial` 与 `version`。

### 3.5 全模块完成度与验证边界矩阵

| 模块 | 实现状态 | 已验证内容（软件 / ABI / 构建） | 未实测边界（需实物 / 真机验收） |
|---|---|---|---|
| **ArcDeck IO (`arcdeck_io.dll` & `ArcDeckDiscover.exe`)** | 已实现（`0x0102`） | `arcdeck_core_test.exe`（PRIME 9B 帧拆分/噪点/100ms 过期、HID 隔离、灯效、`GameButtons`、保守配对）与 `arcdeck_abi_test.py`（PE32+ 导出表 14 项、`0x0102`、指针越界保护、回调使能）全通过 | 真实游戏加载器（1P/2P、投币沿触发、长按/多点/近阈值）、真实 PRIME 2.47 CDC 串口与 RP2040 HID 并发枚举、拔插恢复与串口无争抢 |
| **ArcDeck Studio (`0.1.0-alpha.12`)** | 已实现（含便携包） | 10 套 45 项 Node 测试（含 `arcdeck-discovery.test.cjs` 6 项）；打包前及解压便携版 `ArcDeckStudio.exe --smoke-test`（`studio-final-smoke` & `portable-unzipped-smoke`）全通过 | 真实 `ArcDeckDiscover.exe` 枚举多套 Curva+Prime、真实 USB Hub 树、真实 UAC 提权改号与重启后识别、竖屏物理屏幕对齐 |
| **RP2040 固件（`OFF` / `ON`）** | 已实现（源码验证构建） | `firmware-OFF` 与 `firmware-ON` Release 编译均通过 `usb_layout_test.py`（9 接口/13 端点/`0xFFCA` 无 Report ID）；`core_test`/`lighting_test`/`status_led_test`/`io_compat_test`/`cross_wire`/`touch_replay`（6000 帧 100% 一致）全通过 | 实物上电枚举 `"ArcDeck Prime Zero Keys"`、PSoC 真实波形与 230400/222222 误码率、GP3/GP4-6 负载与发热、Flash 擦写掉电 |

codex
当前目录已有源码和 WebView2 SDK。基线的角色保存尚未触发重枚举，我会把掉线、重连和绑定提交的条件一起定清楚。
web search: 
exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$p='"'C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47正式版.bin'; (Get-FileHash -LiteralPath "'$p -Algorithm MD5).Hash; (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash; $b=[IO.File]::ReadAllBytes($p); [BitConverter]::ToString($b,0,64); [BitConverter]::ToString($b,0xEC7C,8); [BitConverter]::ToString($b,0xAC7C,8); Get-ChildItem -LiteralPath '"'C:/Users/admin/Documents/Codex/2026-10-26/new-chat/work/toolchain' -Recurse -File -Filter '*objdump*' | Select-Object -ExpandProperty FullName; Get-Command python,node -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source; Get-ChildItem -LiteralPath 'third_party/webview2' -Force -Name" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 98ms:
3084BB07BF22FCBC62A058B6D6561AAE
A3FE9B7509E49E576C406AE3A2030B5DF1DA84EDF6C5E7B95FA82D1D3A4F8995
60-7C-00-20-85-41-00-08-89-8E-00-08-AD-78-00-08-25-8E-00-08-B9-5C-00-08-DD-A4-00-08-00-00-00-00-00-00-00-00-00-00-00-00-00-00-00-00-F9-92-00-08-21-73-00-08-00-00-00-00-91-8F-00-08-11-9F-00-08
FF-FF-FF-FF-FF-FF-FF-FF
5B-10-00-00-91-67-00-08
C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work\toolchain\xpack-arm-none-eabi-gcc-15.2.1-1.1\arm-none-eabi\bin\objdump.exe
C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work\toolchain\xpack-arm-none-eabi-gcc-15.2.1-1.1\bin\arm-none-eabi-objdump.exe
C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work\toolchain\xpack-arm-none-eabi-gcc-15.2.1-1.1\share\man\man1\arm-none-eabi-objdump.1
C:\Users\admin\AppData\Local\Programs\Python\Python312\python.exe
C:\Program Files\nodejs\node.exe
build
buildTransitive
lib
lib_manual
package
runtimes
tools
_rels
.signature.p7s
LICENSE.txt
Microsoft.Web.WebView2.nuspec
NOTICE.txt
WebView2.idl
WebView2.tlb
[Content_Types].xml

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content -LiteralPath 'io/discover.cpp' -Encoding UTF8; Select-String -Path 'firmware/src/main.c','firmware/src/core.c','io/mai2.cpp' -Pattern 'io_last_ms|io_seen|250|crc32\\(|mai2_io_led_set_fet_output|binding|shared' | Select-Object -First 80; Get-ChildItem -LiteralPath 'licenses' -Name; Get-Content -LiteralPath 'scripts/package-artifacts.py' -Encoding UTF8 -TotalCount 80" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
#include "windows.hpp"

#include <cstdio>

int main() {
  const auto devices = arcdeck::inventory();
  for (const auto &board : devices.boards)
    std::printf("R\t%d\t%ls\t%d\t%ls\t%ls\t%ls\t%d\t%d\n", board.role, board.serial.c_str(),
                board.declares_prime, board.management.c_str(), board.location.c_str(),
                board.hub.c_str(), int(!board.input.empty()), arcdeck::read_live_status(board.serial));
  for (const auto &prime : devices.primes)
    std::printf("P\t%ls\t%ls\t%ls\n", prime.port.c_str(), prime.location.c_str(), prime.hub.c_str());
  for (int role : {1, 2}) {
    const auto binding = arcdeck::load_binding(role);
    if (binding.present && binding.valid)
      std::printf("S\t%d\t%ls\t%d\n", role, binding.serial.c_str(), arcdeck::read_live_status(binding.serial));
  }
}

firmware\src\main.c:35:static uint32_t io_last_ms, psoc_baud = 230400;
firmware\src\main.c:36:static bool io_seen, legacy_hid;
firmware\src\main.c:65:  return scan || (io_seen && now - io_last_ms < 250) ||
firmware\src\main.c:66:         (heartbeat_seen && now - heartbeat_ms < 250) ||
firmware\src\main.c:99:      rd32(p + 133) != crc32(p, 133) ||
firmware\src\main.c:127:    if (!memcmp(link, "CVU1", 4) && rd32(link + 8) == crc32(link, 8) &&
firmware\src\main.c:139:  wr32(page + 133, crc32(page, 133));
firmware\src\main.c:143:  wr32(page + 168, crc32(page + 160, 8));
firmware\src\main.c:408:      io_last_ms = now;
firmware\src\main.c:409:      io_seen = true;
firmware\src\main.c:432:    io_seen = false;
firmware\src\main.c:839:  bool hid_game = io_seen && now - io_last_ms < 250;
firmware\src\main.c:862:  io_seen = false;
firmware\src\main.c:1031:      if (heartbeat_seen && now - heartbeat_ms < 250) {
firmware\src\core.c:67:uint32_t crc32(const uint8_t *p, size_t n) {
io\mai2.cpp:98:constexpr DWORD shared = FILE_SHARE_READ | FILE_SHARE_WRITE;
io\mai2.cpp:136:  std::array<Binding, 2> bindings;
io\mai2.cpp:172:  const auto &binding = state.bindings[index];
io\mai2.cpp:184:        const auto choice = choose(devices.boards, devices.primes, int(index) + 1, binding);
io\mai2.cpp:210:  const auto &binding = state.bindings[index];
io\mai2.cpp:211:  if (!binding.valid) return 0;
io\mai2.cpp:212:  Binding route = binding;
io\mai2.cpp:213:  bool latched = binding.present && !binding.prime_location.empty(),
io\mai2.cpp:244:      if (!input.handle.valid()) input.open(board.input, GENERIC_READ, shared);
io\mai2.cpp:245:      if (!output.handle.valid() && output.open(board.output, GENERIC_WRITE, shared)) {
io\mai2.cpp:274:      heartbeat = tick + 250;
io\mai2.cpp:299:  state.bindings = {load_binding(1), load_binding(2)};
io\mai2.cpp:300:  const bool duplicate_prime = !state.bindings[0].prime_location.empty() &&
io\mai2.cpp:301:      state.bindings[0].prime_location == state.bindings[1].prime_location;
io\mai2.cpp:308:    if (!duplicate_prime && state.bindings[index].valid && !state.bindings[index].prime_location.empty(
)) {
io\mai2.cpp:377:void mai2_io_led_set_fet_output(uint8_t index, const uint8_t *pwm) {
fonts
PicoSDK-LICENSE.TXT
TinyUSB-LICENSE.TXT
"""Bundle already-built artifacts without including build tools or node_modules."""
import hashlib
import json
import re
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
release = root / 'release'
version = json.loads((root / 'desktop/package.json').read_text(encoding='utf-8'))['version']
windows_zip = release / f'CurvaStudio-{version}-windows-x64.zip'
source_zip = release / f'CurvaRP2040-{version}-source.zip'
firmware_version = re.search(r'#define VERSION "([^"]+)"', (root / 'firmware/src/main.c').read_text(encoding='utf-8')).group(1)
firmware_stem = f'curva-rp2040-zero-v{firmware_version}.uf2'
firmware_notes = 'alpha' + firmware_version.rsplit('alpha.', 1)[-1] + '升级说明.md'

def add_tree(z, folder, prefix):
    for file in sorted(folder.rglob('*')):
        if file.is_file() and '__pycache__' not in file.parts and 'build' not in file.relative_to(folder).parts:
            if folder == root / 'release/firmware':
                relative = file.relative_to(folder)
                if relative.parts[0] != 'licenses' and relative.as_posix() not in {firmware_stem,firmware_stem+'.json',firmware_notes}:
                    continue
            z.write(file, prefix / file.relative_to(folder))

with zipfile.ZipFile(windows_zip, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    add_tree(z, release / f'desktop-{version}' / 'CurvaStudio-win32-x64', Path('CurvaStudio'))
    # Firmware is distributed separately so a desktop update never flashes a board.
    add_tree(z, root / 'docs', Path('CurvaStudio/docs'))

with zipfile.ZipFile(source_zip, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for name in ['firmware','desktop/src','desktop/native','scripts','tests','licenses','release/firmware']:
        add_tree(z, root / name, Path('Curva-RP2040') / name)
    add_tree(z, root / 'docs', Path('Curva-RP2040/docs'))
    for name in ['README.md','THIRD_PARTY.md','LICENSE','.gitignore','desktop/package.json','desktop/package-lock.json','desktop/package.mjs','desktop/开始使用.md']:
        z.write(root / name, 'Curva-RP2040/' + name)

files = [windows_zip,source_zip,release/'firmware'/firmware_stem,release/f'Curva-RP2040-Zero-{firmware_version}-firmware.zip']
checksum_path = release / 'SHA256SUMS.txt'
current_names = {file.relative_to(release).as_posix() for file in files}
lines = [line for line in checksum_path.read_text(encoding='utf-8').splitlines() if line.split('  ', 1)[1] not in current_names and (release / line.split('  ', 1)[1]).is_file()] if checksum_path.exists() else []
for file in files:
    digest=hashlib.sha256(file.read_bytes()).hexdigest()
    lines.append(digest+'  '+file.relative_to(release).as_posix())
    print(file.name,file.stat().st_size,digest)
(release / 'SHA256SUMS.txt').write_text('\n'.join(lines)+'\n',encoding='utf-8')



web search: https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/communicate-btwn-web-native
exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$obj='"'C:/Users/admin/Documents/Codex/2026-10-26/new-chat/work/toolchain/xpack-arm-none-eabi-gcc-15.2.1-1.1/bin/arm-none-eabi-objdump.exe'; "'$bin='"'C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47正式版.bin'; & "'$obj -D -b binary -m arm -M force-thumb --adjust-vma=0x08004000 $bin | Select-String -Pattern '"'800eafc|800ec7c|8006790' -Context 4,4 | Select-Object -First 17" in C:\Users\admin\Documents\ArcDeck Studio
exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$obj='"'C:/Users/admin/Documents/Codex/2026-10-26/new-chat/work/toolchain/xpack-arm-none-eabi-gcc-15.2.1-1.1/bin/arm-none-eabi-objdump.exe'; "'$bin='"'C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47正式版.bin'; & "'$obj -D -b binary -m arm -M force-thumb --adjust-vma=0x08004000 --start-address=0x08006760 --stop-address=0x080067d0 $bin' in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 9ms:

C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47��ʽ��.bin:     file format binary


Disassembly of section .data:

08006760 <.data+0x2760>:
 8006760:	2904      	cmp	r1, #4
 8006762:	d309      	bcc.n	0x8006778
 8006764:	f8b0 1003 	ldrh.w	r1, [r0, #3]
 8006768:	f44f 707a 	mov.w	r0, #1000	@ 0x3e8
 800676c:	4281      	cmp	r1, r0
 800676e:	d900      	bls.n	0x8006772
 8006770:	4601      	mov	r1, r0
 8006772:	4628      	mov	r0, r5
 8006774:	f002 f9c2 	bl	0x8008afc
 8006778:	4628      	mov	r0, r5
 800677a:	f001 fb81 	bl	0x8007e80
 800677e:	70e5      	strb	r5, [r4, #3]
 8006780:	7120      	strb	r0, [r4, #4]
 8006782:	0a00      	lsrs	r0, r0, #8
 8006784:	7160      	strb	r0, [r4, #5]
 8006786:	bd70      	pop	{r4, r5, r6, pc}
 8006788:	609c      	str	r4, [r3, #8]
 800678a:	2000      	movs	r0, #0
 800678c:	63d4      	str	r4, [r2, #60]	@ 0x3c
 800678e:	2000      	movs	r0, #0
 8006790:	b570      	push	{r4, r5, r6, lr}
 8006792:	4d07      	ldr	r5, [pc, #28]	@ (0x80067b0)
 8006794:	2400      	movs	r4, #0
 8006796:	4620      	mov	r0, r4
 8006798:	f001 fb72 	bl	0x8007e80
 800679c:	eb05 0144 	add.w	r1, r5, r4, lsl #1
 80067a0:	1c64      	adds	r4, r4, #1
 80067a2:	70c8      	strb	r0, [r1, #3]
 80067a4:	0a00      	lsrs	r0, r0, #8
 80067a6:	b2e4      	uxtb	r4, r4
 80067a8:	7108      	strb	r0, [r1, #4]
 80067aa:	2c08      	cmp	r4, #8
 80067ac:	d3f3      	bcc.n	0x8006796
 80067ae:	bd70      	pop	{r4, r5, r6, pc}
 80067b0:	63d4      	str	r4, [r2, #60]	@ 0x3c
 80067b2:	2000      	movs	r0, #0
 80067b4:	b570      	push	{r4, r5, r6, lr}
 80067b6:	4c0a      	ldr	r4, [pc, #40]	@ (0x80067e0)
 80067b8:	6860      	ldr	r0, [r4, #4]
 80067ba:	7902      	ldrb	r2, [r0, #4]
 80067bc:	78c1      	ldrb	r1, [r0, #3]
 80067be:	7880      	ldrb	r0, [r0, #2]
 80067c0:	f002 f9be 	bl	0x8008b40
 80067c4:	6860      	ldr	r0, [r4, #4]
 80067c6:	4d07      	ldr	r5, [pc, #28]	@ (0x80067e4)
 80067c8:	7881      	ldrb	r1, [r0, #2]
 80067ca:	70e9      	strb	r1, [r5, #3]
 80067cc:	7880      	ldrb	r0, [r0, #2]
 80067ce:	f001  	bl	0x8007eb4

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$l=Get-Content -LiteralPath '"'firmware/src/main.c' -Encoding UTF8; "'$l[824..868]; $l[1045..1064]; $i=Get-Content -LiteralPath '"'firmware/src/io_compat.c' -Encoding UTF8; "'$i[0..28]; Get-Content -LiteralPath '"'third_party/webview2/Microsoft.Web.WebView2.nuspec' -Encoding UTF8 -TotalCount 16; Get-ChildItem -LiteralPath 'licenses/fonts' -Name; Select-String -LiteralPath 'licenses/fonts/NotoSansSC-OFL.txt' -Pattern 'Reserved Font Name' -ErrorAction SilentlyContinue" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 8ms:
    led_pixels[2 * i] = led_pixels[2 * i + 1] = ((g << 16) | (r << 8) | b) << 8;
  }
  dma_channel_set_read_addr(led_dma, led_pixels, false);
  dma_channel_set_trans_count(led_dma, 16, true);
  for (int i = 0; i < 3; i++)
    pwm_set_gpio_level(4 + i, policy_output ? effect[24 + i] : fet[i]);
}
void tud_cdc_line_state_cb(uint8_t itf, bool dtr, bool rts) {
  (void)rts;
  if (dtr)
    return;
  tud_cdc_n_read_flush(itf);
  tud_cdc_n_write_clear(itf);
  uint32_t now = to_ms_since_boot(get_absolute_time());
  bool hid_game = io_seen && now - io_last_ms < 250;
  if (itf == 0) {
    if (!hid_game)
      lighting_closed(&light_runtime, now);
    scan = heartbeat_seen = false;
    gn = 0;
  } else if (itf == 1) {
    light_runtime.detection_session = false;
    live = false;
    management.used = 0;
    if (maintenance) {
      maintenance = false;
      stop_lights();
    }
  } else if (itf == 2) {
    if (!hid_game)
      lighting_closed(&light_runtime, now);
    memset(&lp[0], 0, sizeof lp[0]);
  }
}
void tud_umount_cb(void) {
  memset(&light_runtime, 0, sizeof light_runtime);
  scan = heartbeat_seen = maintenance = live = false;
  io_seen = false;
  io_command_head = io_command_tail = io_reply_head = io_reply_tail = 0;
  gn = management.used = 0;
  stop_lights();
}
void curva_hid_command_received(const uint8_t *p, uint16_t n) {
  size_t length;
  uint8_t next = (io_command_head + 1) & 7;
        touch_pack5(&touch, out + 6);
        send_cdc(0, out, 14);
      } else if (scan) {
        uint8_t out[9] = {0x28, 0, 0, 0, 0, 0, 0, 0, 0x29};
        touch_pack5(&touch, out + 1);
        send_cdc(0, out, 9);
      }
    }
    if (live && now - stream >= 20) {
      uint8_t data[164], out[173];
      snapshot(data, now);
      send_cdc(1, out, mgmt_encode(out, 0x40, 0, data, 164));
      stream = now;
    }
    leds_tick(now);
    status_led_tick(now);
    if (boot_at && (int32_t)(now - boot_at) >= 0)
      reset_usb_boot(0, 0);
  }
}
#include "io_compat.h"
#include <string.h>
void io_input_report(uint8_t out[IO_INPUT_BYTES], uint16_t buttons,
                     const Touch *touch, uint16_t sequence) {
  memset(out, 0, IO_INPUT_BYTES);
  out[0] = buttons;
  out[1] = (buttons >> 8) & 0x3f;
  out[2] = sequence;
  out[3] = sequence >> 8;
  for (unsigned i = 0; i < 34; i++)
    if (touch->active[i])
      out[4 + i / 8] |= 1u << (i % 8);
}
bool io_command_valid(const uint8_t *p, size_t received, size_t *length) {
  if (received < 4 || received > IO_COMMAND_BYTES || p[0] != 0xff)
    return false;
  size_t n = (size_t)p[2] + 4;
  if (n > received || n > IO_COMMAND_BYTES)
    return false;
  uint8_t sum = 0;
  for (size_t i = 0; i + 1 < n; i++)
    sum += p[i];
  if (sum != p[n - 1])
    return false;
  *length = n;
  return true;
}
void io_fade_tick(IoFade *f, uint8_t rgb[24], uint32_t now) {
  for (unsigned i = 0; i < 8; i++) {
<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://schemas.microsoft.com/packaging/2012/06/nuspec.xsd">
  <metadata>
    <id>Microsoft.Web.WebView2</id>
    <version>1.0.2903.40</version>
    <authors>Microsoft</authors>
    <requireLicenseAcceptance>false</requireLicenseAcceptance>
    <license type="file">LICENSE.txt</license>
    <licenseUrl>https://aka.ms/deprecateLicenseUrl</licenseUrl>
    <projectUrl>https://aka.ms/webview</projectUrl>
    <iconUrl>https://aka.ms/webviewlogo</iconUrl>
    <description>The WebView2 control enables you to embed web technologies (HTML, CSS, and JavaScript) in your native applications powered by Microsoft Edge (Chromium).
This package is necessary for Win32 C/C++, WPF, and WinForms applications. To learn more about package versions checkout https://aka.ms/wv2-packageversion. To learn best practices checkout: https://aka.ms/wv2-bestpractices.</description>
    <releaseNotes>Release notes are at https://aka.ms/webviewrelease</releaseNotes>
    <copyright>© Microsoft Corporation. All rights reserved.</copyright>
    <tags>Microsoft Web WebView Native native package Edge C++ Win32 WPF WinForms dotnet framework core Webview2</tags>
dmmono-OFL.txt
fredoka-OFL.txt
notosanssc-OFL.txt
zcoolkuaile-OFL.txt

licenses\fonts\NotoSansSC-OFL.txt:1:Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'
licenses\fonts\NotoSansSC-OFL.txt:33:"Reserved Font Name" refers to any names specified as such after the



 succeeded in 187ms:

   8006788:	609c      	str	r4, [r3, #8]
   800678a:	2000      	movs	r0, #0
   800678c:	63d4      	str	r4, [r2, #60]	@ 0x3c
   800678e:	2000      	movs	r0, #0
>  8006790:	b570      	push	{r4, r5, r6, lr}
   8006792:	4d07      	ldr	r5, [pc, #28]	@ (0x80067b0)
   8006794:	2400      	movs	r4, #0
   8006796:	4620      	mov	r0, r4
   8006798:	f001 fb72 	bl	0x8007e80
   800eaf2:	f6b4 00f2 			@ <UNDEFINED> instruction: 0xf6b400f2
   800eaf6:	03ff      	lsls	r7, r7, #15
   800eaf8:	14ff      	asrs	r7, r7, #19
   800eafa:	0000      	movs	r0, r0
>  800eafc:	0197      	lsls	r7, r2, #6
   800eafe:	0000      	movs	r0, r0
   800eb00:	66a5      	str	r5, [r4, #104]	@ 0x68
   800eb02:	0800      	lsrs	r0, r0, #32
   800eb04:	0198      	lsls	r0, r3, #6
   800ec74:	065a      	lsls	r2, r3, #25
   800ec76:	0000      	movs	r0, r0
   800ec78:	6741      	str	r1, [r0, #116]	@ 0x74
   800ec7a:	0800      	lsrs	r0, r0, #32
>  800ec7c:	105b      	asrs	r3, r3, #1
   800ec7e:	0000      	movs	r0, r0
   800ec80:	6791      	str	r1, [r2, #120]	@ 0x78
   800ec82:	0800      	lsrs	r0, r0, #32
   800ec84:	055c      	lsls	r4, r3, #21



exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$bin='"'C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47正式版.bin'; @'
import re, struct, subprocess, sys
from pathlib import Path
obj=r'C:\\Users\\admin\\Documents\\Codex\\2026-10-26\\new-chat\\work\\toolchain\\xpack-arm-none-eabi-gcc-15.2.1-1.1\\bin\\arm-none-eabi-objdump.exe'
p=sys.argv[1]; b=Path(p).read_bytes(); base=0x08004000
addresses=set()
for x in (0x0800eafc,0x0800ec7c,0x200063d4,0x2000609c):
  found=[base+i.start() for i in re.finditer(re.escape(struct.pack('<I',x)),b)]
  print(hex(x), [hex(a) for a in found]); addresses.update(found if x==0x0800eafc else [])
out=subprocess.check_output([obj,'-D','-b','binary','-m','arm','-M','force-thumb','--adjust-vma=0x08004000',p],text=True,errors='replace')
lines=out.splitlines()
for i,line in enumerate(lines):
  if any(f'(0x{a:x})' in line for a in addresses): print('\\n'.join(lines[max(0,i-10):i+40]))
'@ | python - "'$bin' in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 84ms:
0x800eafc ['0x800709c']
0x800ec7c []
0x200063d4 ['0x80061d0', '0x8006220', '0x8006240', '0x800624c', '0x800625c', '0x80062fc', '0x8006344', '0x800636c', '0x8006428', '0x80064ec', '0x8006510', '0x800653c', '0x800668c', '0x8006710', '0x800678c', '0x80067b0', '0x80067e4', '0x8006840', '0x8006868', '0x8006890', '0x80068b0', '0x80068cc', '0x8006920', '0x8006954', '0x800697c', '0x800699c', '0x80069bc', '0x80069dc', '0x80069fc', '0x8006a1c', '0x8006a4c', '0x8006a88', '0x8006ab8', '0x8006b10', '0x8006b2c', '0x8006b68', '0x8006b94', '0x8006bb8', '0x8006c00', '0x8006c20', '0x8006dd8']
0x2000609c ['0x80061c8', '0x800623c', '0x80062f8', '0x8006424', '0x8006494', '0x80064e8', '0x800650c', '0x8006538', '0x8006678', '0x80066a0', '0x80066cc', '0x8006708', '0x8006730', '0x8006788', '0x80067e0', '0x800683c', '0x8006864', '0x800688c', '0x800691c', '0x8006950', '0x8006978', '0x8006a48', '0x8006a84', '0x8006b0c', '0x8006b64', '0x8006b90', '0x8006bb4', '0x8006bfc', '0x8006de0', '0x8007098', '0x8008f44']
 8007018:	1c5b      	adds	r3, r3, #1
 800701a:	b2da      	uxtb	r2, r3
 800701c:	7082      	strb	r2, [r0, #2]
 800701e:	2a03      	cmp	r2, #3
 8007020:	d301      	bcc.n	0x8007026
 8007022:	2200      	movs	r2, #0
 8007024:	7082      	strb	r2, [r0, #2]
 8007026:	4e1b      	ldr	r6, [pc, #108]	@ (0x8007094)
 8007028:	2001      	movs	r0, #1
 800702a:	2400      	movs	r4, #0
 800702c:	4a1b      	ldr	r2, [pc, #108]	@ (0x800709c)
 800702e:	7849      	ldrb	r1, [r1, #1]
 8007030:	f1b6 0630 	subs.w	r6, r6, #48	@ 0x30
 8007034:	f812 3034 	ldrb.w	r3, [r2, r4, lsl #3]
 8007038:	4299      	cmp	r1, r3
 800703a:	d107      	bne.n	0x800704c
 800703c:	2080      	movs	r0, #128	@ 0x80
 800703e:	eb02 07c4 	add.w	r7, r2, r4, lsl #3
 8007042:	70b0      	strb	r0, [r6, #2]
 8007044:	6878      	ldr	r0, [r7, #4]
 8007046:	4780      	blx	r0
 8007048:	7878      	ldrb	r0, [r7, #1]
 800704a:	e002      	b.n	0x8007052
 800704c:	1c64      	adds	r4, r4, #1
 800704e:	2c32      	cmp	r4, #50	@ 0x32
 8007050:	d3f0      	bcc.n	0x8007034
 8007052:	2c32      	cmp	r4, #50	@ 0x32
 8007054:	d101      	bne.n	0x800705a
 8007056:	2182      	movs	r1, #130	@ 0x82
 8007058:	70b1      	strb	r1, [r6, #2]
 800705a:	6869      	ldr	r1, [r5, #4]
 800705c:	7849      	ldrb	r1, [r1, #1]
 800705e:	299e      	cmp	r1, #158	@ 0x9e
 8007060:	d102      	bne.n	0x8007068
 8007062:	78b1      	ldrb	r1, [r6, #2]
 8007064:	2980      	cmp	r1, #128	@ 0x80
 8007066:	d012      	beq.n	0x800708e
 8007068:	f040 0080 	orr.w	r0, r0, #128	@ 0x80
 800706c:	7070      	strb	r0, [r6, #1]
 800706e:	4809      	ldr	r0, [pc, #36]	@ (0x8007094)
 8007070:	3830      	subs	r0, #48	@ 0x30
 8007072:	f7ff ffbb 	bl	0x8006fec
 8007076:	6868      	ldr	r0, [r5, #4]
 8007078:	7801      	ldrb	r1, [r0, #0]
 800707a:	2983      	cmp	r1, #131	@ 0x83
 800707c:	d107      	bne.n	0x800708e
 800707e:	7841      	ldrb	r1, [r0, #1]
 8007080:	2981      	cmp	r1, #129	@ 0x81
 8007082:	d104      	bne.n	0x800708e
 8007084:	7880      	ldrb	r0, [r0, #2]

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Select-String -LiteralPath 'third_party/webview2/build/native/include/WebView2.h' -Pattern 'PostWebMessageAsJson|SetVirtualHostNameToFolderMapping|get_WebMessageAsJson|GetAvailableCoreWebView2BrowserVersionString' | Select-Object -First 14; Get-Content -LiteralPath 'licenses/fonts/notosanssc-OFL.txt' -Encoding UTF8 -TotalCount 14; Select-String -Path 'firmware/src/core.c','io/mai2.cpp' -Pattern 'uint32_t crc32|heartbeat =|void mai2_io_led_set_fet_output' -Context 0,8" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 25ms:

third_party\webview2\build\native\include\WebView2.h:2654:STDAPI GetAvailableCoreWebView2BrowserVersionString(PCWSTR br
owserExecutableFolder, LPWSTR* versionInfo);
third_party\webview2\build\native\include\WebView2.h:2656:STDAPI GetAvailableCoreWebView2BrowserVersionStringWithOption
s(PCWSTR browserExecutableFolder, ICoreWebView2EnvironmentOptions* environmentOptions, LPWSTR* versionInfo);
third_party\webview2\build\native\include\WebView2.h:2775:        virtual HRESULT STDMETHODCALLTYPE PostWebMessageAsJso
n( 
third_party\webview2\build\native\include\WebView2.h:3052:        DECLSPEC_XFGVIRT(ICoreWebView2, PostWebMessageAsJson)
third_party\webview2\build\native\include\WebView2.h:3053:        HRESULT ( STDMETHODCALLTYPE *PostWebMessageAsJson )( 
third_party\webview2\build\native\include\WebView2.h:3315:#define ICoreWebView2_PostWebMessageAsJson(This,webMessageAsJ
son)	\
third_party\webview2\build\native\include\WebView2.h:3316:    ( (This)->lpVtbl -> PostWebMessageAsJson(This,webMessageA
sJson) ) 
third_party\webview2\build\native\include\WebView2.h:5179:        DECLSPEC_XFGVIRT(ICoreWebView2, PostWebMessageAsJson)
third_party\webview2\build\native\include\WebView2.h:5180:        HRESULT ( STDMETHODCALLTYPE *PostWebMessageAsJson )( 
third_party\webview2\build\native\include\WebView2.h:5479:#define ICoreWebView2_2_PostWebMessageAsJson(This,webMessageA
sJson)	\
third_party\webview2\build\native\include\WebView2.h:5480:    ( (This)->lpVtbl -> PostWebMessageAsJson(This,webMessageA
sJson) ) 
third_party\webview2\build\native\include\WebView2.h:5794:        virtual HRESULT STDMETHODCALLTYPE SetVirtualHostNameT
oFolderMapping( 
third_party\webview2\build\native\include\WebView2.h:5984:        DECLSPEC_XFGVIRT(ICoreWebView2, PostWebMessageAsJson)
third_party\webview2\build\native\include\WebView2.h:5985:        HRESULT ( STDMETHODCALLTYPE *PostWebMessageAsJson )( 
Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
> firmware\src\core.c:67:uint32_t crc32(const uint8_t *p, size_t n) {
  firmware\src\core.c:68:  uint32_t c = 0xffffffff;
  firmware\src\core.c:69:  while (n--) {
  firmware\src\core.c:70:    c ^= *p++;
  firmware\src\core.c:71:    for (int i = 0; i < 8; i++)
  firmware\src\core.c:72:      c = (c >> 1) ^ ((0u - (c & 1)) & 0xedb88320);
  firmware\src\core.c:73:  }
  firmware\src\core.c:74:  return ~c;
  firmware\src\core.c:75:}
> io\mai2.cpp:246:        heartbeat = 0;
  io\mai2.cpp:247:        sent = {};
  io\mai2.cpp:248:      }
  io\mai2.cpp:249:    }
  io\mai2.cpp:250:
  io\mai2.cpp:251:    input.read(25, [&](auto bytes) { hid.feed(bytes, GetTickCount64()); });
  io\mai2.cpp:252:    const auto tick = GetTickCount64();
  io\mai2.cpp:253:    if (!input.handle.valid()) hid = {};
  io\mai2.cpp:254:    hid.expire(tick);
> io\mai2.cpp:274:      heartbeat = tick + 250;
  io\mai2.cpp:275:    }
  io\mai2.cpp:276:    if (output.handle.valid()) {
  io\mai2.cpp:277:      std::array<Light, 3> lights;
  io\mai2.cpp:278:      {
  io\mai2.cpp:279:        std::lock_guard guard(player.light_mutex);
  io\mai2.cpp:280:        lights = player.lights;
  io\mai2.cpp:281:      }
  io\mai2.cpp:282:      for (size_t slot = 0; slot < lights.size(); ++slot) {
> io\mai2.cpp:377:void mai2_io_led_set_fet_output(uint8_t index, const uint8_t *pwm) {
  io\mai2.cpp:378:  if (index >= 2 || !pwm) return;
  io\mai2.cpp:379:  auto &player = runtime().players[index];
  io\mai2.cpp:380:  std::lock_guard guard(player.light_mutex);
  io\mai2.cpp:381:  apply_light(player, 2, 0x16, {pwm, 3});
  io\mai2.cpp:382:}
  io\mai2.cpp:383:
  io\mai2.cpp:384:void mai2_io_led_cam_set() {}
  io\mai2.cpp:385:void mai2_io_led_dc_update() {}



exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$obj='"'C:/Users/admin/Documents/Codex/2026-10-26/new-chat/work/toolchain/xpack-arm-none-eabi-gcc-15.2.1-1.1/bin/arm-none-eabi-objdump.exe'; "'$bin='"'C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47正式版.bin'; & "'$obj -D -b binary -m arm -M force-thumb --adjust-vma=0x08004000 --start-address=0x08006f78 --stop-address=0x080070a8 $bin' in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:

C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47��ʽ��.bin:     file format binary


Disassembly of section .data:

08006f78 <.data+0x2f78>:
 8006f78:	0670      	lsls	r0, r6, #25
 8006f7a:	0e00      	lsrs	r0, r0, #24
 8006f7c:	f7ff ff4c 	bl	0x8006e18
 8006f80:	b170      	cbz	r0, 0x8006fa0
 8006f82:	f83b 1016 	ldrh.w	r1, [fp, r6, lsl #1]
 8006f86:	f44f 7248 	mov.w	r2, #800	@ 0x320
 8006f8a:	4291      	cmp	r1, r2
 8006f8c:	d205      	bcs.n	0x8006f9a
 8006f8e:	1c49      	adds	r1, r1, #1
 8006f90:	b289      	uxth	r1, r1
 8006f92:	f82b 1016 	strh.w	r1, [fp, r6, lsl #1]
 8006f96:	4291      	cmp	r1, r2
 8006f98:	d304      	bcc.n	0x8006fa4
 8006f9a:	f04f 0801 	mov.w	r8, #1
 8006f9e:	e001      	b.n	0x8006fa4
 8006fa0:	f82b 9016 	strh.w	r9, [fp, r6, lsl #1]
 8006fa4:	f83b 0016 	ldrh.w	r0, [fp, r6, lsl #1]
 8006fa8:	42b8      	cmp	r0, r7
 8006faa:	d900      	bls.n	0x8006fae
 8006fac:	4607      	mov	r7, r0
 8006fae:	1c76      	adds	r6, r6, #1
 8006fb0:	b2f6      	uxtb	r6, r6
 8006fb2:	42a6      	cmp	r6, r4
 8006fb4:	d3e0      	bcc.n	0x8006f78
 8006fb6:	812f      	strh	r7, [r5, #8]
 8006fb8:	f1b8 0f00 	cmp.w	r8, #0
 8006fbc:	d00b      	beq.n	0x8006fd6
 8006fbe:	f885 a001 	strb.w	sl, [r5, #1]
 8006fc2:	2148      	movs	r1, #72	@ 0x48
 8006fc4:	4807      	ldr	r0, [pc, #28]	@ (0x8006fe4)
 8006fc6:	f7fd f958 	bl	0x800427a
 8006fca:	f8a5 9008 	strh.w	r9, [r5, #8]
 8006fce:	f885 9002 	strb.w	r9, [r5, #2]
 8006fd2:	2001      	movs	r0, #1
 8006fd4:	e795      	b.n	0x8006f02
 8006fd6:	f885 9001 	strb.w	r9, [r5, #1]
 8006fda:	e791      	b.n	0x8006f00
 8006fdc:	000f      	movs	r7, r1
 8006fde:	2000      	movs	r0, #0
 8006fe0:	60d0      	str	r0, [r2, #12]
 8006fe2:	2000      	movs	r0, #0
 8006fe4:	5984      	ldr	r4, [r0, r6]
 8006fe6:	2000      	movs	r0, #0
 8006fe8:	0024      	movs	r4, r4
 8006fea:	2000      	movs	r0, #0
 8006fec:	2101      	movs	r1, #1
 8006fee:	7001      	strb	r1, [r0, #0]
 8006ff0:	7841      	ldrb	r1, [r0, #1]
 8006ff2:	f001 013f 	and.w	r1, r1, #63	@ 0x3f
 8006ff6:	1c89      	adds	r1, r1, #2
 8006ff8:	f006 bd14 	b.w	0x800da24
 8006ffc:	e92d 41f0 	stmdb	sp!, {r4, r5, r6, r7, r8, lr}
 8007000:	4824      	ldr	r0, [pc, #144]	@ (0x8007094)
 8007002:	7802      	ldrb	r2, [r0, #0]
 8007004:	2a00      	cmp	r2, #0
 8007006:	d042      	beq.n	0x800708e
 8007008:	7883      	ldrb	r3, [r0, #2]
 800700a:	4d23      	ldr	r5, [pc, #140]	@ (0x8007098)
 800700c:	eb00 1183 	add.w	r1, r0, r3, lsl #6
 8007010:	1d09      	adds	r1, r1, #4
 8007012:	1e52      	subs	r2, r2, #1
 8007014:	6069      	str	r1, [r5, #4]
 8007016:	7002      	strb	r2, [r0, #0]
 8007018:	1c5b      	adds	r3, r3, #1
 800701a:	b2da      	uxtb	r2, r3
 800701c:	7082      	strb	r2, [r0, #2]
 800701e:	2a03      	cmp	r2, #3
 8007020:	d301      	bcc.n	0x8007026
 8007022:	2200      	movs	r2, #0
 8007024:	7082      	strb	r2, [r0, #2]
 8007026:	4e1b      	ldr	r6, [pc, #108]	@ (0x8007094)
 8007028:	2001      	movs	r0, #1
 800702a:	2400      	movs	r4, #0
 800702c:	4a1b      	ldr	r2, [pc, #108]	@ (0x800709c)
 800702e:	7849      	ldrb	r1, [r1, #1]
 8007030:	f1b6 0630 	subs.w	r6, r6, #48	@ 0x30
 8007034:	f812 3034 	ldrb.w	r3, [r2, r4, lsl #3]
 8007038:	4299      	cmp	r1, r3
 800703a:	d107      	bne.n	0x800704c
 800703c:	2080      	movs	r0, #128	@ 0x80
 800703e:	eb02 07c4 	add.w	r7, r2, r4, lsl #3
 8007042:	70b0      	strb	r0, [r6, #2]
 8007044:	6878      	ldr	r0, [r7, #4]
 8007046:	4780      	blx	r0
 8007048:	7878      	ldrb	r0, [r7, #1]
 800704a:	e002      	b.n	0x8007052
 800704c:	1c64      	adds	r4, r4, #1
 800704e:	2c32      	cmp	r4, #50	@ 0x32
 8007050:	d3f0      	bcc.n	0x8007034
 8007052:	2c32      	cmp	r4, #50	@ 0x32
 8007054:	d101      	bne.n	0x800705a
 8007056:	2182      	movs	r1, #130	@ 0x82
 8007058:	70b1      	strb	r1, [r6, #2]
 800705a:	6869      	ldr	r1, [r5, #4]
 800705c:	7849      	ldrb	r1, [r1, #1]
 800705e:	299e      	cmp	r1, #158	@ 0x9e
 8007060:	d102      	bne.n	0x8007068
 8007062:	78b1      	ldrb	r1, [r6, #2]
 8007064:	2980      	cmp	r1, #128	@ 0x80
 8007066:	d012      	beq.n	0x800708e
 8007068:	f040 0080 	orr.w	r0, r0, #128	@ 0x80
 800706c:	7070      	strb	r0, [r6, #1]
 800706e:	4809      	ldr	r0, [pc, #36]	@ (0x8007094)
 8007070:	3830      	subs	r0, #48	@ 0x30
 8007072:	f7ff ffbb 	bl	0x8006fec
 8007076:	6868      	ldr	r0, [r5, #4]
 8007078:	7801      	ldrb	r1, [r0, #0]
 800707a:	2983      	cmp	r1, #131	@ 0x83
 800707c:	d107      	bne.n	0x800708e
 800707e:	7841      	ldrb	r1, [r0, #1]
 8007080:	2981      	cmp	r1, #129	@ 0x81
 8007082:	d104      	bne.n	0x800708e
 8007084:	7880      	ldrb	r0, [r0, #2]
 8007086:	2880      	cmp	r0, #128	@ 0x80
 8007088:	d101      	bne.n	0x800708e
 800708a:	f7fd fdc1 	bl	0x8004c10
 800708e:	e8bd 81f0 	ldmia.w	sp!, {r4, r5, r6, r7, r8, pc}
 8007092:	0000      	movs	r0, r0
 8007094:	6404      	str	r4, [r0, #64]	@ 0x40
 8007096:	2000      	movs	r0, #0
 8007098:	609c      	str	r4, [r3, #8]
 800709a:	2000      	movs	r0, #0
 800709c:	eafc 0800 			@ <UNDEFINED> instruction: 0xeafc0800
 80070a0:	491c      	ldr	r1, [pc, #112]	@ (0x8007114)
 80070a2:	4b1b      	ldr	r3, [pc, #108]	@ (0x8007110)
 80070a4:	2808      	cmp	r0, #8
 80070a6:	f891  	ldrb.w	r2, [r1, #140]	@ 0x8c

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$obj='"'C:/Users/admin/Documents/Codex/2026-10-26/new-chat/work/toolchain/xpack-arm-none-eabi-gcc-15.2.1-1.1/bin/arm-none-eabi-objdump.exe'; "'$bin='"'C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47正式版.bin'; & "'$obj -D -b binary -m arm -M force-thumb --adjust-vma=0x08004000 --start-address=0x0800da24 --stop-address=0x0800da88 $bin; & $obj -D -b binary -m arm -M force-thumb --adjust-vma=0x08004000 --start-address=0x08006740 --stop-address=0x08006788 $bin' in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:

C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47��ʽ��.bin:     file format binary


Disassembly of section .data:

0800da24 <.data+0x9a24>:
 800da24:	e92d 41f0 	stmdb	sp!, {r4, r5, r6, r7, r8, lr}
 800da28:	4e15      	ldr	r6, [pc, #84]	@ (0x800da80)
 800da2a:	4680      	mov	r8, r0
 800da2c:	460c      	mov	r4, r1
 800da2e:	68b0      	ldr	r0, [r6, #8]
 800da30:	1d36      	adds	r6, r6, #4
 800da32:	2700      	movs	r7, #0
 800da34:	6a45      	ldr	r5, [r0, #36]	@ 0x24
 800da36:	4630      	mov	r0, r6
 800da38:	f000 f8fa 	bl	0x800dc30
 800da3c:	2803      	cmp	r0, #3
 800da3e:	d11b      	bne.n	0x800da78
 800da40:	4810      	ldr	r0, [pc, #64]	@ (0x800da84)
 800da42:	7841      	ldrb	r1, [r0, #1]
 800da44:	2900      	cmp	r1, #0
 800da46:	d0fc      	beq.n	0x800da42
 800da48:	2100      	movs	r1, #0
 800da4a:	7041      	strb	r1, [r0, #1]
 800da4c:	4641      	mov	r1, r8
 800da4e:	f105 0040 	add.w	r0, r5, #64	@ 0x40
 800da52:	4622      	mov	r2, r4
 800da54:	4680      	mov	r8, r0
 800da56:	f7fc fd5d 	bl	0x800a514
 800da5a:	2c40      	cmp	r4, #64	@ 0x40
 800da5c:	d206      	bcs.n	0x800da6c
 800da5e:	1928      	adds	r0, r5, r4
 800da60:	f1c4 0240 	rsb	r2, r4, #64	@ 0x40
 800da64:	2100      	movs	r1, #0
 800da66:	3040      	adds	r0, #64	@ 0x40
 800da68:	f7fc fd61 	bl	0x800a52e
 800da6c:	2340      	movs	r3, #64	@ 0x40
 800da6e:	4642      	mov	r2, r8
 800da70:	2181      	movs	r1, #129	@ 0x81
 800da72:	4630      	mov	r0, r6
 800da74:	f000 fc20 	bl	0x800e2b8
 800da78:	4638      	mov	r0, r7
 800da7a:	e8bd 81f0 	ldmia.w	sp!, {r4, r5, r6, r7, r8, pc}
 800da7e:	0000      	movs	r0, r0
 800da80:	71bc      	strb	r4, [r7, #6]
 800da82:	2000      	movs	r0, #0
 800da84:	60e0      	str	r0, [r4, #12]
 800da86:	2000      	movs	r0, #0

C:/Users/admin/Documents/Tencent Files/404725867/FileRecv/PrimeTouch2.47��ʽ��.bin:     file format binary


Disassembly of section .data:

08006740 <.data+0x2740>:
 8006740:	b570      	push	{r4, r5, r6, lr}
 8006742:	4811      	ldr	r0, [pc, #68]	@ (0x8006788)
 8006744:	4c11      	ldr	r4, [pc, #68]	@ (0x800678c)
 8006746:	6840      	ldr	r0, [r0, #4]
 8006748:	7885      	ldrb	r5, [r0, #2]
 800674a:	2d08      	cmp	r5, #8
 800674c:	d305      	bcc.n	0x800675a
 800674e:	2081      	movs	r0, #129	@ 0x81
 8006750:	70a0      	strb	r0, [r4, #2]
 8006752:	2000      	movs	r0, #0
 8006754:	70e0      	strb	r0, [r4, #3]
 8006756:	7120      	strb	r0, [r4, #4]
 8006758:	e014      	b.n	0x8006784
 800675a:	7801      	ldrb	r1, [r0, #0]
 800675c:	f001 013f 	and.w	r1, r1, #63	@ 0x3f
 8006760:	2904      	cmp	r1, #4
 8006762:	d309      	bcc.n	0x8006778
 8006764:	f8b0 1003 	ldrh.w	r1, [r0, #3]
 8006768:	f44f 707a 	mov.w	r0, #1000	@ 0x3e8
 800676c:	4281      	cmp	r1, r0
 800676e:	d900      	bls.n	0x8006772
 8006770:	4601      	mov	r1, r0
 8006772:	4628      	mov	r0, r5
 8006774:	f002 f9c2 	bl	0x8008afc
 8006778:	4628      	mov	r0, r5
 800677a:	f001 fb81 	bl	0x8007e80
 800677e:	70e5      	strb	r5, [r4, #3]
 8006780:	7120      	strb	r0, [r4, #4]
 8006782:	0a00      	lsrs	r0, r0, #8
 8006784:	7160      	strb	r0, [r4, #5]
 8006786:	bd70      	pop	{r4, r5, r6, pc}

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-ChildItem Env: | Where-Object Name -Match 'CODEX|TRIMIND' | Select-Object -ExpandProperty Name; "'$l=Get-Content -LiteralPath '"'firmware/src/usb_descriptors.c' -Encoding UTF8; "'$l[16..25]; $l[44..62]; $l[90..98]; Get-Content -LiteralPath '"'tests/usb_layout_test.py' -Encoding UTF8 -Tail 36; Get-Content -LiteralPath 'tests/touch_reference_test.py' -Encoding UTF8 -Tail 23" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS
CODEX_CI
CODEX_SANDBOX_NETWORK_DISABLED
CODEX_SESSION_ID
CODEX_THREAD_ID
CODEX_TOOL_CALL_ID
CODEX_VERSION
                                    .iManufacturer = 1,
                                    .iProduct = 2,
                                    .iSerialNumber = 3,
                                    .bNumConfigurations = 1};
uint8_t const *tud_descriptor_device_cb(void) {
  device.idProduct = boot_role == 2 ? 0x52a6 : 0x52a5;
  return (const uint8_t *)&device;
}
/* Historical 14-byte key array, Report protocol. The archived descriptor had
   logical maximum 1 despite emitting key usage IDs. Advertise the actual
    TUD_CONFIG_DESCRIPTOR(1, 9, 0, TOTAL_LEN, 0, 100),
    TUD_CDC_DESCRIPTOR(0, 4, 0x81, 8, 0x02, 0x82, 64),
    TUD_CDC_DESCRIPTOR(2, 5, 0x83, 8, 0x04, 0x84, 64),
    TUD_CDC_DESCRIPTOR(4, 6, 0x85, 8, 0x06, 0x86, 64),
    TUD_HID_DESCRIPTOR(6, 7, HID_ITF_PROTOCOL_NONE, sizeof(hid), 0x87, 16, 1),
    TUD_HID_DESCRIPTOR(7, 8, HID_ITF_PROTOCOL_NONE, sizeof(io_input_hid), 0x88, 24, 1),
    TUD_HID_INOUT_DESCRIPTOR(8, 9, HID_ITF_PROTOCOL_NONE, sizeof(io_command_hid),
                             0x09, 0x89, 64, 1)};
uint8_t const *tud_descriptor_configuration_cb(uint8_t index) {
  (void)index;
  return desc;
}
uint16_t const *tud_descriptor_string_cb(uint8_t index, uint16_t langid) {
  (void)langid;
  static uint16_t out[64];
  char serial[2 * PICO_UNIQUE_BOARD_ID_SIZE_BYTES + 1];
#ifdef ARCDECK_PRIME_KEYS
  const char *product = "ArcDeck Prime Zero Keys";
#else
                               uint8_t *buf, uint16_t len) {
  return i == 1 && id == 0 && type == HID_REPORT_TYPE_INPUT
             ? curva_hid_input_get(buf, len) : 0;
}
void tud_hid_set_report_cb(uint8_t i, uint8_t id, hid_report_type_t type,
                           uint8_t const *buf, uint16_t len) {
  if (i == 2 && id == 0 && type == HID_REPORT_TYPE_OUTPUT)
    curva_hid_command_received(buf, len);
}
    d = config[pos:pos+size]
    if kind == 4:
        interfaces[d[2]] = d[5]
    if kind == 5:
        assert d[2] not in endpoints, 'duplicate endpoint address'
        assert (d[2] & 15) <= 15
        endpoints.add(d[2])
    pos += size
assert interfaces == {0: 2, 1: 10, 2: 2, 3: 10, 4: 2, 5: 10, 6: 3, 7: 3, 8: 3}
assert endpoints == {0x81, 2, 0x82, 0x83, 4, 0x84, 0x85, 6, 0x86, 0x87, 0x88, 9, 0x89}
hid = symbol_bytes('hid')
fields = {}
pos = 0
while pos < len(hid):
    tag = hid[pos]
    size = (0, 1, 2, 4)[tag & 3]
    fields[tag & 0xfc] = int.from_bytes(hid[pos+1:pos+1+size], 'little')
    pos += size + 1
assert fields[0x24] == 221, 'logical max must include emitted key usages'
assert fields[0x74] == 8 and fields[0x94] == 14, 'keep fourteen 8-bit array entries'
assert fields[0x80] == 0, 'keys must be an array, not bit variables'
for name,usage,count,out_expected in [('io_input_hid',1,24,False),('io_command_hid',2,64,True)]:
    report = symbol_bytes(name)
    fields = {}; inputs = []; outputs = []; pos = 0
    while pos < len(report):
        tag = report[pos]; size = (0,1,2,4)[tag & 3]
        value = int.from_bytes(report[pos+1:pos+1+size], 'little')
        if tag & 0xfc == 0x80: inputs.append((fields.get(0x74),fields.get(0x94)))
        elif tag & 0xfc == 0x90: outputs.append((fields.get(0x74),fields.get(0x94)))
        else: fields[tag & 0xfc] = value
        pos += 1 + size
    assert fields[0x04] == 0xffca and fields[0x08] == 1, name
    assert report[3:5] == bytes([9, usage]), name
    assert 0x84 not in fields, 'vendor reports must have no Report ID'
    assert inputs == [(8,count)] and outputs == ([(8,count)] if out_expected else []), name
print('USB LAYOUT PASS: compiled 3 CDC + 3 HID, unchanged COM interfaces, unique endpoints, keyboard and FFCA input/command contracts')
Build touch_replay.c with core.c, then pass the resulting executable here.
Captures record the output of the pinned G431 v1.6.1 binary, not this C port.
"""
import hashlib
import json
import struct
import subprocess
import sys
from pathlib import Path

fixtures = json.loads((Path(__file__).parent / 'fixtures/touch-v1.6.1.json').read_text(encoding='utf-8'))
total = 0
for case in fixtures['cases']:
    wire = bytearray(case['map'])
    wire += struct.pack('<34H', *case['threshold'])
    wire += struct.pack('<34H', *case['initial'])
    for frame in case['frames']:
        wire += struct.pack('<34H', *frame)
    result = subprocess.run([str(Path(sys.argv[1]).resolve())], input=wire, capture_output=True, check=True)
    assert len(result.stdout) == len(case['frames']) * 330, case['name'] + ': output size'
    assert hashlib.sha256(result.stdout).hexdigest() == case['state_sha256'], case['name'] + ': reference mismatch'
    total += len(case['frames'])
print(f'TOUCH REFERENCE PASS: {len(fixtures["cases"])} captures, {total} frames, complete state trace')

exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '$l=Get-Content -LiteralPath '"'firmware/src/main.c' -Encoding UTF8; "'$l[875..920]; Select-String -LiteralPath '"'ARCDECK_ROUNDTABLE_HANDOFF.md' -Pattern '"'^### (4'"\\.5|5\\.5|6\\.4|6\\.5|7\\.2|8\\.1|8\\.2|8\\.3)'; Select-String -LiteralPath '.trimind/PROJECT_BRIEF.md' -Pattern '"'^### 5'"\\.[123]'" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
uint16_t curva_hid_input_get(uint8_t *p, uint16_t n) {
  if (n < IO_INPUT_BYTES)
    return 0;
  io_input_report(p, maintenance ? 0 : buttons, &touch, io_sequence);
  if (maintenance)
    memset(p + 4, 0, 5);
  return IO_INPUT_BYTES;
}
static void io_tick(uint32_t now) {
  while (io_command_tail != io_command_head) {
    const uint8_t *p = io_commands[io_command_tail];
    legacy_hid = true;
    game_command(p, now);
    legacy_hid = false;
    io_command_tail = (io_command_tail + 1) & 7;
  }
  if (io_reply_tail != io_reply_head && tud_hid_n_ready(2) &&
      tud_hid_n_report(2, 0, io_replies[io_reply_tail], 64))
    io_reply_tail = (io_reply_tail + 1) & 7;
  static uint32_t input_at;
  if (now - input_at >= 3 && tud_hid_n_ready(1)) {
    uint8_t report[IO_INPUT_BYTES];
    curva_hid_input_get(report, sizeof report);
    if (tud_hid_n_report(1, 0, report, sizeof report)) {
      io_sequence++;
      input_at = now;
    }
  }
}
static void set_psoc_baud(uint32_t baud, uint32_t now) {
  uart_set_irq_enables(uart0, false, false);
  while (uart_is_readable(uart0))
    (void)uart_getc(uart0);
  uart_set_baudrate(uart0, baud);
  uint32_t flags = save_and_disable_interrupts();
  tail = head;
  memset(&psoc, 0, sizeof psoc);
  touch_release(&touch);
  touch.calibrated = false;
  touch.last_frame_ms = now - 101;
  psoc_baud = baud;
  restore_interrupts(flags);
  uart_set_irq_enables(uart0, true, false);
}
int main(void) {
  load_config();

ARCDECK_ROUNDTABLE_HANDOFF.md:221:### 4.5 【新增规范】UF2 `.rodata` 内嵌自识别结构设计
ARCDECK_ROUNDTABLE_HANDOFF.md:350:### 5.5 Bootloader (`0x2101`) 烧录协议与 **MD5 双模强制校验规范**
ARCDECK_ROUNDTABLE_HANDOFF.md:432:### 6.4 同 Hub 免绑定规则、双 P 四类混搭与 `arcdeck_io.dll` 路由状态机
ARCDECK_ROUNDTABLE_HANDOFF.md:450:### 6.5 前端通信抽象（预留未来 Web 基础调参双并行口子）
ARCDECK_ROUNDTABLE_HANDOFF.md:471:### 7.2 已选定轻外壳架构（WebView2 `< 15 MB`）与运行库缺失自检规范
ARCDECK_ROUNDTABLE_HANDOFF.md:490:### 8.1 必审圆桌议题清单（部分已拍板，聚焦待定技术细节）
ARCDECK_ROUNDTABLE_HANDOFF.md:504:### 8.2 三角色并行分工方案（冻结契约后即可在 `C:\Users\admin\Documents\ArcDeck Studio\` 同步开工）
ARCDECK_ROUNDTABLE_HANDOFF.md:512:### 8.3 阶段里程碑与本地可复现验收门禁
.trimind\PROJECT_BRIEF.md:200:### 5.1 构建 `arcdeck_io.dll`、`ArcDeckDiscover.exe` 与运行 ABI / 核心测试
.trimind\PROJECT_BRIEF.md:213:### 5.2 上位机依赖恢复、开发启动、45 项测试、烟测与打包
.trimind\PROJECT_BRIEF.md:254:### 5.3 固件双变体（`ARCDECK_PRIME_KEYS=OFF/ON`）构建与 C/Python 回归验证



exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Select-String -Path 'desktop/src/renderer.js','desktop/src/device.cjs' -Pattern 'role|restart' | Select-Object -First 30; Get-ChildItem -LiteralPath 'third_party/webview2/build/native/x64' | Format-Table Name,Length -HideTableHeaders" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:

desktop\src\renderer.js:316:          role: "button",
desktop\src\renderer.js:599:  $("role").value = c.role;
desktop\src\renderer.js:660:      s.info.serial + " · " + s.info.version + " · " + s.info.bootRole + "P",
desktop\src\renderer.js:680:  const role = currentCom?.role || config?.role;
desktop\src\renderer.js:681:  text("com-role", connected ? role + "P" : "待连接");
desktop\src\renderer.js:709:      `${plan.role}P：触摸 ${plan.touch} / 灯光 ${plan.lighting} / 管理 ${plan.management}`,
desktop\src\renderer.js:725:  if (state.rebootRecommended || state.restartRequired)
desktop\src\renderer.js:726:    $("com-restart").hidden = false;
desktop\src\renderer.js:836:  c.role = Number($("role").value);
desktop\src\renderer.js:1117:            board.role === lastBoard.role,
desktop\src\renderer.js:1229:            port.serial === identity.serial && port.role === identity.role,
desktop\src\renderer.js:1291:  if (Number($("role").value) !== config.role)
desktop\src\renderer.js:1293:  $("com-restart").hidden = true;
desktop\src\renderer.js:1299:    currentCom = { role: preview.plan.role, current: preview.current };
desktop\src\renderer.js:1322:  text("com-confirm-role", preview.plan.role + "P");
desktop\src\renderer.js:1440:    $("role").value = c.role;
desktop\src\device.cjs:55:          board.label = `${board.path} · ${board.backend === "prime" ? "Prime Zero" : "Curva 
Zero"} · ${board.role}P · ${board.serial.slice(-6)}`;
desktop\src\device.cjs:145:          board.role !== this.info.bootRole)



WebView2Loader.dll         165968
WebView2Loader.dll.lib       2916
WebView2LoaderStatic.lib 10273032



web search: 
exec
"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content -LiteralPath 'desktop/package.mjs' -Encoding UTF8 -TotalCount 60; Get-Content -LiteralPath 'scripts/release-firmware.py' -Encoding UTF8 -TotalCount 31; Get-Content -LiteralPath 'firmware/CMakeLists.txt' -Encoding UTF8" in C:\Users\admin\Documents\ArcDeck Studio
 succeeded in 0ms:
import { packager } from "@electron/packager";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
execFileSync(process.execPath, ["native/build.cjs"], {
  stdio: "inherit",
  windowsHide: true,
});
const version = JSON.parse(await fs.readFile("package.json", "utf8")).version;
const paths = await packager({
  dir: ".",
  name: "ArcDeckStudio",
  platform: "win32",
  arch: "x64",
  out: "../release/desktop-" + version,
  overwrite: true,
  prune: true,
  asar: { unpack: "**/*.node" },
  ignore: [/^\/package\.mjs$/, /^\/native$/],
  win32metadata: {
    CompanyName: "Curva DIY",
    FileDescription: "ArcDeck Studio",
    ProductName: "ArcDeck Studio",
  },
});
for (const dir of paths) {
  await fs.copyFile(
    "native/bin/CurvaComHelper.exe",
    path.join(dir, "resources/CurvaComHelper.exe"),
  );
  await fs.copyFile(
    "native/bin/ArcDeckDiscover.exe",
    path.join(dir, "resources/ArcDeckDiscover.exe"),
  );
  await fs.copyFile("../LICENSE", path.join(dir, "ArcDeckStudio-LICENSE.txt"));
  await fs.copyFile("../THIRD_PARTY.md", path.join(dir, "THIRD_PARTY.md"));
  await fs.copyFile("开始使用.md", path.join(dir, "开始使用.md"));
  await fs.copyFile(
    "../docs/ARCDECK_ALPHA12.md",
    path.join(dir, "开发预览.md"),
  );
  await fs.cp("../licenses/fonts", path.join(dir, "licenses/fonts"), {
    recursive: true,
  });
}
console.log(paths.join("\n"));
import hashlib
import json
import shutil
import re
import sys
from pathlib import Path

source, target = map(Path, sys.argv[1:3])
version = re.search(r'#define VERSION "([^"]+)"', (Path(__file__).resolve().parents[1] / 'firmware/src/main.c').read_text(encoding='utf-8')).group(1)
target.mkdir(parents=True, exist_ok=True)
file = target / f'curva-rp2040-zero-v{version}.uf2'
shutil.copyfile(source, file)
manifest = dict(target='curva-rp2040-zero-v1', family='0xe48bff56', flashSize=2097152, schema=1,
                version=version, sha256=hashlib.sha256(file.read_bytes()).hexdigest())
Path(str(file) + '.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
print(file)
cmake_minimum_required(VERSION 3.13)
if(NOT PICO_SDK_PATH)
  set(PICO_SDK_PATH $ENV{PICO_SDK_PATH})
endif()
include(${PICO_SDK_PATH}/external/pico_sdk_import.cmake)
project(curva_rp2040 C CXX ASM)
set(CMAKE_C_STANDARD 11)
pico_sdk_init()
add_executable(curva_rp2040 src/main.c src/core.c src/io_compat.c src/lighting.c src/status_led.c src/usb_descriptors.c)
option(ARCDECK_PRIME_KEYS "Declare Prime Zero RP2040 identity" OFF)
if(ARCDECK_PRIME_KEYS)
  target_compile_definitions(curva_rp2040 PRIVATE ARCDECK_PRIME_KEYS=1)
endif()
target_include_directories(curva_rp2040 PRIVATE src)
target_compile_options(curva_rp2040 PRIVATE -Wall -Wextra -Werror)
target_link_libraries(curva_rp2040 pico_stdlib pico_unique_id hardware_uart hardware_pwm hardware_pio hardware_dma hardware_flash hardware_sync hardware_watchdog tinyusb_device tinyusb_board)
pico_generate_pio_header(curva_rp2040 ${CMAKE_CURRENT_LIST_DIR}/src/ws2812.pio)
pico_enable_stdio_usb(curva_rp2040 0)
pico_enable_stdio_uart(curva_rp2040 0)
pico_set_program_name(curva_rp2040 "Curva RP2040-Zero")
pico_set_program_version(curva_rp2040 "0.1.0-alpha.4")
pico_add_extra_outputs(curva_rp2040)
# The last two 4 KiB sectors are reserved for journalled configuration.
target_link_options(curva_rp2040 PRIVATE "-Wl,-T,${CMAKE_CURRENT_LIST_DIR}/config_guard.ld")

web search: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security

## 最终收敛总结（by 4n · Gemini 4 Neon (XHigh 统领)）
