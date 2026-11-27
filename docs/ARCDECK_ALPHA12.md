# ArcDeck Studio / ArcDeck IO 开发预览

Windows x64 · Studio `0.1.0-alpha.12` · ArcDeck IO `0x0102`。此版本为开发验证产物，未签名、未在实际游戏安装中部署、未刷板。原厂 PRIME 配置、固件和原有部署均不修改。

## 使用路径

1. 解压完整 Windows 便携包，启动 `ArcDeckStudio.exe`。发现会自动刷新；不需要 Node.js。只有在读取或设置 RP2040 参数时才点击“连接”，不需要连接 Studio 才能玩游戏。
2. **Curva Zero**：旧 RP2040 默认继续从 PSoC 取触摸。对于每个玩家角色，只有一块有效候选时自动选择；多个候选可在“设置 → ArcDeck IO 游戏绑定”固定 RP2040 序列号。游戏需要提供 FFCA HID 接口的 RP2040 固件（基线 `0.1.0-alpha.4` 已提供）；没有此接口的旧板仍可用 Studio 管理，但不能通过本 DLL 游戏。
3. **Prime Zero**：有 Prime 身份的主控会自动显示型号；未绑定时只提供 RP2040 按键与灯光。初次用，请关闭游戏和 PRIME 控制中心，断开 Studio 管理连接，在设备菜单选择对应 RP2040，再在“设置 → ArcDeck IO 游戏绑定”选择实体上同一套装的 PRIME，核对玩家角色和 USB 位置后保存。旧身份的 RP2040 也可在此手动绑定；仅发现 PRIME、同根控制器或同一个通用 Hub 都不会把 Curva 默默改成 Prime。该批次没有经过实机确认的内置 Hub 签名，因此不把“同一 Hub”当作可信自动初配证据。
4. 绑定保存至 `%LOCALAPPDATA%\ArcDeck\p1.ini` 或 `p2.ini`，按 RP2040 USB 序列号和 PRIME 物理 USB 位置匹配，不按 COM 号匹配。下次开游戏自动读取，ArcDeck Studio 可以关闭。PRIME 没有 USB 序列号；换到不同的 USB 位置须重新确认，同一物理口换了另一块同型号 PRIME 则无法仅靠软件区分。
5. 先确认**独立测试副本**的加载器支持 `0x0102`；若它使用 Segatools 风格的配置，在该副本的单个 `[mai2io]` 入口把 `path` 指向 `arcdeck_io.dll`，不要再叠一个触摸 DLL，也不要改 `[aimeio]` 或原版部署。此 DLL 只提供 mai2io，不替代读卡或其他游戏 IO。变更绑定后需重启游戏进程。

## 连接及安全边界

- Studio 普通扫描仅枚举 Windows 设备、读取 RP2040 的可读 USB/HID 描述及游戏进程发布的状态；不打开 PRIME CDC、不启动 PRIME HID 诊断、不发送设备命令。关闭游戏时，“已枚举”不等于触摸在线。Curva PSoC 状态基于有效帧和帧年龄，不把 `psocLink` 能力标记当在线。
- 游戏进程独占绑定的 PRIME CDC，串口设为 9600、8N1，仅在建立链路时发送 `{STAT}`；不发送 `{RSET}` 或任何参数写入，也没有可供安全退出的 mai2io 关闭回调，进程退出由 Windows 关闭句柄。PRIME 控制中心的 HID 实时诊断会与 CDC 报告互斥，游戏测试时保持关闭。
- PRIME 使用九字节帧，解包为 34 区并忽略接近标记。最后一帧满 100 ms 未更新时，向已启用的游戏触摸回调提交全释放；断开立即清状态，长时间无有效帧尝试重开原位置，不自动改用其他设备或 PSoC。RP2040 输入、灯光和心跳独立运行；Studio 的两个状态分别显示。Prime 模式不提供实时强度、原厂校准或旧版 COM 改号向导。
- 0x0102 ABI 依据本地 Affine IO `v1.2.0-rc.2` 参考二进制验证：`0x1800017C2/7CA` 写两个 16 位玩家值，`0x18000182E` 写 8 位运营按键；`0x18000B747/B777/B785` 调用 `(0/1 玩家索引, 7 字节触摸指针)`；`0x180001B00` 接收两个使能字节；`0x180001920` 使用 8 组 RGB/速度；FET / Billboard 入口接收三字节通道值。参考中的触摸灵敏度、摄像及 DC 灯光为空操作，本实现亦不借这些入口写 PRIME 或猜测外围接口。

## 构建与测试

在解压后源码根目录运行 PowerShell（已用 Node.js 24、Zig `0.15.2`、Python 3 x64 和现有 Pico SDK 验证）：

```powershell
.\io\build.ps1 -Zig zig -Output .\io\out
python .\tests\arcdeck_abi_test.py .\io\out\arcdeck_io.dll
Push-Location .\desktop
npm ci
npm test
npm run package
Pop-Location
```

软件测试：Electron 便携包自带模拟器冒烟测试、Node 回归、原固件协议/灯光回归、Windows x64 实际加载 ABI、PRIME 帧状态机和保守配对。`io/build.ps1` 同时构建 ArcDeckDiscover，只生成文件、不安装驱动。`release/firmware` 内旧 `alpha.4` UF2 仅供历史清单测试用，不是本次发布固件。重新验证 RP2040 源码时，用独立的 Pico SDK 构建目录分别设置 `-DARCDECK_PRIME_KEYS=OFF/ON`，两种构建不改 USB 接口布局；`ON` 只在管理 `info` 和 USB 产品名称中声明 Prime 身份，保留原 PSoC 代码、引脚与 Flash 布局。不要据此升级在用设备。参考 Affine DLL、PRIME BIN 和第三方控制中心不在交付中。

## 实机验收清单

- 接上 Curva 与 Prime，核对真实的 Windows USB 树、两个角色和管理端口。测一套、两套、同 Hub 多候选、换 USB 物理口和只改 COM 号。
- 在隔离的游戏副本检查 34 个物理点位、长按后释放、多点、近阈值噪声，以及两个玩家的真实回调、主键、功能键和投币沿触发。
- 分别拔插 PRIME 与 RP2040：检查 100 ms 释放、原位恢复、另一链路仍工作；实际核对 WS2812、PWM、渐变和闲置状态。
- 关闭 Studio 后继续游戏；用其他合法串口工具确认游戏期间不存在争抢。按真实系统、驱动和加载器表现记录结论。
