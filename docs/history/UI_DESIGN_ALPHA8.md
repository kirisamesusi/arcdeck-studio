# Curva Studio 0.1.0-alpha.8

连接栏正式移入顶部导航同一排：品牌和高级诊断位于上排，页面标签在下排左侧、连接栏在右侧。横屏、目标竖屏与 1050px 桌面保持同排；极窄窗口分行保留可读性。顶部高度由实际尺寸更新，触摸圆仍按显示器参考贴底居中。

## 一键适配舞萌 COM 口

连接真实设备，在“设置 → 一键适配舞萌 COM 口”点击“应用适配”。按 Windows 提示允许管理员权限，等待结果，之后建议手动重启电脑再开游戏。

| 设备已应用的角色 | 触摸 / 游戏接口 | 灯光接口 | 管理接口 |
|---|---|---|---|
| 1P | COM3 | COM21 | COM30 以上空闲编号 |
| 2P | COM4 | COM22 | COM30 以上空闲编号 |

现有管理口已经在 COM30 以上且没有重复时保留。管理口落在任意一个游戏保留编号上，也会迁移到高位。其他设备占用本次角色的目标编号时，移至未被设备、活动驱动和 Windows 编号记录占用的高位；包括未连接设备的残留记录。另一角色的游戏编号保持不变。自己的三个端口在 Windows 中增加角色与用途名称。

读取的是设备已应用的角色，不能使用下拉框里尚未应用的值。若设备参数角色和本次启动的 USB 角色不一致，需要先保存参数并复位，再执行适配。此功能不刷写固件，不保存或修改 MCU 参数。

## 操作边界与恢复

- 通过完整 USB 父实例、固件序列号、VID/PID 和 MI_00/02/04 确认同一块板的三个接口，不按 COM 排序猜测。
- 同时检查所有已安装设备的 PortName、活动 COM 名称与系统编号记录。无法识别归属的活动驱动占号时停止，不强占。
- 应用前检测游戏会话，主动关闭上位机自己的管理句柄，再由管理员助手探测受影响端口是否可独占访问。若其他程序正在使用端口则停止，需关闭相关程序后重试。
- 提权后重新核对完整清单与请求 SHA-256，状态变化则拒绝过期方案。管理员助手自行重建约束方案，不接受任意设备改号命令。
- 修改前写入原始编号、原显示名、编号占用状态与迁移方案。记录位于软件用户数据目录的 `com-port-backups/job-*/`，包含 `request.json`、`backup.json` 和 `result.json`。
- 暂停受影响的已连接接口，调整编号和名称、同步 Windows 编号数据库，核对后恢复接口。未连接或原本禁用的设备不会被自动启用。失败时尝试恢复原编号、名称与本次涉及的占用位；不会用整份旧数据库覆盖其他设备的新记录。
- 完成后尝试自动重连管理口，并核对序列号与启动角色。驱动恢复需要重启或自动重连未完成时，界面保留提示；不会自动重启电脑。任务进行中暂缓关闭窗口，避免中断结果接收。
- 不保证未知驱动都能即时改号。管理员授权、设备停用、驱动重启或回滚失败均明确显示，不把部分成功当成“全部改好”。

## 实现与验证

Windows x64 助手源码位于 `desktop/native/`，使用 .NET Framework 编译器构建，随应用放在 `resources/CurvaComHelper.exe`。普通应用进程保持普通权限，仅本次改号请求由 Windows UAC 提权。

31 项 Node 测试覆盖原有协议/参数与新增改号流程。原生助手另有纯内存测试，覆盖 1P/2P、在线/离线冲突、保留编号避让、交换、残留占用、重复应用、占用拒绝、请求过期，以及部分写入/停用/编号申请失败后的恢复。自动窗口检查覆盖新设置卡、结果与重启提示、禁止自动检查改系统端口、四页横竖屏与窄桌面同排，以及原有触摸、INI 与按键操作。

开发期间仅对本机执行只读清单与方案生成。读到现有 COM3、COM21 的未连接设备占用，并生成向 COM38、COM39 迁移的方案；当前板计划触摸 COM37 → COM3、灯光 COM36 → COM21、管理 COM35 保留。本机未执行 UAC 改号、未停用设备。真实管理员改号与重启后的游戏识别仍需实机验证。固件保持 0.1.0-alpha.1。

Windows 接口依据：

- [SetupDiOpenDevRegKey](https://learn.microsoft.com/en-us/windows/win32/api/setupapi/nf-setupapi-setupdiopendevregkey)
- [设备状态变更](https://learn.microsoft.com/en-us/windows-hardware/drivers/install/dif-propertychange)
- [ComDBClaimPort](https://learn.microsoft.com/en-us/windows/win32/api/msports/nf-msports-comdbclaimport)
- [ComDBReleasePort](https://learn.microsoft.com/en-us/windows/win32/api/msports/nf-msports-comdbreleaseport)
- [ComDBResizeDatabase](https://learn.microsoft.com/en-us/windows/win32/api/msports/nf-msports-comdbresizedatabase)
