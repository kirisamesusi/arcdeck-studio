# 第三方组件与行为参考

本项目新增源码使用 MIT 许可。第三方依赖保留各自许可：

- Raspberry Pi Pico SDK 2.2.0，commit a1438dff1d38bd9c65dbd693f0e5db4b9ae91779：BSD-3-Clause 及组件目录内的许可证。
- TinyUSB，SDK 子模块 commit 86ad6e56c1700e85f1c5678607a762cfe3aa2f47：MIT。
- Electron、Node.js、Chromium 及其第三方组件：见 Windows 包内 LICENSE 与 LICENSES.chromium.html。
- serialport 13.0.0 与其传递依赖：MIT 等，见包内模块许可证与 package-lock.json。
- Fredoka、ZCOOL KuaiLe、Noto Sans SC、DM Mono：SIL Open Font License 1.1，来自 [Google Fonts 字体源仓库](https://github.com/google/fonts)。本地完整 WOFF2 转换未删减字形；许可证位于 Windows 包的 `licenses/fonts/`，字体使用原名称。
- 编译工具 xPack GNU Arm Embedded GCC 15.2.1-1.1、CMake、Ninja、picotool、pioasm 不随 Windows 应用捆绑；各自遵循上游许可。

Curva 历史行为参考 QHPaeek/Mai_stm32 的 7a5c4478004a1cc6293ead5dddf0d8ceece68825，包含触摸帧、按键码、游戏数据帧及灯光命令；本项目重新实现平台适配与协议处理，没有将 STM32 HAL/FreeRTOS 工程整体搬入。

Universals Hub 仅用于本机静态界面与功能研究。产品内没有打包其提取的 JavaScript、CSS、图标、可执行文件、更新地址或私有服务代码。

alpha.4 的触摸行为和 IO 报告另参考 G431 v1.6.1 镜像（SHA-256 `9c28528829ed528a70a25920bbb824a72238f8c77193546102df20113b29d734`）及用户提供的 Affine IO v1.2.0-rc.2 DLL（SHA-256 `9e15acc11c3e8865d48d0eeebe2efecd88ea7f5b2c97f3bf05c5676b231bb60a`），以独立 C 模块实现并保存算法参考回放。第三方二进制及提取的作者源码没有嵌入本项目程序、源码发布包或 UF2。

公开参考：
- https://github.com/raspberrypi/pico-sdk/tree/2.2.0
- https://github.com/hathach/tinyusb
- https://github.com/QHPaeek/Mai_stm32
- https://www.waveshare.com/wiki/RP2040-Zero
- https://www.electronjs.org/docs/latest/tutorial/security
