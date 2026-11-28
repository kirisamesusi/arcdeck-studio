# ArcDeck Studio 三方跨层联合终审报告

`AUDIT_VERDICT: PASS`

- **终审时间**：2026-11-28 13:35 (+08:00)
- **验收分支**：`bot/arcdeck-delivery-20261128`（基线 `main` = `85493c1` 完好未动）
- **最终代码提交**：`3a7d58f`（包含 Stage 5 三方互审揪出的全部 P0/P1 修复与防跨刷加固）
- **参审三方**：
  - **Claude Opus 5.5 (`opus-h`)**：UF2 64B Meta 三层协议对齐、33 项原生 op / 9 项推送事件、`--verify` 确定性根因定位
  - **GPT-6.2 Sol (`6.2-h`)**：深度对抗性安全与接缝审计（抓出 RP2040 标准 ROM 无 `CURRENT.UF2`、`stats-mask` 矩阵越界、BOOTSEL 确认期间同盘符/同口热插拔、`CURRENT.UF2` 尾块畸形提前返回、`save` 后 `restart` 丢应答）
  - **Gemini 4 (Antigravity 统领)**：跨层接缝复核、全部 P0/P1 闭环修复、全量 8 项回归门禁与真实 Windows WebView2 启动烟测验证

---

## 一、全量合体回归门禁实测结果（Commit `3a7d58f`）

| # | 门禁项目 | 执行命令 | 结果 |
| :--- | :--- | :--- | :---: |
| 1 | 固件 6,000 帧触控参考回放 | `python tests/touch_reference_test.py` | ✅ PASS (`6 captures, 6000 frames, 0 differences`) |
| 2 | 双目标固件 ELF USB 描述符布局 | `python tests/usb_layout_test.py firmware/build/{curva-zero,prime-keys}/curva_rp2040.elf` | ✅ PASS (双 ELF 均通过 `3 CDC + 3 HID`) |
| 3 | 原生 C++20/Zig 构建 + C++ 核心/原生自测 + 绿色打包 | `node scripts/package-release.mjs --build` | ✅ PASS (`-Wall -Wextra -Werror` 零警告，`arcdeck_core_test` / `arcdeck_native_test` / `ArcDeckPortHelper --self-test` 全绿) |
| 4 | 确定性构建 + 发布包逐字节复验 | `powershell io/build.ps1` + `node scripts/package-release.mjs --verify` | ✅ PASS (`32 files, 12,918,928 B = 12.92 MB < 15 MB`) |
| 5 | 发布包内 `ArcDeckPortHelper.exe` 实测 | `release\ArcDeckStudio-win64\ArcDeckPortHelper.exe --self-test` | ✅ PASS (`SELF TEST PASS`) |
| 6 | 发布包内 `ArcDeckStudio.exe` 真实 WebView2 烟测 | `release\ArcDeckStudio-win64\ArcDeckStudio.exe --smoke-test` | ✅ PASS (`exit=0`, 真实 Edge WebView2 启动 + `hello`/`inventory` 握手通过) |
| 7 | `arcdeck_io.dll` (`mai2io 0x0102`) ABI 验证 | `python tests/arcdeck_abi_test.py` | ✅ PASS (x64 DLL 加载、14 项导出、`0x0102`、`fet_output` 空实现) |
| 8 | 前端 / 协议 / 隔离矩阵 / 双 P / BOOTSEL 单测 | `node --test tests/*.test.cjs` | ✅ PASS (**107 / 107 PASS**, 0 fail) |

---

## 二、三方跨层互审闭环记录（全部 P0 / P1 已清零）

| 来源 | 级别 | 发现的问题 | 修复方案与提交 | 复验状态 |
| :--- | :---: | :--- | :--- | :---: |
| GPT-6.2 Sol | **P0** | 标准 RP2040 ROM `RPI-RP2` 只有 `INFO_UF2.TXT` + `INDEX.HTM`，强制读取 `CURRENT.UF2` 会导致真机刷写 0 写入失败 | `io/firmware_image.cpp:223`、`io/studio_backend.cpp:470`、`desktop/src/uf2.cjs:277`、`desktop/src/main.cjs:387` 允许标准 ROM 无 `CURRENT.UF2`（记录型按 `update_.kind` + USB 位置门禁，冷启动强制选型号），存在 `CURRENT.UF2` 时仍强校验 (`c7628c4`) | ✅ 已闭合 |
| GPT-6.2 Sol + Opus 5.5 | **P0** | `release/ArcDeckStudio-win64/` 与 `release/firmware/` 仍为旧构建产物，`--verify` 失败 | 同步 `07:20` 最新含 `roleRestart` 的双 UF2 到 `release/firmware/`，重编重打并通过 `--verify` (`c7628c4`) | ✅ 已闭合 |
| GPT-6.2 Sol | **P0** | `prime-touch-only` 误显 `stats-mask` 触发位掩码，违背 §6.2 隔离矩阵 | `desktop/src/index.html:228` 改为 `data-cap="touch-prime !no-keys"`，仅在 `prime-combo` 显示，同步更新 `tests/capabilities.test.cjs` 与 `e2e-mock.cjs` (`c7628c4`) | ✅ 已闭合 |
| Opus 5.5 | **P0** | `io/build.ps1` 每次调用 .NET 4 `csc.exe` 生成不同 PE 时间戳，导致重跑 `build.ps1` 后 `--verify` 报错 | `io/build.ps1:44-53` 改为源码更新才重编 `ArcDeckPortHelper.exe` 并始终执行 `--self-test` (`826dfe1`) | ✅ 已闭合 |
| GPT-6.2 Sol | **P0** | BOOTSEL 确认弹窗期间同盘符/同 USB 端口热插拔换板可能绕过检查 | `io/studio_backend.cpp:472` 与 `desktop/src/uf2.cjs:296` 跨确认弹窗持续钉住打开的 `INFO_UF2.TXT` 句柄，写前复验句柄重读 + `GetFileInformationByHandle` / `dev+ino` + `rp2040_boot_location` + `installed_target_kind`；`main.cjs:395` 接入 `verifyDrive` (`3a7d58f`) | ✅ 已闭合 |
| GPT-6.2 Sol | **P0** | `CURRENT.UF2` 解析器在首块擦除或首次命中 Meta 时提前返回，跳过后续畸形块 | `io/firmware_image.cpp:236` 与 `desktop/src/uf2.cjs:200` 改为完整扫描校验全部块并检测冲突 Meta，新增尾块畸形单测 (`3a7d58f`) | ✅ 已闭合 |
| GPT-6.2 Sol | **P1** | 双 1P 切 2P 保存角色后，中途关闭向导或 `restart` 丢应答会跳过 `p1.ini -> p2.ini` 迁移 | `desktop/src/renderer.js:1839` 提交后忽略关窗取消；`desktop/src/deck-model.js:206` 捕获 `restart` 异常后继续等待重枚举并迁移绑定 (`c7628c4`, `3a7d58f`) | ✅ 已闭合 |
| GPT-6.2 Sol + Opus 5.5 | **P1** | 残留旧版 `release/desktop-0.1.0-alpha.12/`、`CurvaComHelper.exe` 与文档旧文件名引用 | 清理未跟踪旧目录与旧工具，更新 `docs/DEVELOPMENT_HANDOFF.md` 与 `docs/TRANSPORT.md` (`c7628c4`) | ✅ 已闭合 |

---

## 三、三层已核实对齐的关键契约与产物清单

### 1. 已核实跨层接缝
- **UF2 64B 自识别 Meta**：偏移 `0 / 12 / 14 / 16 / 20 / 44 / 60`、CRC32 多项式 `0xEDB88320`、4B 对齐唯一命中，固件 (`firmware/src/fw_meta.h`, `fw_meta.c.in`) ↔ 原生 (`io/firmware_image.cpp:50`) ↔ 前端/兼容宿主 (`desktop/src/uf2.cjs:32`) 三处完全一致。
- **WebView2 通信与缺失引导**：协议封装 `v / t / id / op / ok / result / error`、33 项原生 op + 9 项推送事件严格对齐；无 WebView2 Runtime 时 `io/studio_host.cpp:78-104` 弹中文 `TaskDialogIndirect`，直链微软官方引导器 (`https://go.microsoft.com/fwlink/p/?LinkId=2124703`) 并支持重新检测。
- **4 类双 P 混搭与免绑路由**：`io/core.cpp:122-156` 严格覆盖双 Curva、Curva + Prime、双板载 Hub Prime、无 Hub 散件 DIY，同 Hub 免绑要求精确 1 台 `psocLink==0` Prime Keys + 1 台非 Bootloader PRIME Touch + 无完整 Curva 干扰。
- **PRIME 协议安全**：`io/prime.cpp:102-110` 与 `desktop/src/prime-model.js:353` 兼容 16/17B `0x5B`（缺省第 8 项显「未知」）；`io/firmware_image.cpp:322-330` 与 `io/prime.cpp:308` 对同一内存复算 Size + MD5 + SHA-256 并检查 BL `0x77` 后才允许 `0x8A` 擦除。
- **字体与体积红线**：4 款可爱字体（`ZCOOLKuaiLe.woff2`、`Fredoka.woff2`、`DMMono-Medium.woff2`、`DMMono-Regular.woff2`）与源目录逐字节一致；绿色发布包总计 **32 文件、`12,918,928 B`（`12.92 MB` / `12.32 MiB`，远低于 `15 MB` 上限，较原 Electron `368.52 MB` 缩减 96.5%）**。

### 2. 最终交付物核心 SHA-256（Commit `3a7d58f`）

| 交付文件 | 大小 | SHA-256 |
| :--- | ---: | :--- |
| `release/ArcDeckStudio-win64/ArcDeckStudio.exe` | 1,549,824 B (1.48 MiB) | `21ab89069bcec3105dfc3ccd1ad3f4b02c6a78ffe01f1ccb93c9196e686157f0` |
| `release/ArcDeckStudio-win64/arcdeck_io.dll` | 680,448 B (664.5 KiB) | `7c551a8408ec1847046529573b57d6f1b1ac3dcf29b2f26b0d24b7268ca33f6f` |
| `release/ArcDeckStudio-win64/ArcDeckDiscover.exe` | 1,220,608 B (1.16 MiB) | `9c3b9f91523efb911a2d3172392802862b488937696a56549e7aff3c3c7b77bd` |
| `release/ArcDeckStudio-win64/ArcDeckPortHelper.exe` | 43,008 B (42.0 KiB) | `9eb5aa2aaebb32e0b68160f223600ffe98dee42139aa0e9463c9a12f6b66039e` |
| `release/ArcDeckStudio-win64/WebView2Loader.dll` | 165,968 B (162.1 KiB) | `462b36fd1be6ca9f7563466a89e57c41ef4a4def3e0a84fa885d203aea4a3aaf` |
| `release/firmware/arcdeck-curva-zero-v1-0.2.0.uf2` | 104,448 B (102.0 KiB) | `c5d0dc09ea9936bc0c35412e5d667eecd8303360e1fe7ecdc756be65a0c72254` |
| `release/firmware/arcdeck-prime-keys-v1-0.2.0.uf2` | 91,136 B (89.0 KiB) | `9c45c501a7af1ebce65abe7335bcd2b3be09ecf51a30af324c81d927584f79d8` |

---

## 四、M3 实物硬件到手后必测清单

- [ ] **RP2040 双固件实刷与防跨刷**：Curva 与 Prime Keys 分别测 Studio 进入 BOOTSEL 和按住 BOOTSEL 冷启动刷写，核对重启后序列号与 `0.2.0` 版本；用测试板验证跨型号选择、弹窗期间同盘符/同 USB 口换板均零写入。
- [ ] **双 1P 冲突一键分 P 与 4 类混搭**：带 `p1.ini` 触发双 1P 冲突切 2P，保存后立即关闭向导，确认自动重枚举 `PID 0x52A6` 且迁移为 `p2.ini`；依次实测双 Curva、Curva+Prime、双板载 Hub Prime、DIY 散件同外置 Hub 在游戏内的按键/触摸/灯光归属。
- [ ] **PRIME Touch 实机验证**：分别测试单接 `prime-touch-only`（不显示 `stats-mask`）与合一 `prime-combo`（显示 `stats-mask`）；验证 `-5..+5` 预设、`ZoneOptimiser` 8s 测噪+按压整定、`0x5B` 16/17B 延迟回包、错误 MD5 固件零擦除阻断、官方白名单 `.bin` 烧录回 AP 读版本。
- [ ] **无 WebView2 Runtime 干净系统验证**：在未预装 WebView2 Runtime 的 Windows 虚拟机运行 `ArcDeckStudio.exe`，确认中文弹窗、微软官方下载跳转、安装后点「重新检测」无缝进入主界面。
- [ ] **硬件物理核查**：确认 `GP4/5/6` 无 PWM 输出、16 颗主键 WS2812 (`GP3`) 与板载状态灯 (`GP16`) 正常、游戏接管时 Studio 自动暂停 `0x46` 流。
