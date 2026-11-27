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
