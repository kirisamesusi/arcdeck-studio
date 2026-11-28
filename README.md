# ArcDeck Studio / ArcDeck IO

Windows x64 开发预览：ArcDeck Studio `0.1.0-alpha.12` / ArcDeck IO `0x0102`。先阅读 [ArcDeck 开发预览：使用、构建与实机清单](docs/ARCDECK_ALPHA12.md)。本仓库的历史 Curva 资料与协议仍保留，下文版本信息是旧版基线。

## M2B：WebView2 绿色版前端与打包

- 前端只通过 `desktop/src/transport.js` 与宿主通信（WebView2 `window.chrome.webview` JSON 信封，兼容 Electron 旧桥，预留 WebSerial/WebHID 适配器注册口）；协议见 [docs/TRANSPORT.md](docs/TRANSPORT.md)。
- 页面控件按 `data-cap` 严格显隐（`curva` / `prime-combo` / `prime-keys-only` / `prime-touch-only`），由 `desktop/src/capabilities.js` 统一控制。
- 不接硬件预览各后端：用浏览器打开 `desktop/src/index.html?transport=mock&backend=prime-combo`（可选 `&scenario=dual-1p`、`dual-1p-2p`、`diy-hub`、`diy-hub-busy` 或 `bad-md5`）。
- 测试：`cd desktop && npm test`（即 `node --test ../tests/*.test.cjs`）；浏览器端到端烟测 `cd desktop && npm run e2e`（Electron 无窗口加载真实页面 + 模拟宿主，覆盖四种后端显隐/禁用/焦点、双 1P 向导与散件绑定）。
- 打包：`node scripts/package-release.mjs [--build] [--subset-noto]`，先在 `release/ArcDeckStudio-win64.staging/` 组装，强制检查双目标 UF2、可爱字体逐字节一致、无 `curva-*` 旧命名、总体积 < 15 MB，全部通过后才替换 `release/ArcDeckStudio-win64/`（失败时保留上一份包）。`--verify` 只读核对现有绿色包与当前源码、构建产物逐字节一致。

## Curva RP2040-Zero / Curva Studio（历史基线）

版本：上位机 0.1.0-alpha.11 / 固件 0.1.0-alpha.4，2026-10-26。

当前更新为 ALPHA11 / alpha.4。历史资料集中在 `docs/history/`；开发依赖和本机 SDK 保留。此前目录整理见 [清理记录](docs/CLEANUP_2026-10-26.md)。

后续维护或交给新窗口，请先阅读 [开发交接文档](docs/DEVELOPMENT_HANDOFF.md) 和 [新窗口启动提示](docs/NEW_WINDOW_PROMPT.md)。当前版本、源码导航、硬件与协议约束、构建发布方法、验证边界和待办均已集中整理。

alpha.3 启用 GP16 板载 RGB 作为独立 PSoC 状态灯：未收到有效数据时约 10% 红色常亮；最近 100ms 内收到有效数据时，蓝色以 4 秒周期缓慢呼吸，峰值约 10%。断流后自动转红，恢复有效数据后自动恢复蓝色。无需上位机或游戏运行；不改变外部灯带策略与 PSoC 固件。见 `release/firmware/alpha3升级说明.md`。

本版对齐 G431 v1.6.1 触摸判定，增加新版 IO 的自定义 HID 输入、主键灯和 PWM；高级设置可独立保存接收速率。需要同时更新上位机和 RP2040，PSoC 不动。原调色盘、圆盘交互和配置兼容保留。见 [更新与验证说明](docs/UPDATE_ALPHA11_FW4.md)。

alpha.9 显示设备当前 COM 编号，改号前通过同风格确认框展示角色和全部迁移。灯光新增共享颜色、单色/呼吸/渐变及休眠互斥设置，并由配套 alpha.2 固件独立执行与持久化。见 [本版说明](docs/history/UI_DESIGN_ALPHA9.md)；街机糖果风与竖屏定位基准见 [界面说明](docs/history/UI_DESIGN_ALPHA6.md)。

保留区块内 1～999 灵敏度、表格多选、主键虚线、功能键监听、数字映射交换、INI/JSON 兼容和隐藏诊断。接线与三个 COM 的接口位置不变，另增两个自定义 HID 接口。

这是可编译、可运行的首版原型：主控换为 Waveshare RP2040-Zero 蓝本，PSoC 模块及其固件保持不变。本轮仅做软件测试与 Windows 端口只读检查，尚未完成完整接线、游戏及管理员改号实测，不能直接作为 10～50 台量产定版。

## 先看上位机

打开 `release/desktop-0.1.0-alpha.11/CurvaStudio-win32-x64/CurvaStudio.exe`，选择真实设备的管理接口并连接。无需额外安装 Node.js。竖屏最大化时，圆盘按显示器可用区域底部与水平方向居中对齐。

若下载的是 Windows ZIP，请先将整个压缩包解压到一个文件夹，再双击 EXE，不能只拷贝 EXE。此原型未做 Windows 代码签名。

已有功能：

- 34 路触摸拓扑、原始值、基线、增量和阈值，以及 8 主键 + 6 辅助输入状态。
- 34 路阈值、物理通道映射、14 个 HID 键码、输入极性、去抖、PSoC 帧格式与 1P/2P 配置。
- 连接后校准基线、应用参数并读回、独立保存到 Flash；INI / JSON 导入导出。旧固件的写入保护由上位机自动进入和退出。
- 单通道原始值/基线实时波形，保留最近 3000 帧，暂停、清空、导出所有 34 路 CSV。
- 灯光偏好保存；alpha.2 固件支持检测、休眠和三种待机策略，旧固件显示明确升级提示。
- 本地 UF2 + 清单校验、请求 ROM BOOTSEL、手动选择启动盘写入、重连后核对序列号和版本。

在线版本目录、在线下载和上位机自身自动更新尚未接入；需要自己的发布地址与签名机制。没有复用 Universals Hub 的资源或更新服务。旧 curva.ini 已支持导入；自动阈值向导和历史 STM32 BIN 烧录不在本版内。

## 固件与接线

当前固件为 `release/firmware/arcdeck-curva-zero-v1-0.2.0.uf2`（Curva 主控，target_kind 1）与 `arcdeck-prime-keys-v1-0.2.0.uf2`（Prime Zero Keys，target_kind 2），均内嵌 ArcDeckFwMeta，上位机拒绝跨硬件刷写；同目录 `.uf2.json` 用于上位机校验。旧 alpha.4 固件（无自识别头）已移出发布目录，仅以原始字节保留为测试夹具 `tests/fixtures/arcdeck-legacy-no-meta-0.1.0-alpha.4.uf2`，用于验证“必须拒绝”。下文 GPIO 表为历史基线（GP4/5/6 PWM 已在 M1 移除）。仅适用于本项目下表引脚方案，不能刷入原 STM32 主板，也不是 RP2040-Zero 换上原插座即可使用的方案。

| RP2040 GPIO | 功能 | 方向/说明 |
|---|---|---|
| GP1 | PSoC UART TX → 主控 RX | UART0 RX，230400，8N1，3.3V 逻辑 |
| GP2 | PSoC XRES | 上电低 10ms，然后高；必须首件确认复位极性 |
| GP3 | 外部 WS2812 | 16 颗，每主键 2 颗，PIO + DMA |
| GP4 | Body / 原 LED_3 | PWM，高有效，接外部 MOS 驱动 |
| GP5 | Ext / 原 LED_2 | PWM，高有效，接外部 MOS 驱动 |
| GP6 | Side / 原 LED_1 | PWM，高有效，接外部 MOS 驱动 |
| GP7～GP14 | 主按键 1～8 | 默认上拉、低有效，可逐路改为高有效 |
| GP0、GP15、GP26～GP29 | 辅助键 1～6 | 默认上拉、低有效 |
| GP20 / GP21 | 可选灯控 UART1 TX / RX | 底部焊盘，115200，8N1；为 CH340 保留 |
| GP16 | 板载 WS2812 RGB | PSoC 有效数据状态：蓝色慢呼吸 / 红色常亮，峰值约 10% |

基础输入和灯光使用外围引脚；保留 CH340 的 UART1 需要接 GP20/21 底部焊盘。本版未启用 GP22 实体校准按钮，使用上位机校准。

PSoC 原模块 H3：1=+5V，2=UART_TX，3=GND，4=XRES。原主板 CN9 顺序不同：1=XRES，2=GND，3=UART_RX，4=+5V。应按信号连接，不能按针号直连。

供电与布板要求：

- RP2040 GPIO 不耐 5V。PSoC 图纸显示其逻辑侧为 3.3V；实物与 CH340 电平需要测量。CH340N 由 5V 供电时，不能直接假定其 TX 为 3.3V。
- WS2812 的 5V 灯串建议加满足输入门限的电平缓冲；PWM 只能接驱动电路，不能直接带框体灯负载。
- 共享 GND。外部 5V、USB VBUS 必须规划隔离，不能把两个 USB 或外部电源直接并联；两块板的 3.3V 稳压输出也不能并联。
- 本版按官方蓝本 12MHz、2MB Flash 构建。仿制板首次需核实 Flash 容量、晶振、焊接与供电，再连接负载。

## 首次烧录与调试

1. 先只给 RP2040-Zero 接 USB，按住 BOOT 再接入（或按住 BOOT，点按 RESET），出现 `RPI-RP2` 启动盘。
2. 把 UF2 拷进启动盘。该步骤会替换 RP2040 当前程序；不会写入 PSoC。
3. 启动 Curva Studio，刷新设备，选择「管理接口」连接。Windows 通常生成三个 COM 口：游戏接口 MI_00，管理 MI_02，灯光 MI_04；COM 编号由 Windows 分配。
4. 接入已核实电平和供电的 PSoC，连接上位机并保持面板无接触，执行全局触摸校准。检查诊断有效帧增长、错误不持续增长，再调阈值。
5. 输入默认低有效。如果主键模块是高电平触发，应先核对完整 INI 中的 ActiveHigh 位掩码，应用并保存，确认所有键在松开状态。当前界面未提供逐键极性编辑。
6. 1P/2P 变更应用后需保存并手动复位；当前 USB 身份在启动时锁定，页面显示的是实际启动角色。

预留 USB 身份沿用历史 Curva 测试基准：VID AFF1，PID 52A5/52A6。这不是新申请的产品 VID/PID；正式对外发行需确认标识使用安排与游戏识别规则。

本地更新清单是完整性检查，不是数字签名。ROM 启动盘只能确认 RP2040 家族，不能证明其为哪一块 Zero。一次仅接入要升级的一块板，核对用户选择的盘。复制成功后仍需重连确认版本；当前没有固件双分区回滚。手动 BOOTSEL 烧录后需要自行核对设备版本。

## 固件行为与兼容范围

- 三组 CDC 通道分别承担历史游戏数据、自己的管理协议和灯光协议；外加 14 字节 HID 键码数组。管理监视不发送游戏心跳。
- 默认旧 PSoC `00 00 + 34×uint16_le`，可显式切换新格式 `00 + 68字节 + sum8`。不自动猜测格式。
- 旧格式没有校验和；接收错位后等待大于 100μs 的空闲间隔重同步。若实物连续发流没有足够空闲，失步恢复需要另行调整，必须抓实际波形确认。100ms 未收到有效帧即释放触摸，并在恢复后重新采集基线。
- 触摸 A/D 的动态基线、250ms 长按恢复及 B/C/E 的固定基线参考历史版本；修正非恒等映射时长按恢复索引。采样传输至少约 3.04ms/帧，不能把主循环 1ms 目标当成整机 1ms 延迟。
- HID 保留 14 项键码数组，修正历史描述符的逻辑最大值为实际键码范围 0～221；没有改成默认 6 键启动协议。
- 主键极性采用明确配置，默认低有效；没有照搬旧版上电猜测极性的方式。按键默认 2ms 去抖，灯光约 100Hz 刷新，gamma 使用平方近似；这些均需实测后确定最终手感与亮度。
- 历史 `FF 01 0A … 0A` 状态帧、`(… )` 应答和 9 字节触摸流已实现；灯光 E0/D0 转义、和校验、单灯、多灯、渐变、框体、板信息等已实现。CH340 和原生灯光 CDC 应择一用于同一游戏会话，不能假定所有游戏支持新增 CDC。
- 旧阈值/映射写入兼容命令仅改 RAM；需通过新上位机“保存到设备”持久化。旧延迟命令保留运行期读写，不参与扫描，也不持久化；INI 延迟字段仅往返保留，不转成按键去抖。旧 STM32 复位/DFU 升级命令未移植。
- 配置使用末尾两个 4KiB Flash 扇区轮换、版本号和 CRC32，写后校验；编译与 UF2 校验均保护该区。Flash 写入会暂时停中断，固件保留配置写入保护，上位机自动完成短事务并退出。断电恢复设计尚未经过实物断电测试。

## 源码与重建

`firmware/src` 为 Pico SDK C 固件；`desktop/src` 为 Electron 前后端和串口协议；`tests` 为测试；`scripts` 为构建/固件发布辅助脚本。更详细的线协议见 `docs/PROTOCOL.md`，验收见 `docs/HARDWARE_CHECKLIST.md`。

上位机开发：安装 Node.js 22.12 以上，在 `desktop` 目录运行：

```powershell
npm ci --include=dev
node node_modules/electron/install.js
npm start
npm test
npm run package
```

Electron 45 使用单独的二进制安装命令；应用只加载本地页面，关闭页面 Node 权限、开启上下文隔离与沙箱，阻止远程导航。

固件：准备 Pico SDK 2.2.0（初始化 `lib/tinyusb` 子模块）、Arm GCC、CMake、Ninja、对应 SDK 的 pioasm 与 picotool。脚本从项目根目录运行：

```powershell
./scripts/build-firmware.ps1 -SdkPath C:/dev/pico-sdk -GccPath C:/dev/arm-gcc/bin -CMake C:/dev/cmake/bin/cmake.exe -Ninja C:/dev/ninja/ninja.exe -PioasmDir C:/dev/pioasm -PicotoolDir C:/dev/picotool
```

本次实际使用 SDK 2.2.0、xPack GCC 15.2.1、CMake 4.4.4、Ninja 1.13.2、官方 pioasm 2.2.0/picotool 2.2.0-a4。构建工具仅存放在任务 `work` 目录，没有全局安装 SDK。

本版验证记录见 `docs/UI_DESIGN_ALPHA10.md`。软件测试不能替代 PSoC 时序、电平、灯光负载、游戏识别、掉电、长时延迟等实测。
