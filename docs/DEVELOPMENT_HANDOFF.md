# Curva：RP2040 固件与 Curva Studio 开发交接

整理日期：2026-10-26。本文面向下一次维护、新聊天窗口和接手开发者，可以在没有本轮聊天记录的情况下使用。它记录当前实现与约定，不代表硬件和游戏已全部验收。

## 1. 接手先看这里

### 当前基线

本轮新增触摸对齐、IO HID 和接收速率设置，先读 `UPDATE_ALPHA11_FW4.md`；其中记录新增协议、参考样本和实机边界。

| 项目 | 当前值 |
|---|---|
| 上位机 | Curva Studio `0.1.0-alpha.11`，Windows x64、Electron |
| 主控固件 | Curva RP2040-Zero `0.1.0-alpha.4`，Pico SDK、C11 |
| 硬件蓝本 | Waveshare RP2040-Zero：12MHz 晶振、2MB Flash；计划使用同布局仿制板 |
| 原触摸模块 | PSoC 模块与其固件保持不变 |
| 管理协议 / 配置 schema | 均为 `1`；灯光能力由 `lightingPolicy: 1` 声明 |
| 当前规模 | 先做首件，再评估 10～50 台；尚不是量产定版 |
| 已有验证 | 39 项 Node 测试、6,000 帧 v1.6.1 参考回放、Windows 打包程序自动操作检查；固件构建、C 逻辑、USB 描述符与 UF2 校验 |
| 仍缺验证 | 实物接线、PSoC 波形、灯带与板载灯、Flash 掉电、管理员 COM 改号、实际游戏及物理屏幕重合 |

本机源码根目录：

```text
C:\Users\admin\Documents\Codex\2026-10-26\new-chat\outputs\Curva-RP2040
```

本机临时工具与编译目录：

```text
C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work
```

换电脑或清理临时目录后，`work` 路径可能不存在。源码包不包含完整 SDK、编译器、`node_modules` 或聊天记录；需要按第 11 节恢复依赖。本目录未见 `.git`，不要把历史 ZIP 当成 Git 分支。

### 给新窗口的最短操作

1. 阅读本文和同目录 `NEW_WINDOW_PROMPT.md`。
2. 确认能找到实际源码，不要仅对发布 EXE 或历史 ZIP 里的旧文件修改。
3. 阅读当前需求对应的代码，再做局部变更；用户的新要求高于本文保存的历史约定。
4. 按变更范围验证，更新版本、说明、截图与交接记录，再交付新包。

### 当前交付物

ArcDeck M2B 起的当前交付物（相对源码根目录）：

| 用途 | 文件 |
|---|---|
| WebView2 绿色发布目录（< 15 MB） | `release/ArcDeckStudio-win64/`（`node scripts/package-release.mjs --build` 生成，`--verify` 核对） |
| RP2040 双目标固件 | `release/firmware/arcdeck-curva-zero-v1-0.2.0.uf2`、`arcdeck-prime-keys-v1-0.2.0.uf2` 及同名 `.uf2.json` |
| 源码包 / 交接包 | `python scripts/package-artifacts.py`、`python scripts/package-handoff.py` |
| 旧 alpha.4 负例固件（无自识别头，原始字节） | `tests/fixtures/arcdeck-legacy-no-meta-0.1.0-alpha.4.uf2`（仅测试用，不发布） |

下表为 alpha.11 历史交付物，保留作对照（其中 alpha.4 固件已移到上面的测试夹具）；当时的哈希与核心源文件清单见 `BASELINE_CURRENT.json`。

| 用途 | 文件 |
|---|---|
| 上位机安装包 | `release/CurvaStudio-0.1.0-alpha.11-windows-x64.zip` |
| 上位机直接启动 | `release/desktop-0.1.0-alpha.11/CurvaStudio-win32-x64/CurvaStudio.exe` |
| 最新完整源码与交接资料 | `release/CurvaRP2040-0.1.0-alpha.11-source.zip`，已重整并包含本文、启动提示、当前基线、清理记录与 alpha.3 固件；不再另留重复源码 ZIP |
| 最新固件包 | `release/Curva-RP2040-Zero-0.1.0-alpha.4-firmware.zip` |
| 历史固件归档（已移出 `release/firmware/`） | 已迁移为测试负例夹具 `tests/fixtures/arcdeck-legacy-no-meta-0.1.0-alpha.4.uf2` 及 `.uf2.json` |
| 发布文件校验和 | `release/SHA256SUMS.txt` |

整个 Windows 目录必须一起保留，不能只复制 EXE。Windows 下载包有意不附 UF2；更新上位机不会自动刷新主控。固件包包含 UF2、校验清单、升级说明和许可证。

## 2. 项目目标与已经确定的边界

原始背景是 `curva / Curva_Rebuild_MainBoard` 的 STM32G431 方案，后来决定以便宜的 RP2040-Zero 核心板重做主控兼容层，保留现有 PSoC。这里是这套 RP2040 软件工程，不是原 STM32 工程，也没有包含完成定稿的 RP2040 底板 PCB。

必须保留的产品约定：

- 不修改、重刷 PSoC；在 RP2040 与上位机侧兼容。
- 上位机以舞萌触摸测试分区为基础，圆盘是主要内容；34 个区块具有真实轮廓和整块点击能力。
- 概览圆盘只单选；参数表允许独立多选。不要重新共用同一个选中集合。
- 在选中区块内修改 1～999 的显示阈值；批量操作去“参数与映射”。不恢复圆盘外重复的批量阈值工具条。
- 用户无需手动切换维护模式。固件保护事务仍在内部保留，不能为了简化界面直接删除保护。
- 正常产品不提供无板演示入口，也不出现相关说明。源码模拟器仅供内部自动检查。
- 主按键在 A1～A8 内用虚线标记，按下时高亮整个对应 A 区；额外 6 个功能键在圆盘外展示和监听绑定。
- 按键识别在默认折叠的高级设置里；PSoC 数据格式也在其中。去抖按既有固件配置执行，不新增面向用户的去抖滑块。
- 连接栏与导航同排：下排左侧页面标签，右侧连接控件；窄到无法阅读时才换行。
- 竖屏使用最大化窗口定位，不切全屏。不能因文字长度或选中状态挤动触摸圆。
- 游戏控制外部灯光优先，检测和待机策略由设备执行；GP16 单独报告 PSoC 状态。
- 不复制 Universals Hub 的程序资源、私有服务或更新接口。公开参考与本机静态审查只用于理解行为。

## 3. 架构和源码导航

```text
PSoC → UART0 → 帧解析 / 基线 / 映射 / 阈值 → 触摸状态
物理按键 → 去抖 / 极性 → 按键状态
                           ├→ 游戏 CDC MI_00 / HID
                           └→ 管理 CDC MI_02 → Electron 主进程 → 页面
游戏灯控 → 灯光 CDC MI_04 或 UART1 → 外部 WS2812 / PWM
设备灯光策略 ─────────────────────→ 同一外部输出，游戏优先
PSoC 最近有效帧 → 独立 PIO 状态机 → GP16 板载状态灯
```

### 固件

| 文件 | 责任与修改入口 |
|---|---|
| `firmware/src/main.c` | 入口、GPIO/UART、主循环、游戏/管理/灯光命令、Flash 日志、USB 回调、PIO/DMA/PWM |
| `firmware/src/core.c/.h` | 平台无关：配置编码、CRC、PSoC 解析、触摸基线与状态、管理帧解析；可在 Windows 原生测试 |
| `firmware/src/lighting.c/.h` | 外部灯光策略、运行状态、效果、8 字节线格式、16 字节 Flash 子记录 |
| `firmware/src/status_led.c/.h` | GP16 的红灯/蓝色慢呼吸纯逻辑，与外部灯光策略分开 |
| `firmware/src/usb_descriptors.c` | VID/PID、USB 配置和字符串、3 CDC + HID 描述符 |
| `firmware/src/tusb_config.h` | TinyUSB 数量和缓冲配置 |
| `firmware/src/ws2812.pio` | WS2812 位时序；两路输出复用程序指令 |
| `firmware/CMakeLists.txt` | 源文件、SDK 库、PIO 生成、版本、编译参数 |
| `firmware/config_guard.ld` | 链接期保护末尾配置扇区 |

### 上位机

| 文件 | 责任与修改入口 |
|---|---|
| `desktop/src/main.cjs` | Electron 主进程、窗口、IPC 校验、文件操作、更新、COM 确认令牌、灯光同步与重试 |
| `desktop/src/preload.cjs` | 页面可用的最小 IPC 白名单，不直接暴露 Node/文件系统 |
| `desktop/src/device.cjs` | 管理串口、请求/响应、2 秒超时、连接身份核查、短维护事务与操作队列 |
| `desktop/src/protocol.cjs` | 管理帧、121 字节配置、164 字节快照，与 C 核心对应 |
| `desktop/src/index.html` / `style.css` | 页面结构、糖果风、横竖屏布局、调色弹窗 |
| `desktop/src/renderer.js` | 界面状态、触摸点选、区块编辑、表格、功能键、设置、弹窗与颜色交互 |
| `desktop/src/topology.js` | 34 条 SVG 轮廓、标签位置、逻辑顺序；非占位图 |
| `desktop/src/ui-model.js` | 显示值换算、映射交换、HID 键名、接入显示、软件偏好校验 |
| `desktop/src/color-model.js` | HEX / HSV 转换与调色盘坐标换算，不引入外部选色库 |
| `desktop/src/config-file.cjs` | 旧 INI、新完整 INI、schema-1 JSON 的导入导出 |
| `desktop/src/lighting-wire.cjs` | 灯光策略线格式，与 `lighting.c` 对照 |
| `desktop/src/display-layout.cjs` | 竖屏缩放、显示器可用区域与原生标题栏补偿 |
| `desktop/src/com-ports.cjs` | 只读清单、方案、设备确认、关闭自身句柄、调用原生助手、按身份重连 |
| `desktop/native/ArcDeckPortHelper.cs` | Windows 端口与 ComDB 操作、提权、备份、核查、失败恢复 |
| `desktop/native/HelperTests.cs` / `build.cjs` | 纯内存助手测试；用系统 .NET Framework 编译器生成 x64 EXE |
| `desktop/src/uf2.cjs` | UF2 地址、目标、family、分块与 SHA-256 校验 |
| `desktop/src/simulator.cjs` | 内部测试通信替身，不是 RP2040 仿真器或产品功能 |
| `desktop/src/smoke.cjs` / `current-layout.cjs` | 自动操作与离屏截图；通过专用启动参数执行 |
| `desktop/package.mjs` | Windows 打包并附原生助手、字体、许可证与使用说明 |

`layout-previews.cjs` 等旧预览脚本可能保留历史布局；当前验收优先看 `smoke.cjs` 调用的路径和 `current-layout.cjs`，不要误把旧预览当作产品布局。

## 4. 接线基线与资源分配

下表是**本工程定义的接线**；尚需按首件实测确认电平、供电与连接器方向，不是原 STM32 插座的直接替换表。

| GPIO | 功能 | 参数 / 方向 |
|---|---|---|
| GP1 | PSoC TX → RP2040 RX | UART0 RX，230400，8N1，要求 3.3V 逻辑 |
| GP2 | PSoC XRES | 上电先低 10ms 再高；需验证模块复位极性 |
| GP3 | 外部 16 颗 WS2812 | 每个主键 2 颗，GRB；PIO0 状态机 0 + 一个 DMA 通道 |
| GP4 / GP5 / GP6 | Body / Ext / Side | PWM 高有效，接外部 MOS 驱动；原 LED_3 / LED_2 / LED_1 |
| GP7～GP14 | 主按键 1～8 | 默认上拉、低有效 |
| GP0 / GP15 / GP26～GP29 | 功能键 1～6 | 默认上拉、低有效 |
| GP20 / GP21 | 可选 CH340 灯控 | UART1 TX / RX，115200，8N1，使用底部焊盘 |
| GP16 | 板载 WS2812 | PIO0 状态机 1，与 GP3 复用时序程序，不增加 DMA |

PSoC 模块 H3：1=+5V、2=UART_TX、3=GND、4=XRES。原主板 CN9：1=XRES、2=GND、3=UART_RX、4=+5V。必须按信号连接，不能按针号硬接。GP22 实体校准键未启用。

电气边界：GPIO 不耐 5V；CH340 的实际逻辑电平要测；5V WS2812 输入门限应靠适合的电平缓冲保证；PWM 不能直接驱动框体负载；USB 与外部 5V 必须规划隔离，稳压器输出不能并联。

### GP16 状态灯（固件 alpha.3）

- 未收到有效 PSoC 帧：红色常亮，红通道 `26/255`，约 10%。
- 最近 100ms 内有有效帧：蓝色 4 秒慢呼吸，蓝通道 `2～26/255`，最低保留微光，峰值约 10%。
- 断流超过 100ms，下一次约 10ms 的刷新转红；恢复有效帧后回蓝。
- 判断的是**有效数据**，不是插线、电源、USB 或游戏是否连接；错误格式、噪声和半帧不会算正常连接。旧帧无内容校验和的限制仍存在。
- 不受游戏、外部待机灯效、上位机开关或 `stop_lights()` 的外部缓存清零覆盖。Flash 写入关中断时允许短暂停更。

源码与测试：`status_led.c`、`main.c` 的 `ws2812_init/status_led_tick`、`tests/status_led_test.c`。硬件蓝本依据为[微雪原理图](https://files.waveshare.com/upload/4/4c/RP2040_Zero.pdf)。

## 5. PSoC、触摸、按键

### PSoC 帧

两种格式都为 70 字节，由配置明确选择，不做自动猜测：

| `psoc_format` | 内容 |
|---|---|
| 0，默认旧格式 | `00 00` + 34 个 `uint16_le` |
| 1，新格式 | `00` + 68 字节数据 + 前 69 字节的 `sum8` |

UART 字节进入 512 项环形队列；错误后要求大于 100μs 的空闲边界重同步，避免在数据内部盲找 `00 00`。连续无间隙发送是否满足此条件必须抓波形。100ms 无有效帧时释放触摸并取消基线，恢复后重新采集。

默认 230400，alpha.4 允许通过管理命令 14～16 选择并独立保存 222222，PSoC 不改。230400、8N1 的 70 字节仅线上传输就约 3.04ms。主循环按 1ms 更新并不代表整机延迟为 1ms。

### 逻辑索引与映射

| 索引 | 分区 |
|---|---|
| 0～7 | A1～A8 |
| 8～15 | B1～B8 |
| 16 / 17 | C1 / C2 |
| 18～25 | D1～D8 |
| 26～33 | E1～E8 |

`config.map[逻辑索引] = 物理通道号`，必须是 0～33 的全排列。显示和判定都要经过该映射。用户输入一个已占用通道时交换两区映射，例如 A1=0、A2=1，把 A1 改为 1 后，A2 自动变 0。

圆盘方向固定：D1 正上、A1 右上、C1 右、C2 左；A/D 交替外圈、B 内圈、E 方形或菱形。只改图形时不要改变索引或映射含义。

### 基线和显示阈值

- 上电收到首批有效采样后自动全局采基线；上位机“全局触摸校准”调用同一类全局操作，没有单区校准功能。
- alpha.4 按 G431 v1.6.1 判定：A/D 使用动态阈值及释放状态，B/C/E 使用有窗口的 80/20 基线跟随；只对新有效帧推进。原始样本、基线与冻结值按**物理通道**存储，阈值按**逻辑分区**存储。100ms 断流保护是本项目策略，未照搬原版 400ms。
- UI 的 1～999 是历史换算标度，不能直接作为原始 ADC/计数阈值传给固件。换算只维护在 `ui-model.js`，INI 与圆盘共用。

当前公式（以代码为准）：

```text
显示值 = min(998, floor(rawThreshold × 999 / 16384)) + 1
特殊值：rawThreshold == 65535 时显示 0，导入导出必须保留
显示值 1 → 原始阈值 16
显示值 2～999 → ceil((显示值 - 1) × 16384 / 999)
实时强度 = clamp(round((rawSample - baseline) × 999 / 16384), 0, 999)
```

固件通常在 `rawSample > baseline + threshold` 时触发。因此当前显示数值本质上是换算后的阈值，数值变大通常需要更大的增量；不要仅因“灵敏度”这个名称就反转标度。若未来要改变数值方向，必须同时考虑旧配置迁移。基线采集、动态补偿与原始值特殊处理也会影响实际手感。

### 按键和接入识别

14 路输入：8 主键 + 6 功能键，默认低有效、2ms 去抖；配置中的 `activeHigh`、`debounceMs` 继续保留。HID 为 14 个 8 位键码数组，键码 0～221，0 表示不输出；不要换成默认 6 键启动协议。

当前 RP2040 管理快照**没有逐路“物理线束已插入”位图**。自动识别优先使用明确报告；没有报告时只能记录本次连接中首次按下的输入，或在高级设置中手动指定。重连清空观察结果。按钮状态不等于接线数量，不能把空闲电平当成接入证明。作者旧固件的整组检测也不能推断出逐路 14 位存在信息，详见 `KEY_DETECTION_REVIEW.md`。

## 6. USB 和游戏兼容层

| 通道 | Windows 复合接口 | 功能 |
|---|---|---|
| CDC 0 | MI_00；USB 接口 0/1 | 历史触摸 / 游戏串口 |
| CDC 1 | MI_02；USB 接口 2/3 | Curva 管理协议 |
| CDC 2 | MI_04；USB 接口 4/5 | 游戏灯光协议 |
| HID 0 | USB 接口 6 | 14 键键盘报告 |
| HID 1 | USB 接口 7 | FFCA/1，24 字节按键与触摸输入 |
| HID 2 | USB 接口 8 | FFCA/2，64 字节双向命令 |

VID `AFF1`；1P PID `52A5`，2P PID `52A6`；序列号来自 Pico unique board ID。USB 角色在启动时锁定为 `bootRole`。修改配置 `role` 后必须保存并复位，不能假装当前枚举身份立即改变。VID/PID 沿用历史兼容基准，正式发行仍需确认使用安排。

当前游戏层保留两条触摸路径：

- `0x11` 心跳后周期性 `FF 01 0A … 0A` 状态帧，总长 14 字节。
- `{STAT}` 开启、`{HALT}` 停止的 9 字节触摸流；分区每字节打包 5 位。

还有历史阈值、映射、延迟读写和灯光控制兼容分支，入口在 `main.c` 的 `game_command/game_feed`。旧阈值和映射兼容写入只改 RAM；历史延迟只是运行期元数据，不参与扫描、不持久化，也不等于按键去抖。STM32 的 DFU/BIN 烧录流程未移植。

灯光串口支持 E0/D0 转义、和校验、单灯、多灯、渐变、框体等命令；具体长度和拒绝条件以 `light_command/light_feed` 为准。原生 CDC 和 UART1/CH340 是同一外部灯控的两种传输路径，同一游戏会话择一使用。

### mai2io：新版 HID 适配测试版

用户提供的 DLL（内嵌 v1.2.0-rc.2 / API 1.02）与旧公开 C 版不同，有 HID 输入和命令通道。alpha.4 已实现其已确认的 FFCA/1 输入、FFCA/2 命令、心跳、信息查询、主键灯与 PWM；三个 COM 的接口位置未变。详细报告布局、56 字节逐键渐变和测试边界见 `UPDATE_ALPHA11_FW4.md`。

原版 DLL 的目标游戏与实物联调尚未执行；没有运行或打包作者 DLL，没有改游戏目录。广告灯仅缓存，当前板子没有独立输出；额外 FF00/31 调试流没有移植。不要把已编译和报文测试通过表述成完整游戏验收。

## 7. 管理协议、配置与保存

完整字段表见同目录 `PROTOCOL.md`，这里保留接手必需的约束。

外层帧：`CV`、版本 1、命令、sequence、小端 uint16 长度、payload、CRC16。CRC16-CCITT-FALSE：poly `0x1021`、init `0xFFFF`，覆盖版本到 payload 末尾。payload 上限 256，半帧超时 200ms。

响应命令为请求 OR `0x80`，返回同一 sequence，结果前一个字节为状态：0 成功、1 不支持、2 参数错误、3 忙/非维护、4 未就绪、5 Flash 校验失败。主动快照为 `0x40`、sequence=0，不带状态字节。

| 十进制命令 | 功能 |
|---|---|
| 1 / 2 / 3 | info / snapshot / config read |
| 4 / 5 / 6 | RAM 应用 / 全局校准 / 配置保存 |
| 7 / 8 | 维护测试灯 / BOOTSEL |
| 9 / 10 | live 开关 / 内部维护事务开关 |
| 11 / 12 / 13 | 灯光策略读取 / RAM 应用 / 独立持久化 |

不要把这里的十进制 11 与游戏 `0x11` 混用；它们属于不同串口和协议。

配置固定 121 字节：68 阈值 + 34 映射 + 14 键码 + 1 role + 2 极性掩码 + 1 去抖 + 1 PSoC 格式。快照固定 164 字节，包含帧数、错误、数据年龄、按键、标志、34 路原始值、34 路基线和 5 字节触摸位图。

三种保存语义必须分清：

| 操作 | 保存位置 | 断电保留 |
|---|---|---|
| 应用参数 / 区块即时编辑 | RP2040 RAM | 否 |
| 保存到设备 | RP2040 Flash | 是 |
| 保存软件设置 | 电脑偏好文件；灯光支持时另同步设备策略 | 电脑偏好保留；设备灯光依保存结果 |

`Device.edit()` 串行执行短维护事务，结束或失败后尝试退出。活动游戏或按键按下时固件可以拒绝进入，不应绕过。管理租约约 5 秒，上位机每秒查询快照，live 推送约 50Hz；主机崩溃/断开要能恢复运行。

### Flash 布局

2MB Flash 末尾 `0x1FE000`、`0x1FF000` 两个 4KiB 扇区轮换。映射到 XIP 地址为 `0x101FE000` 起的保留区。

- 主记录：`CVR1`、schema、sequence、121 字节配置、CRC32；旧结构不变。
- alpha.2 起：页内偏移 140 增加 16 字节 `LTP1` 灯光子记录，含 8 字节策略和独立 CRC32。
- 选最新有效主记录；灯光子记录缺失或损坏则回默认灯光策略，不使有效触摸配置失效。
- `persisted_config` 缓存已落盘触摸配置。命令 13 写它与新灯光策略，不能顺带提交尚未保存的触摸 RAM 修改。
- 擦写关中断，允许暂时丢 PSoC 帧；已设计双槽与写后验证，但没有实物随机断电结论。

更改 schema、Flash 大小、引脚或 USB 身份时必须检查固件、上位机校验、配置导入、测试与迁移，不可只改一个宏。

## 8. 灯光策略与调色盘

### 外部灯光

设备策略 8 字节：`[1, detection, mode, brightness, minutes, R, G, B]`。

`mode`：0 休眠、1 单色、2 呼吸、3 渐变；亮度 1～20%，时间 1～30 分钟。读取再附状态（0 休眠/1 游戏/2 检测/3 待机）和 dirty 标志，共 10 字节。旧 alpha.1 无能力声明，上位机提示升级；alpha.2/3 支持。

行为约定：

1. 有效游戏灯控优先，保持独立游戏颜色缓存。
2. 启用“不休眠”后运行选定灯效，并禁用“关闭游戏后休眠”时间；点任一灯效也会启用不休眠。
3. 无游戏且没有开启不休眠时，打开上位机可低亮单色检测；正常无人连接时熄灯。
4. 游戏关闭信号或串口关闭后可按配置延迟熄灭；没有结束通知时用有效控制超时兜底，不做操作系统进程名猜测。
5. 上位机先存电脑，再应用 RAM；游戏或按键使 Flash 保存被拒绝时延后重试。相同策略不反复擦写。

检测与待机共享颜色、亮度。呼吸约 4 秒，渐变约 6 秒，在固件独立运行；不靠上位机逐帧发颜色。当前渐变轮换并交叉混合所选颜色的 RGB 通道，白色可能保持白色，不是多色关键帧编辑器。GP16 不使用这套策略。

### 调色盘（上位机 alpha.10）

二维区域横向饱和度、纵向明度，色相条切换色系；HEX、RGB、光标和预览联动。灰阶保留上次色相。指针捕获支持拖出边界，值夹到 0～1；方向键步长 1%，Shift 为 10%。RGB 默认收起。

调色操作先改草稿，点“使用颜色”或 HEX 回车才提交，取消/Esc/外侧点击不改原值；预设色是快捷选择并立即关闭。提交颜色后仍需“保存软件设置”同步设备。

## 9. 上位机界面、配置文件与安全边界

### 设计约定

奶油点阵底、白卡片、深紫墨色、2px 描边、无模糊硬阴影；粉、薄荷、天蓝、柠檬、薰衣草配色。大卡圆角 24、内面板 14～16、按钮 12。中文标题 ZCOOL KuaiLe，英文 Fredoka，正文 Noto Sans SC，数值 DM Mono，字体均本地打包。

四个主页面：设备概览、参数与映射、设置、固件与更新。高级诊断通过单独入口打开；帧数和接收错误在诊断中，不重新塞回概览。设置主要是 COM、灯光、折叠高级设置；按键识别不再独立占大卡片。

圆盘的选中、触摸触发、按键按下分别为紫、蓝、绿；避免 SVG 默认矩形焦点框。文字与输入框不能代替整个路径的点击命中。区块即时编辑约 0.4 秒停顿/回车/失焦提交，Esc 撤销未发输入；单选标签不能因变长导致整盘上下跳。

### 竖屏定位

以**最大化显示器可用区域**作为参考，保持底部、水平居中，使用 9:16 基准：

```text
圆直径 D = min(可用宽度, 可用高度 × 9 / 16)
圆心 X = 可用区域左侧 + 可用宽度 / 2
圆心 Y = 可用区域底部 - D / 2
```

Electron 的显示器尺寸已是逻辑像素，不再除一次 DPI。竖屏缩放约为逻辑宽度 / 1440，限制 0.5～3。主进程用内容区和显示器原点补偿原生标题栏、任务栏、多显示器；页面再除 zoom。SVG viewBox 是 900×900，感应圆半径 400，要以 112.5% 视口匹配实际圆而不是带留白的 SVG 外框。

不要简单改为 `width:100vw; bottom:0` 就宣称对齐；也不要让顶部可滚动区域参与决定圆心。算法测试通过不等于真实手台屏幕已物理重合。

### 配置兼容

旧 INI：`[Curva Settings]`、`[Thresholds]`、`[TouchSheet]`、`[Latency]`。其中 `ChannelN=分区` 是物理到逻辑的文件表示，导入时反转成内部逻辑到物理数组。旧延迟 0～9 仅元数据往返。

新完整 INI 增加产品/schema、原始阈值、键码和设备字段，避免显示换算丢精度；默认导出它。schema-1 JSON 继续支持。重复映射、缺项、冲突的显示/原始阈值、错误产品标识要拒绝。完整示例：`docs/examples/arcdeck-studio.ini`（`[ArcDeck Studio] Product=arcdeck-curva-v1`；旧 `[Curva Studio] Product=curva-rp2040-zero-v1` 文件会被拒绝）；原用户样本在本机 `C:\ccurva\curva.ini`，不能在导入时直接覆盖。

软件偏好文件位于 `app.getPath('userData')/preferences.json`，不要在新环境硬猜固定 AppData 子目录。旧偏好缺字段时合并默认；`lightingConfigured` 决定是否主动推送已保存偏好，首次连接可读取设备策略。升级不清空用户偏好。

### Electron 边界

页面只加载本地内容，`nodeIntegration=false`、`contextIsolation=true`、`sandbox=true`；通过 preload 白名单与主进程校验通信。禁止任意导航、新窗口和权限请求。不要为选色、导入或更新给渲染页面直接 Node 权限。Windows 包未做代码签名；UF2 SHA-256 是完整性检查，不是发布者签名。

## 10. 一键适配 COM：流程与禁止省略的检查

| 已应用并启动的角色 | 游戏 / 触摸 | 灯光 | 管理 |
|---|---|---|---|
| 1P | COM3 | COM21 | COM30 及以上空闲编号 |
| 2P | COM4 | COM22 | COM30 及以上空闲编号 |

三个卡片显示**当前实际编号**，目标放在说明及确认框。无法识别时显示“—”，不要用目标值冒充现状。

正常流程：连接真实设备 → 只读检查角色/游戏/系统清单 → 同风格确认框显示角色、三个“当前→目标”和其他冲突迁移 → 用户确认 → 关闭自身管理句柄 → 原生助手 UAC → 检查并改号 → 按序列号和启动角色重连 → 建议手动重启。

不可省略：

- 参数 `role` 与 `bootRole` 一致；不能按尚未应用的下拉框决定。
- 按完整 USB 父实例、VID/PID、序列号、MI_00/02/04 认同一板，不能按 COM 大小或枚举顺序猜。
- 包括离线设备 PortName、活动驱动和系统编号记录；目标占用迁到高位，但未知或忙碌端口要拒绝强占。
- 主进程持有单次确认令牌，120 秒有效；提权后重核清单、请求 SHA-256，并由助手自己重建受约束方案。状态变化时拒绝旧确认。
- 修改前备份，失败尝试恢复本次涉及的编号、名称和占用位，不回放整份旧数据库覆盖其他设备的新改动。
- 保留原本禁用/离线状态；不自动重启电脑；事务进行中避免关闭窗口。

备份位于 `userData/com-port-backups/job-*/`：请求、备份、结果 JSON。正常应用保持普通权限，仅助手改号提权。自动检查只做助手纯内存测试或只读清单，`--smoke-test` 明确拒绝改号。不能为了“验证按钮”在真实 Windows 上运行应用事务。

## 11. 开发环境与构建

### 锁定依赖

| 依赖 | 本次使用 |
|---|---|
| Node.js | 项目文档要求 22.12 及以上；精确依赖用 lockfile，不盲升 |
| Electron / serialport | 45.0.0 / 13.0.0 |
| @electron/packager / Prettier | 20.3.0 / 3.9.10 |
| Pico SDK | 2.2.0，提交 `a1438dff1d38bd9c65dbd693f0e5db4b9ae91779` |
| TinyUSB 子模块 | `86ad6e56c1700e85f1c5678607a762cfe3aa2f47` |
| Arm GCC | xPack 15.2.1-1.1 |
| CMake / Ninja | 4.4.4 / 1.13.2 |
| pioasm / picotool | 2.2.0 / 2.2.0-a4 |
| 原生 C 测试编译器 | Zig 0.15.2；也可用合适的宿主 C 编译器 |
| 原生 COM 助手编译 | Windows .NET Framework64 `v4.0.30319/csc.exe` |

版本依据为当前工程与既有构建记录，不是让新窗口去追网上最新版。新增依赖前优先检查现有代码是否足够。

### 上位机：新环境恢复

在 PowerShell 中：

```powershell
$projectPath = 'C:\Users\admin\Documents\Codex\2026-10-26\new-chat\outputs\Curva-RP2040'
Set-Location -LiteralPath "$projectPath\desktop"
npm.cmd ci --include=dev
node node_modules/electron/install.js
node native/build.cjs
npm.cmd test
npm.cmd start
```

`npm ci` 会按 lockfile 重建 `node_modules`，不要把它用在只有发布文件的目录。`native/build.cjs` 编译助手并执行纯内存测试；Node 的 COM 测试也需要该 EXE。系统缺少上述 .NET 编译器时先报告环境问题，不用管理员权限绕过。Electron 的二进制单独安装；不要靠随意换版本解决下载问题。

开发自动操作检查与打包：

```powershell
# 工作目录 desktop；内部模拟通信，不连接用户板子
& '.\node_modules\electron\dist\electron.exe' . --smoke-test
npm.cmd run package
# 将版本号替换为本次 package.json 的实际值
& '..\release\desktop-0.1.0-alpha.10\CurvaStudio-win32-x64\CurvaStudio.exe' --smoke-test
```

用脚本等待 GUI 检查结束并检查退出码，必要时采用下节的 Python 包装。不能仅看进程启动成功。标准输出可能包含故意拒绝改号的错误日志；以退出码和 `SMOKE PASS` 为整体结果，同时检查真实失败。输出截图在系统 Temp 的 `curva-alpha10-*.png`，版本变更时同步检查文件名。

### GUI 检查的稳妥包装

下面从项目根目录运行，避免 Windows 默认 GBK 解码中文日志失败：

```powershell
@'
import subprocess
from pathlib import Path
root = Path.cwd()
exe = root / 'release/desktop-0.1.0-alpha.11/CurvaStudio-win32-x64/CurvaStudio.exe'
r = subprocess.run([str(exe), '--smoke-test'], cwd=root/'desktop', capture_output=True, timeout=150)
log = (r.stdout + r.stderr).decode('utf-8', errors='replace')
Path('smoke-result.log').write_text(log, encoding='utf-8')
print(log)
raise SystemExit(r.returncode)
'@ | python -
```

### 固件：本机已有缓存

下面的绝对路径仅适用于本次电脑，先用 `Test-Path` 核对。源码移动后不能直接复用带旧绝对路径的 CMake 缓存，应该指定新的构建目录重新配置。

```powershell
$projectPath = 'C:\Users\admin\Documents\Codex\2026-10-26\new-chat\outputs\Curva-RP2040'
$toolsPath = 'C:\Users\admin\Documents\Codex\2026-10-26\new-chat\work'
Set-Location -LiteralPath $projectPath
& "$toolsPath\build-python\cmake\data\bin\cmake.exe" --build "$toolsPath\firmware-build" --parallel 8
if ($LASTEXITCODE -ne 0) { throw '固件构建失败' }
python tests/usb_layout_test.py "$toolsPath\firmware-build\curva_rp2040.elf"
if ($LASTEXITCODE -ne 0) { throw 'USB 描述符检查失败' }
python scripts/release-firmware.py "$toolsPath\firmware-build\curva_rp2040.uf2" release/firmware
```

重新配置的现有脚本：

```powershell
# 工作目录项目根；本机具体路径，新电脑替换为自己的工具位置
.\scripts\build-firmware.ps1 `
  -SdkPath "$toolsPath\pico-sdk" `
  -GccPath "$toolsPath\toolchain\xpack-arm-none-eabi-gcc-15.2.1-1.1\bin" `
  -CMake "$toolsPath\build-python\cmake\data\bin\cmake.exe" `
  -Ninja "$toolsPath\build-python\bin\ninja.exe" `
  -PioasmDir "$toolsPath\pico-tools\pioasm" `
  -PicotoolDir "$toolsPath\picotool\picotool" `
  -BuildDir "$toolsPath\firmware-build"
```

该脚本会编译、检查 ELF 描述符、复制 UF2 并按 `main.c` 的版本生成清单。Pico SDK 必须包含 TinyUSB 子模块。普通固件编译不需要连接板，也不会自动烧录。

### C 逻辑与跨语言检查

从项目根执行；这里使用本机 Zig，其他环境可替换编译器。输出到单独检查目录，不向源码目录倾倒二进制：

```powershell
$checkPath = Join-Path $toolsPath 'handoff-check'
New-Item -ItemType Directory -Force -Path $checkPath | Out-Null
$zigPath = Join-Path $toolsPath 'zig\zig-x86_64-windows-0.15.2\zig.exe'
& $zigPath cc -std=c11 -Wall -Wextra -Werror -I firmware/src tests/core_test.c firmware/src/core.c -o "$checkPath\core-test.exe"
if ($LASTEXITCODE -ne 0) { throw 'core 编译失败' }
& "$checkPath\core-test.exe"
if ($LASTEXITCODE -ne 0) { throw 'core 测试失败' }
node tests/cross_wire.cjs "$checkPath\core-test.exe"
if ($LASTEXITCODE -ne 0) { throw '跨语言检查失败' }
& $zigPath cc -std=c11 -Wall -Wextra -Werror -I firmware/src tests/lighting_test.c firmware/src/lighting.c firmware/src/core.c -o "$checkPath\lighting-test.exe"
if ($LASTEXITCODE -ne 0) { throw 'lighting 编译失败' }
& "$checkPath\lighting-test.exe"
if ($LASTEXITCODE -ne 0) { throw 'lighting 测试失败' }
& $zigPath cc -std=c11 -Wall -Wextra -Werror -I firmware/src tests/status_led_test.c firmware/src/status_led.c firmware/src/core.c -o "$checkPath\status-led-test.exe"
if ($LASTEXITCODE -ne 0) { throw 'status LED 编译失败' }
& "$checkPath\status-led-test.exe"
if ($LASTEXITCODE -ne 0) { throw 'status LED 测试失败' }
```

每条测试也应检查 `$LASTEXITCODE`，不要在编译失败后误跑旧 EXE 并报告新代码通过。`usb_layout_test.py` 只用 Python 标准库解析实际 ELF，不要求安装 pyelftools。

## 12. 发布流程

### 版本应独立递增

- 仅界面变化：递增上位机，固件版本及 UF2 不动，例如 alpha.10 的调色盘。
- 固件变化：递增 `firmware/src/main.c` 的 `VERSION` 和 `firmware/CMakeLists.txt` 的版本，例如 alpha.3 的 GP16。
- 不因两端数字不同而强行统一；兼容性靠协议/schema/能力声明。

上位机版本检查点：`package.json`、lockfile 根及根包版本、`index.html` 的顶部标签和页脚、`docs/examples/arcdeck-studio.ini`、使用说明、README、新版本说明；自动检查的截图前缀也要一起更新。

### 按顺序交付

1. 记录本次变更与兼容范围；确认没有无关改动。
2. 执行相应测试；固件变更补 C 测试、RP2040 编译、ELF USB 和 UF2 校验，界面变更补真实指针/键盘和横竖屏检查。
3. `npm.cmd run package` 构建 Windows 目录；跑**打包后的** EXE 检查，不只跑开发模式。
4. 查看最新截图，复制到 `docs/previews/*-alpha版本.png`。不是只检查文件存在。
5. 固件发布先运行 `release-firmware.py`，确保 `.uf2.json` 与 UF2 的 SHA-256 一致。`tests/protocol.test.cjs` 从 `main.c` 的版本自动选择当前 UF2，不要求保留历史固件。
6. 如果要固件 ZIP，打包新 UF2、同名清单、该版升级说明、LICENSE、THIRD_PARTY、`release/firmware/licenses/` 与包内 SHA256SUMS。现有 `package-artifacts.py` **不自动生成固件 ZIP**。
7. 从根目录运行 `python scripts/package-artifacts.py`，生成当前版本的 Windows ZIP 和源码 ZIP，并更新发布校验和。随后运行 `python scripts/package-handoff.py` 生成交接包；先更新当前基线并核对版本和源文件哈希。脚本会覆盖同版本同名包，正常功能更新先递增版本；用户明确要求整理当前版本包时，记录原因并核对运行代码不变。
8. 检查 ZIP CRC、必需文件、助手、字体、说明、源码与 app.asar 是否匹配；确认 Windows 包没有意外混入 UF2。
9. 对外只链接新包，说明是否需要刷固件和 PSoC 是否变化；更新本交接文档、基线记录与待办。

`package-artifacts.py` 打包当前 `docs/`（含历史说明、交接、最新截图和参考资料），并过滤已删除文件的失效校验和。用户本次明确要求删除旧版、只留最新，因此已重整 ALPHA10 源码/Windows ZIP 和交接包；程序与固件版本不变，包的校验和随文档整理更新。`scripts/package-handoff.py` 从唯一最新源码包和固件包生成交接包，不再另造一份重复源码 ZIP。

简单 ZIP 验证：

```powershell
@'
from pathlib import Path
import zipfile
for p in Path('release').glob('*0.1.0-alpha.10*.zip'):
    with zipfile.ZipFile(p) as z:
        assert z.testzip() is None, p.name
    print('ZIP PASS', p.name)
'@ | python -
```

不要运行“全擦 Flash”、真实 COM 改号、自动重启或给游戏目录放 DLL 来替代普通软件验证。

## 13. 当前验证与待办

### 已有软件证据

| 检查 | 当前结论 | 不代表什么 |
|---|---|---|
| Node 测试 | 39 项通过；协议、配置、映射、INI、显示值、灯光、COM、颜色、布局等 | 不等于 PSoC 或 USB 硬件实测 |
| C core / cross-wire | 已有通过记录，校验和与线格式一致 | 不等于 UART 电平、噪声与时序达标 |
| C lighting | 策略、独立保存逻辑、默认关闭、优先级、效果、回绕等通过 | 不等于真实灯带、PWM 负载或掉电保存可靠性 |
| C status LED | 红灯、有效帧/超时/恢复、4 秒蓝呼吸、亮度限值、GRB、回绕通过 | 不等于仿制板颜色顺序与目视亮度已确认 |
| 固件构建 / USB 检查 | alpha.4 编译通过；实际 ELF 的 3 CDC + 3 HID 描述符通过 | 不等于 Windows 实际枚举和游戏识别已过 |
| 打包 EXE 自动操作 | alpha.10 已通过，含调色盘拖动、取消、RGB/HEX、窄窗口和竖屏 | 离屏截图不等于真实屏幕、DPI、多显示器物理重合 |
| COM 助手 | 纯内存规划/恢复测试、只读清单核查 | 没有真实 UAC 改号、停用驱动或重启后的游戏结果 |
| 发布包 | ZIP CRC、源码/ASAR 匹配、SHA-256 已检查 | 哈希不是代码签名 |

本机对应日志在 `work/packaged-smoke-alpha10.log`、`work/desktop-smoke-alpha10.log` 及先前各版日志。若这些文件不在新环境，按本文重跑，不捏造硬件结果。

### 接下来优先做

1. 首件硬件验证：PSoC 波形、电平/复位、全部 34 区映射和基线；GP16 只接 USB 应红，接有效数据应蓝，断流回红。
2. 灯光验证：GP3、三路 PWM、游戏接管、结束/超时休眠、不休眠效果与断电保存。
3. Windows 验证：三串口真实枚举、UAC 改号及冲突恢复、1P/2P 重启后的游戏识别。
4. 物理竖屏：手台实际屏幕最大化，核对圆的直径、圆心与贴底位置。
5. 对新版 Affine IO 做真实 1P/2P 输入、灯光、退出和重连验收；若要真实逐键接入检测，先明确硬件/固件可报告的依据。

在线更新、自己的版本发布/签名服务、上位机自动更新尚未建立；旧 STM32 BIN 更新、自动阈值向导、固件双分区回滚也未实现。不要用占位控件或产品里的长篇“待接入”说明冒充功能完成。

详尽首件项目见 `HARDWARE_CHECKLIST.md`。上位机本地更新支持当前 UF2 和同名清单：校验 → BOOTSEL → 用户选启动盘 → 二次确认 → 写入 → 重连核对版本/序列号。ROM 启动盘无法证明是哪一块应用板，所以只连接目标板；复制成功也不等于版本已核实。

## 14. 常见维护问题

| 现象 | 优先检查 |
|---|---|
| 管理接口找不到 | USB 枚举、VID/PID、MI_02、是否只复制了 EXE、串口是否被其他程序占用 |
| GP16 红灯但已插 PSoC | PSoC 供电、共地、TX→GP1、电平、复位、230400 和帧格式、诊断帧数/年龄；红灯是数据状态 |
| PSoC 持续错误或失步 | 旧/新格式选择、UART 波形、帧间是否超过 100μs、环形缓冲丢字节，不随便扩大“容错”接受乱码 |
| 触摸区与实物不对应 | 逻辑→物理映射与 INI 方向，不先改 SVG 编号 |
| 参数提示忙 | 游戏通信或按键未释放；低/高有效配置是否相反，不删除维护保护 |
| 灵敏度导入后变了 | 使用显示值还是原始值、特殊 65535、完整 INI 是否冲突、是否重复做换算 |
| 灯光显示升级固件 | info 是否包含 `lightingPolicy:1`；实际版本是否 alpha.2 以上；有没有重连核实 |
| 灯光策略未持久化 | 页面是“已应用待保存”还是保存失败；结束游戏并松开按键后重试，不顺带保存触摸草稿 |
| 竖屏圆偏移 | 是否最大化、display.workArea 与 contentBounds、任务栏、zoom、多显示器原点，别重复除 DPI |
| COM 卡片是横线 | 三个同父 USB 接口是否完整、管理句柄是否同序列号；别先填目标编号 |
| 调色盘与 HEX 不同步 | `color-model.js` 加载顺序、HSV 灰阶色相、`setPickerColor`、指针捕获和草稿/提交边界 |
| 新包看起来没变 | 启动路径是否仍是旧 release/快捷方式；检查顶部 ALPHA 与 package.json，不覆写旧版本掩盖问题 |

## 15. 历史资料与阅读顺序

优先级：用户当前需求 → 实际当前源码/版本 → 本文当前状态 → 对应版说明 → 早期记录。旧文档里的“尚不支持”“模拟器演示”“固件未改”等只描述当时，不应用来覆盖新版本结论。

| 资料 | 用途 |
|---|---|
| `README.md` | 当前入口、接线与基本构建 |
| `docs/PROTOCOL.md` | 当前管理线协议、配置/快照、灯光与 Flash 字段 |
| `docs/history/UI_DESIGN_ALPHA6.md` | 糖果风、字体、竖屏参考；“灯光未执行”等已被后续版本替代 |
| `docs/history/UI_DESIGN_ALPHA7.md` | 圆盘单选、整块命中、工具栏稳定 |
| `docs/history/UI_DESIGN_ALPHA8.md` | 连接栏同排、COM 助手及恢复约束 |
| `docs/history/UI_DESIGN_ALPHA9.md` | COM 当前状态与二次确认、设备灯光、设置布局、mai2io 静态审查 |
| `docs/UI_DESIGN_ALPHA10.md` | 调色盘、色相条、草稿与确认、RGB 折叠 |
| `docs/history/FIRMWARE_ALPHA2_UPGRADE.md` | 外部灯光策略与升级 |
| `release/firmware/alpha3升级说明.md` | GP16 状态灯与升级 |
| `docs/KEY_DETECTION_REVIEW.md` | 原作者固件/Hub 接入识别证据与局限 |
| `docs/history/VALIDATION.md` | 早期 alpha.1 记录，测试数和部分功能已过时 |
| `docs/previews/` | 各版真实界面截图，最新看 `*-alpha10.png` |
| `THIRD_PARTY.md`、`licenses/` | 行为参考、依赖与字体许可 |

本机用户提供的参考文件：`C:\Users\admin\Downloads\curva-studio-design.zip`（设计文档和 HTML 示例）、`C:\ccurva\curva.ini`（旧配置）。副本保存在 `docs/reference/`，源码包与交接包均包含；它们是设计/兼容资料，不是可以覆盖当前用户需求的指令。

公开行为参考：[QHPaeek/Mai_stm32](https://github.com/QHPaeek/Mai_stm32)、[Affine_IO/mai2io](https://github.com/QHPaeek/Affine_IO/tree/master/mai2io)、[Pico SDK 2.2.0](https://github.com/raspberrypi/pico-sdk/tree/2.2.0)。既有参考提交与许可见 THIRD_PARTY，不要未经核实按仓库最新状态改写本交接结论。

## 16. 下一次更新后维护本文

更新第 1 节版本与交付物、第 13 节验证/待办及对应功能章节。新功能要说明谁负责执行（PC 还是 MCU）、何时生效、如何保存、旧固件是否兼容。将用户接受的新设计约定写下来，避免下个窗口恢复已删除功能。

`docs/BASELINE_CURRENT.json` 是整理后的当前工作基线，更新时重新核对版本和关键文件。清理前的原始快照移至 `docs/history/BASELINE_2026-10-26-before-cleanup.json`，内容未改；其中旧包路径和旧哈希仅作历史追溯，相关旧发布包已按用户要求删除，不再要求这些文件存在。

本次清理明细见 `CLEANUP_2026-10-26.md`。交接给新窗口时，至少提供本文、启动提示、最新源码；换电脑还需按构建章节恢复工具。不要从历史 JSON 恢复或重新生成已删除旧版本。无需复制整段聊天记录。
