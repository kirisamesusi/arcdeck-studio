# ArcDeck Studio 完整项目架构与接手手册

> **最后更新**：2026-12-24  
> **工作区路径**：`c:\Users\admin\Documents\ArcDeck Studio`  
> **最新 `main` 提交**：`ba5d805`（已包含 43 寸 9:16 竖屏机台全屏模式；上一正式发版基线 `d20e913` = **Studio `0.1.0-alpha.22`** / **Firmware `0.2.7`** / **Manifest `seq=12`**）  
> **适用对象**：新开对话窗口的 AI 协作者、后续接手或维护本项目的工程师。阅读本文档即可在 5 分钟内掌握完整硬件、固件、C++ 原生后端、前端双形态 UI、测试体系与一键发版链路。

---

## 1. 项目定位与产品矩阵

**ArcDeck Studio** 是面向自制舞萌（maimai）手台/机台的一体化控制台、固件套件与游戏 IO 驱动，覆盖 4 种硬件形态：

| 形态 ID (`backend`) | 硬件组成 | 管理/数据通路 | 固件可控性 |
|---|---|---|---|
| `curva` | **Curva Zero 一体控制器**（RP2040-Zero + PSoC 34 路 ITO 触摸 + 8 光眼主按键 + 6 功能键 + WS2812B 灯带 + PN532 读卡器） | RP2040 USB 复合设备（4 CDC + 3 HID） | **本仓库完全可控**（`curva-zero` 目标） |
| `prime-combined` | **Prime 合一**（RP2040 按键/灯光/读卡器板 + 外置 PRIME 触摸板） | RP2040 CDC/HID + PRIME USB CDC | 按键板本仓库可控（`prime-keys` 目标）；**PRIME 触摸板原厂固件不可改** |
| `prime-keys-only` | **Prime 纯按键板**（无触摸） | RP2040 CDC/HID | `prime-keys` 目标 |
| `prime-touch-only` | **Prime 纯触摸板** | PRIME USB CDC | 仅上位机调参，原厂固件不可改 |

### 线上仓库与基础设施
- **主源码仓库**：`https://github.com/kirisamesusi/arcdeck-studio.git`（分支 `main`）
- **更新制品仓库**：`https://github.com/kirisamesusi/arcdeck-update.git`（本地默认克隆在同级目录 `C:\Users\admin\Documents\arcdeck-update`）
- **主更新服务器（国内优先）**：`https://update.baka.moe/`（Oracle Cloud `ubuntu@129.203.186.63`，Nginx + Let's Encrypt HTTPS，由 GitHub Actions `sync-to-server.yml` 在推送 `arcdeck-update` 后 ~20 秒自动同步）
- **备更新源（自动容灾）**：`https://raw.githubusercontent.com/kirisamesusi/arcdeck-update/main/`
- **门户与签名清单**：`https://update.baka.moe/`（Candy Pop 下载门户）、`https://update.baka.moe/manifest.json`（Ed25519 离线签名）

---

## 2. 仓库目录全景地图

```text
ArcDeck Studio/
├── firmware/                       # RP2040-Zero C 固件（Pico SDK + TinyUSB + PIO）
│   ├── CMakeLists.txt              # FW_VERSION 定义（当前 0.2.7），支持 curva / prime-keys 双变体
│   ├── build/{curva-zero,prime-keys}/  # 已预配置好的 Ninja 增量编译目录
│   └── src/
│       ├── board_pins.h            # 全部 GPIO 分配与静态防冲突断言、默认 active_high 掩码
│       ├── core.c / core.h         # 协议编解码、CRC16/32、34区触摸引擎（Classic/Enhanced/ITO）、2阶段开机校准、弱区增强
│       ├── button_inputs.h         # GP1A173LCS5F 光眼去抖、常驻热插拔在位状态机、164字节快照保留位编码
│       ├── optical_lab.h           # 实验室上下拉探测状态机（cmd31）
│       ├── main.c                  # 主循环、USB CDC/HID 调度、Flash 双槽日志、维护态、WS2812B DMA、游戏通信
│       ├── lighting.c / lighting.h # 按键灯效策略状态机（SLEEP/GAME/DETECTION/IDLE）
│       ├── status_led.c / .h       # 板载 GP16 单颗状态灯
│       ├── io_compat.c / .h        # ArcDeck HID IO 协议与灯效渐变
│       ├── nfc_*.c / .h            # PN532 读卡器（PIO UART + NFC 灯效）
│       ├── ws2812.pio / pio_uart.pio
│       ├── usb_descriptors.c / tusb_config.h  # 11 接口 USB 描述符（4 CDC + 3 HID）
│       └── fw_meta.c.in / fw_meta.h           # 内嵌 64 字节固件身份元信息（防跨板刷写）
├── io/                             # Windows 原生 C++20 宿主、后端、游戏 IO DLL 与更新器（Zig 编译）
│   ├── build.ps1                   # 一键编译 ArcDeckStudio.exe / arcdeck_io.dll / ArcDeckUpdater.exe + 自测
│   ├── studio_host.cpp             # WebView2 原生窗口宿主、WM_CLOSE 拦截、竖屏无边框全屏与缩放
│   ├── studio_close.hpp            # CloseGuard 关窗握手状态机
│   ├── studio_layout.hpp           # 43寸竖屏 CAD 几何与多屏 ZoomFactor 纯函数（与 display-layout.cjs 1:1）
│   ├── studio_backend.cpp / .hpp   # 设备发现、连接、轮询、动作分发、在线更新任务编排
│   ├── studio_config.cpp / .hpp    # Curva/Prime 协议编解码、preferences.json 互斥读写
│   ├── online_update.cpp / .hpp    # BOOTSEL 自动刷写、Inno Setup 静默自更新、便携 ZIP 自更新、配置回放
│   ├── update_network.cpp / .hpp   # 异步 WinHTTP、主备双源 300s+300s 预算、哈希失败切备源
│   ├── update_manifest.cpp / .hpp  # 清单解析、版本比较、防降级校验
│   ├── update_ed25519.cpp          # 内置固定公钥的 Ed25519 验签
│   ├── arcdeck_updater.cpp         # 便携版原子替换与回滚器
│   ├── mai2.cpp / prime.cpp / studio_prime.cpp # 游戏 IO DLL 与 PRIME 触摸板支持
│   └── firmware_image.cpp / device_io.cpp / json.cpp / update_zip.cpp
├── desktop/                        # 前端 UI 与 Electron 兼容开发宿主
│   ├── package.json                # Studio 版本号真源（当前 0.1.0-alpha.22）
│   └── src/
│       ├── index.html / style.css  # 横屏桌面主界面（Candy Pop 浅/深色双主题）
│       ├── renderer.js             # 主渲染控制器、状态同步、弹窗/校准/更新交互 + Cabinet 桥接导出
│       ├── ui-model.js             # 纯业务模型（阈值换算、全局灵敏度、健康评估、未保存改动汇总等）
│       ├── topology.js             # 34区圆盘 SVG 几何（A1~A8 虚线内外圈物理分离）
│       ├── capabilities.js         # 4 种硬件形态能力隔离矩阵
│       ├── transport.js            # WebView2 / Electron / Mock 传输适配与 OP 白名单
│       ├── mock-host.js            # 离线模拟宿主（5点击 Logo 呼出隐藏预览栏）
│       ├── cabinet-states.js / cabinet-input.js / cabinet-views.js / cabinet-shell.js / cabinet.css
│       │                           # 43寸 9:16 竖屏机台全屏外壳（8键导航 + 双窗安全区）
│       ├── protocol.cjs / device.cjs / main.cjs / preload.cjs / display-layout.cjs # Electron 兼容层
├── installer/ArcDeckStudio.iss     # Inno Setup 单文件安装包脚本（支持 /SILENT 静默覆盖与自动重启）
├── web/update-portal/index.html    # https://update.baka.moe/ 静态下载与固件门户
├── scripts/
│   ├── release.ps1                 # 一键发版总控脚本（同步版本→双UF2→IO→JS测试→安装包→签名→双仓推送→线上核验）
│   ├── build-firmware.ps1          # 单变体 RP2040 固件编译与 USB 布局校验
│   ├── build-installer.ps1         # Inno Setup 打包脚本
│   ├── package-release.mjs         # 组装 release/ArcDeckStudio-win64/（含 FRONTEND 白名单与字体子集化）
│   └── sign-release.mjs            # Ed25519 离线签名、同版本异哈希拦截、2步可逆降级与旧固件下架
├── tests/                          # C / C++ / Python / Node 全栈自动化测试（279+ JS + 原生 + 6000帧触摸回归）
└── docs/                           # 专题架构、协议与规范文档（见第 8 节索引）
```

---

## 3. 硬件与嵌入式固件架构（RP2040-Zero）

### 3.1 GPIO 引脚分配（`firmware/src/board_pins.h`）
| 功能 | GPIO | 说明 |
|---|---|---|
| 主按键 A1 ~ A8 | `GP7 ~ GP14` | Curva 接夏普 `GP1A173LCS5F` 光眼；Prime 接机械开关 |
| 功能键 F1 ~ F6 | `GP0, GP15, GP26, GP27, GP28, GP29` | 机械微动，低电平有效 + 内部上拉，始终视为在位 |
| 按键 WS2812B 灯带 | `GP3` | PIO0 SM0 + DMA，800kHz GRB，共 16 颗灯珠（8 键 × 2 颗） |
| 板载 RGB 状态灯 | `GP16` | PIO0 SM1，与 `GP3` 共用 `curva_ws2812` 时序程序 |
| PSoC 触摸链路 | `GP1` (UART RX), `GP2` (XRES) | 230400 / 222222 baud，34 路电容原始值 |
| NFC PN532 读卡器 | `GP4` (PIO1 RX), `GP5` (PIO1 TX), `GP6` (NFC LED) | PIO1 软件串口 + PIO0 SM2 灯光 |
| 保留游戏串口 | `GP20` (TX), `GP21` (RX) | UART1 灯光转发兼容 |

### 3.2 USB 复合设备布局（11 接口，`usb_descriptors.c`）
- `MI_00` (`CDC0`)：Curva Game（舞萌串口触摸/游戏通信）
- `MI_02` (`CDC1`)：**Curva Management**（Studio 管理协议，帧格式 `'C','V',1,cmd,seq,len16,data...,crc16`）
- `MI_04` (`CDC2`)：Curva Lighting（舞萌串口灯光）
- `MI_09` (`CDC3`)：Curva NFC（Aime/FeliCa 读卡器）
- 3 个 HID 接口：标准 USB 键盘（`q w e d c x z a` + 功能键）、ArcDeck Mai Input、ArcDeck Mai Command

### 3.3 按键与 `GP1A173LCS5F` 光眼关键机制（核心红线）
1. **电气特性**：夏普 `GP1A173LCS5F` 为**集电极开路（Open-Collector）且无内部/外部上拉电阻**——松开通光时强拉 **LOW（≤0.35V）**，按下遮光时呈高阻态。
2. **极性与上拉规则**（`board_pins.h` + `main.c`）：
   - Curva 8 主键默认 `BOARD_BUTTON_DEFAULT_ACTIVE_HIGH_MASK = 0x00ffu`（高电平有效），且 **`board_button_pull_down()` 对 `i < 8` 恒返回 `false`，始终保持 RP2040 内部上拉**！绝不能在 `active_high=1` 时把 Curva 主键切到下拉，否则光眼按下永远变不了 HIGH。
   - 6 功能键与 `prime-keys` 保持低电平有效（`0`）+ 内部上拉不变。
3. **常驻热插拔在位检测**（`button_inputs.h`）：
   - 开机时高电平有效光眼初始 `present = 0`（悬空未插脚被屏蔽为未按，零误触）；
   - 正常上拉下连续 3 次 1ms 采样读到 LOW（≥2ms）立即标为 `present = 1`；
   - **安全热拔出**：仅在**非游戏且 Studio 活跃连接（`!game_busy && studio_live`）**时，每 50ms 做 80μs 下拉探测，持续悬空 **`UNPLUG_MS = 5000ms`（5 秒）** 才降级下线并清零卡住状态；**串口游戏和独立 HID 键盘游玩期间绝不降级，保证长按 Hold 绝不断触**。
   - 实时 8 位在位掩码打包在 164 字节 `cmd2` 快照保留位中（`capMask` bit 6 声明，`out[22] |= present & 0xc0; out[163] |= (present & 0x3f) << 2;`），前端收到 `buttonPresenceMask` 自动隐藏未接主键的虚线与外圈。
4. **键盘输出静音分离**（`main.c`）：
   - `io_buttons_active(now)` 仅在检测到专用按键 IO 心跳（`heartbeat_seen` 或 `io_seen`）时才静音 USB 键盘，**普通 COM 触摸（`scan`）与灯光（`light_runtime`）模式进游戏时 `q w e d c x z a` 照常输出**。
5. **维护态防锁死 & 旧 Flash 迁移**：
   - `cmd10` 进维护态不再因 `buttons != 0` 拒绝，防止异常极性锁死；
   - Flash `page + 208` 写入 `"CVM1"` 标记，旧 `<0.2.5` Flash 自动将全零低 8 位迁成 `0x00ff`，用户后续手动保存后带 `"CVM1"` 不再覆写。

### 3.4 Curva 触摸引擎与弱区增强（`firmware/src/core.c`）
- **三种触摸模式**：`0 = Classic`、`1 = Enhanced`、`2 = ITO 稳星（默认）`。
- **线序映射**：Curva Zero 默认表 `C2 -> CH10`、`E7 -> CH9`（见 `config_boot_wiring()`）。
- **两阶段开机自校准 + 防误杀分级**：
  - 估基线（`estimate_channel`）与核验（`verify_sample` / `recover_references`）均使用 **`median3` 去毛刺** + 去头尾 1% 离群极差；
  - Stage 2 亮按键待机灯后**静置 200ms** 跳过电源瞬态再统计；
  - 波动门限设低阈值地板 `max(T_on / 2, 3 × 全局底噪, 200)`；
  - **真坏区**（连续饱和 `0/65535`、无余量、持续卡死触发、复测失控漂移）才进 `isolated_phys_mask` 硬隔离；
  - **边缘弱区**（如 E7 `T_on=312` 但稳态干净）`faultCode` 保持 `0`（兼容旧版 Studio），照常算基线、**算作 `good` 允许保存 Flash 基准**，仅上报在可选扩展 `weakMask` / `weakBoostMask` 中。
- **弱区优化加成算法**（自动对弱区启用，支持 `cmd32` 逐区三态开关 `开/关/自动`）：
  - **修复 `classic_tick` 吃信号**：先判触再追基线，`Δ > 0.25×T_on` 立即冻结基线，空闲超慢追踪；
  - **0 延迟 34 路 CMRR 共模抵消**：取 ≥8 个健康、未按压、非邻区通道残差中位数，限幅 `±0.1×T_on` 扣除，空闲参考不足自动旁路；
  - **分层触发 + 防断触迟滞**：`Δ > T_on` 当帧 0 延迟触发；`0.8T ~ T` 连续 2 帧补触；`< 0.6T` 连续 2 帧释放。

### 3.5 Flash 双槽日志布局（`main.c`，2×4KB 扇区 ping-pong）
- Page 0（`0..255`）：`0..136` `CVR1` + `Config` + CRC32；`140..155` `LTP2` 灯光策略；`160..171` `CVU1` PSoC 波特率；`176..187` `CVD1` 按键/触摸延迟；`192..207` NFC 灯光；`208..215` `CVM1` 极性迁移印章。
- Page 1（`+256`）：Touch 设置与 34 路可信参考基线 `ref_base`。

---

## 4. 原生 C++ 后端（`io/`）与在线更新架构

### 4.1 宿主与窗口守护
- **正式桌面客户端**：C++20 + WebView2（`io/studio_host.cpp`），编译产物 `ArcDeckStudio.exe`（整包 `< 15 MB`）。
- **逐模块脏状态**：`cmd2` 带 1 字节载荷 `1` 返回 165 字节快照（自动兼容旧固件 164 字节），独立上报 `dirty`（主配置）、`lightingDirty`、`delayDirty`、`nfcLightDirty`、`itoDirty`、`linkDirty`。
- **原生关窗拦截（`studio_close.hpp` + `studio_host.cpp`）**：`WM_CLOSE` → 推送 `close-requested` → 前端在 UI 线程直投 `hold-close` / `cancel-close` / `close-window`（绕过长耗时 worker 如 11 秒零漂，绝不误触发 5 秒超时兜底框）。
- **刷机配置策略**：`firmware-online-flash` 支持第 4 参数 `"saved"`（校验全部模块无未保存脏位）或 `"discard"`（放弃临时试调、刷完不回放未保存修改）。

### 4.2 在线更新与安全校验链
- **Ed25519 离线签名**：公钥硬编码在 `io/update_ed25519.cpp` 与 `scripts/sign-release.mjs`；私钥存放于发布机 `C:\Users\admin\.arcdeck-signing\ed25519-private.pem`（严禁入库）。
- **双源容灾与超时预算（`io/update_network.cpp`）**：
  - 清单检查：主源 12s / 总计 25s；
  - 制品下载：总预算 600s，拆分为**主源 `update.baka.moe` 独立 300s（2×150s）+ 备源 GitHub 独立 300s（2×150s）**，单次读包 30s，支持 `ETag` 断点续传；**主源超时、报错或 `hash-mismatch` 均自动切备源重试**。
- **上位机自更新（`io/online_update.cpp`）**：
  - `.exe` 安装包通道：校验签名与 SHA-256 后写入 `%TEMP%\ArcDeckUpdater\`，以 `/SILENT /NORESTART /CLOSEAPPLICATIONS /RESTARTAPPLICATIONS /DIR="<当前安装目录>"` 静默走进度条覆盖安装并自动重启（不再校验 `ArcDeckStudio-win64` 目录名）；
  - `.zip` 便携版通道：保留兼容。
- **固件在线刷写与可逆降级**：
  - 自动 `cmd8` 进入 BOOTSEL，验证 USB 物理位置、时间戳与 `CURRENT.UF2` 身份防跨板刷写；
  - `sign-release.mjs` 默认允许回退**往前 2 个历史版本**，硬底线 `HARD_FLOOR = "0.2.5"`，自动下架 `<0.2.5` 历史版本，强拦截同版本异哈希覆盖。

---

## 5. 前端双形态架构（横屏桌面 + 竖屏机台全屏）

1. **横屏桌面端**：严格遵循 [docs/FRONTEND_DESIGN_SPEC.md](FRONTEND_DESIGN_SPEC.md)（Candy Pop 风格、浅/深色双主题、四态能力矩阵 `capabilities.js`）。
   - **A1~A8 虚线内外圈物理分离**：外圈 `path.button-ring` 只响应 `button-on`（薄荷绿），内圈 `path.zone` 只响应 `touch-on`（天蓝），互不遮挡；未接光眼时自动隐藏虚线与外圈。
   - **ITO 健康收纳与弱区静音**：ITO 健康位于「高级设置」最底部并**默认折叠收起**；主界面、圆盘、L1/L2 正常校准对弱区完全静音不弹窗，仅在展开 ITO 健康后用独立琥珀黄 `--ad-caution-*` 展示与提供逐区开关。
   - **未保存改动守护**：刷固件、断开设备、关闭窗口前汇总并逐条列出具体改动模块，无改动时秒关零打扰。
   - **隐藏预览栏**：连续点击左上角 Logo 5 次呼出 `#dev-preview-bar` 切换 4 种 Mock 硬件。
2. **43 寸 9:16 竖屏机台全屏模式（Cabinet Shell）**：
   - 详见专项文档 [docs/CABINET_PORTRAIT_ARCHITECTURE.md](CABINET_PORTRAIT_ARCHITECTURE.md)。
   - 基于 `密度板大板.dxf` + 雷鸟 6SE 43 寸（`530×941mm`）精确适配：**顶部 `0~24.4%` 上屏开窗（230mm）** + **中间 `24.4~44.0%` 实心横梁避让死区（184mm）** + **下屏 `44.0~99.5%` Ø522mm 大圆开窗**，支持 8 键机台操作、2.5 秒长按放弃未保存修改等完整交互。

---

## 6. 本机工具链、编译、测试与一键发版指南

### 6.1 本机已就绪的工具链路径
| 工具 | 路径 |
|---|---|
| 固件工具链根目录 (`FirmwareTools`) | `C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work` |
| Pico SDK | `...\work\pico-sdk` |
| ARM GCC (`arm-none-eabi-gcc`) | `...\work\toolchain\xpack-arm-none-eabi-gcc-15.2.1-1.1\bin` |
| CMake / Ninja | `...\work\build-python\cmake\data\bin\cmake.exe` / `...\work\build-python\bin\ninja.exe` |
| pioasm / picotool | `...\work\pico-tools\pioasm` / `...\work\picotool\picotool` |
| Zig（C/C++ 编译与自测） | `...\work\zig\zig-x86_64-windows-0.15.2\zig.exe` |
| Ed25519 签名私钥 | `C:\Users\admin\.arcdeck-signing\ed25519-private.pem` |
| 更新服务器 SSH 密钥 | `C:\Users\admin\Downloads\ssh-key-2026-10-07.key`（`ubuntu@129.203.186.63`） |

### 6.2 常用编译与全量回归测试命令（Windows PowerShell 5.1）
```powershell
# 1. 增量编译双固件 UF2 + USB 描述符布局校验
$cmake = 'C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work\build-python\cmake\data\bin\cmake.exe'
& $cmake --build firmware/build/curva-zero --parallel 8
python tests/usb_layout_test.py firmware/build/curva-zero/curva_rp2040.elf
& $cmake --build firmware/build/prime-keys --parallel 8
python tests/usb_layout_test.py firmware/build/prime-keys/curva_rp2040.elf

# 2. C 固件核心与光眼在位单测（-Werror 零警告）
$zig = 'C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work\zig\zig-x86_64-windows-0.15.2\zig.exe'
& $zig cc -std=c11 -O2 -Wall -Wextra -Werror -Ifirmware/src tests/core_test.c firmware/src/core.c -o "$env:TEMP\core_test.exe"; & "$env:TEMP\core_test.exe"
& $zig cc -std=c11 -O2 -Wall -Wextra -Werror -Ifirmware/src tests/optical_lab_test.c -o "$env:TEMP\optical_lab_test.exe"; & "$env:TEMP\optical_lab_test.exe"

# 3. Python 6000 帧真实抓包 + 20 组弱区触摸参考回归
python tests/touch_reference_test.py

# 4. C++ 原生构建与自测（编译 ArcDeckStudio.exe / arcdeck_io.dll / ArcDeckUpdater.exe）
& 'io\build.ps1' -SelfTest

# 5. 全量 JS 单元测试（279+ 项，含签名、协议、能力隔离、弱区、在位、竖屏机台）
$testFiles = Get-ChildItem tests -Filter '*.test.*' | Sort-Object Name | ForEach-Object { $_.FullName }
node --test $testFiles
```

### 6.3 一键正式发版与测试发版
```powershell
# 正式发版（自动同步版本→编双UF2→IO自测→JS单测→Inno安装包→Ed25519签名→双仓推送→核验 update.baka.moe 上线）
powershell -ExecutionPolicy Bypass -File scripts\release.ps1 `
  -StudioVersion '0.1.0-alpha.23' `
  -FirmwareVersion '0.2.8' `
  -Changelog '条目1;条目2' `
  -Yes

# 仅更新上位机（不重编固件）：加 -NoFirmware 省略 -FirmwareVersion
# 本地测试通道（不污染正式 manifest 和 GitHub）：加 -TestChannel
```

---

## 7. 新窗口接手必读红线（踩坑备忘）

1. **打包静态资源白名单**：只要新增任何前端 `.js` / `.css` 文件，必须**同时**加入 `desktop/src/index.html` 和 `scripts/package-release.mjs` 的 `FRONTEND` 数组，否则安装包会缺文件。
2. **协议与 Flash 严格向后兼容**：新增 `cmd2` / `cmd30` / `cmd1` 字段必须通过 `capMask` 门控并保证旧版 Studio 忽略新位不崩溃；绝不修改已发布字段的语义。
3. **Curva 主键永远不要切内部下拉**：`GP1A173LCS5F` 无上拉电阻，`i < 8` 必须维持 `gpio_pull_up()`。
4. **不要对用户真板擅自写 Flash / 跑零漂**：除非用户明确要求，诊断真实硬件一律只读（`cmd1`/`cmd2`/`cmd3`/`cmd11`/`cmd30`）。
5. **PRIME 原厂触摸板固件不在可控范围**：只做上位机兼容与防错，不试图修改其底层行为。
6. **版本递增防呆**：只要 UF2 或安装包字节有变动，正式发版必须递增版本号，否则 `sign-release.mjs` 会硬拒绝。
7. **Windows PowerShell 5.1 语法**：终端是 PS 5.1（不是 bash 也不是 PS 7），不要用 `&&` / `||` 连接命令；大无符号常量避免 `[uint32]0xffffffff`（用 `[uint32]::MaxValue`）。
8. **实板硬件调试经验**：免费嘉立创 OSP 工艺在加热台/二次焊接后极易在 RP2040-Zero 邮票孔（`GP3`、`GP1`、`GP7/8`）产生假焊；焊前务必涂助焊剂并预镀薄锡；`U_LED_MUX`（`TPS2116DRLR`）未焊时 `+5V_LED` 为 0V。

---

## 8. 专题文档索引

- **前端设计规范（Candy Pop / Token / 布局）**：[docs/FRONTEND_DESIGN_SPEC.md](FRONTEND_DESIGN_SPEC.md)
- **43 寸竖屏机台全屏架构与维护指南**：[docs/CABINET_PORTRAIT_ARCHITECTURE.md](CABINET_PORTRAIT_ARCHITECTURE.md)
- **通信协议与帧格式**：[docs/PROTOCOL.md](PROTOCOL.md)、[docs/TRANSPORT.md](TRANSPORT.md)
- **在线更新与签名架构**：[docs/ONLINE_UPDATE_ARCHITECTURE.md](ONLINE_UPDATE_ARCHITECTURE.md)
- **Curva ITO 稳星与开机校准设计**：[docs/CURVA_ITO_ULTIMATE_SPEC.md](CURVA_ITO_ULTIMATE_SPEC.md)、[docs/MAIN_TEST_MERGE_AND_BOOTCAL_PLAN.md](MAIN_TEST_MERGE_AND_BOOTCAL_PLAN.md)
- **PRIME 触摸板集成资料**：[docs/PRIME_TOUCH_V9_INTEGRATION_PLAN.md](PRIME_TOUCH_V9_INTEGRATION_PLAN.md)
