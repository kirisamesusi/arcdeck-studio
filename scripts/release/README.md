# ArcDeck Studio（Windows x64 绿色版）

解压即用，无需安装 Node.js 或 Chromium。界面由系统自带的 **Microsoft Edge WebView2 Runtime** 渲染。

## 运行

1. 双击 `ArcDeckStudio.exe`。
2. 如果提示“运行 ArcDeck Studio 需要系统组件 Microsoft Edge WebView2 Runtime”，说明这台电脑（常见于精简版 Win10 / LTSC / 断网机台）没有装 WebView2：
   - **前往微软官网下载安装**：打开微软官方引导页 <https://go.microsoft.com/fwlink/p/?LinkId=2124703>（在线引导包约 1.7 MB）；
   - **我已安装，重新检测**：装好后点这里，不用重开程序；
   - **退出**。
   断网机台可以在另一台电脑下载微软官方的 WebView2 离线安装包后拷贝过去安装。
3. 在顶部选择设备并连接。

## 目录内容

| 文件 | 作用 |
|---|---|
| `ArcDeckStudio.exe` + `WebView2Loader.dll` | 轻量原生窗口与 WebView2 加载器 |
| `app/` | 界面（HTML / CSS / JS）与字体；ZCOOL KuaiLe、Fredoka、DM Mono 为原文件 |
| `arcdeck_io.dll` | 游戏 IO（`mai2_io_*`，API 0x0102） |
| `ArcDeckDiscover.exe` | 设备发现、USB Hub 拓扑与 PRIME HID 桥接 |
| `ArcDeckPortHelper.exe` | COM 口改号助手（需要管理员授权时才会弹出 UAC） |
| `firmware/` | RP2040 固件：`arcdeck-curva-zero-v1-*.uf2`（Curva 主控，target_kind 1）与 `arcdeck-prime-keys-v1-*.uf2`（Prime Zero Keys，target_kind 2），`firmware-manifest.json` 为 SHA-256 登记 |
| `release-manifest.json` | 本目录全部文件的大小与 SHA-256 |
| `licenses/`、`LICENSE.txt`、`THIRD_PARTY.md` | 许可证 |

## 按硬件自动显示的功能

连接后 Studio 按识别到的硬件只显示对应的设置：

- **Curva 控制器**（RP2040 + PSoC）：灵敏度 1～999、34 路物理通道映射、全局触摸校准、PSoC 接收速率与数据格式、INI / JSON 配置。
- **Prime 合一**（PRIME Touch + Prime Keys）：概览页 −5～+5 难易档位、一键自动优化（8 秒静置测噪 + 逐区按压整定）、34 区阈值 / 死区 / 增益；设置页“PRIME 高级调参与维护”需二次确认展开（ACC LUT、A 区延迟、报点率、滤波、BaseTune、AGC、PRIME 固件更新）。
- **仅 Prime Keys**：14 键测试、按键 / 去抖 / 1P·2P 与灯光。
- **仅 PRIME Touch**：触摸参数与 PRIME 固件更新；按键与灯光需连接配套的 Keys 主控。

## 固件更新的安全规则

- **RP2040 UF2**：固件内嵌自识别信息，Curva 主控只接受 target_kind 1，Prime Keys 只接受 target_kind 2；旧版或第三方 UF2 一律拒绝，不提供强制写入。
- **PRIME 触摸固件（.bin）**：写入前计算 MD5 与 SHA-256，必须与官方白名单完全一致，否则提示“固件 MD5 校验未通过，为防止变砖已禁止写入”。

## 两台手台

- 两台新板出厂都是 1P。检测到两台同为 1P（或同为 2P）时，顶部会出现提示横幅：点“一键切换 2P 向导”，拍一下要改的那台手台的按键，确认后自动写入并保存，重新枚举为 2P。
- 没有内置 Hub 的 DIY 散件插在同一个外置 Hub 上时，Studio 无法凭位置区分，会提示按“PRIME 散件绑定引导”把每台 Keys 与它的 PRIME 触摸板绑定一次（写入 `%LOCALAPPDATA%\ArcDeck\p1.ini` / `p2.ini`）。
