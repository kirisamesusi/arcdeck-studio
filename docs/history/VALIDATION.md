# 0.1.0-alpha.1 验证记录

日期：2026-10-26；Windows x64。没有连接 RP2040 或 PSoC 实物，本记录只覆盖软件、编译产物和模拟通信。

| 检查 | 结果 | 实际覆盖 |
|---|---|---|
| Pico SDK 固件 Release 构建 | 通过 | Waveshare RP2040-Zero、Arm Cortex-M0+，项目源码启用 Wall/Wextra/Werror，生成 ELF/BIN/UF2 |
| C 原生核心测试 | 通过 | CRC16/32 标准向量、配置合法性与拒绝后不变、管理帧与超时、旧/新 PSoC 格式、错误锁定与空闲恢复、零值样本、触摸超时释放、长按映射索引 |
| C / JavaScript 线格式对照 | 通过 | 从实际编译的 C 核心输出默认配置与带 CRC 的管理帧，与上位机编码逐字节一致，上位机能够解码 |
| ELF 中 USB 描述符检查 | 通过 | 从已编译 ELF 符号提取描述符，7 个接口、3 CDC + HID、端点无冲突、14×8bit 键码数组、logical maximum 221 |
| Node.js 测试 | 9/9 通过 | 分片/粘包/噪声/坏 CRC、过期半帧、严格配置校验、模拟器维护及读回保存、UF2 目标/地址/校验和拦截、实际 UF2 与清单、34 分区完整性与编号方向 |
| 打包 Windows EXE 冒烟测试 | 通过 | 模拟连接、渲染进程无 Node 权限、34 个分区路径与实时数字、点选 E3、维护、应用/读回、保存、重复映射拒绝、灯光指令、波形暂停、四页切换、断开后清空高亮与实时数字 |
| 界面截图检查 | 已检查 | 新版游戏分区图、配置、波形、更新页面；演示画面，非硬件实测 |

界面已按用户提供的游戏布局修正：A/D 外圈交错，B 内圈，E 方形/菱形，C1 右/C2 左；数字显示映射后逻辑通道的实时增量。路径为重新绘制的 SVG，未使用圆点代替分区。

Windows 屏幕截图接口曾返回 UnknownVizError；截图测试现使用 Electron 离屏渲染模式，实际运行仍为普通可见窗口。打包程序的自动检查通过离屏模式完成；不把这一点当作实机显示驱动兼容性已验证。

模拟器和固件共享相同协议规格，但模拟器不是 RP2040 仿真器；它不能验证 GPIO、UART 时序、DMA、Flash 掉电或 USB 实际枚举。拓扑测试验证几何与逻辑编号，没有证明 PSoC 接线已经按游戏分区排列。

复现 C 核心与跨语言检查（在项目根目录，先建立临时 build 目录；示例用 Zig 的 Windows C 编译器）：

```powershell
zig cc -std=c11 -Wall -Wextra -Werror -I firmware/src firmware/src/core.c tests/core_test.c -o build/core-test.exe
./build/core-test.exe
node tests/cross_wire.cjs ./build/core-test.exe
node --test tests/*.test.cjs
python tests/usb_layout_test.py firmware/build/curva_rp2040.elf
```

工具版本：Pico SDK 2.2.0、xPack Arm GCC 15.2.1-1.1、CMake 4.4.4、Ninja 1.13.2、Zig 0.15.2、Electron 45.0.0、serialport 13.0.0。依赖精确版本和完整性值见 desktop/package-lock.json。

硬件、游戏和烧录实测全部待做，详见 HARDWARE_CHECKLIST.md。在线更新、自动校准向导、旧 INI 导入没有作为已完成功能验收。
