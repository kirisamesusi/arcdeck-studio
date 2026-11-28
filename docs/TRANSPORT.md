# ArcDeck Studio 前端 Transport 协议（M2B 冻结）

`desktop/src/renderer.js` 只通过 `ArcDeckTransport.create()`（`desktop/src/transport.js`）与宿主对话，不直接调用 Win32 / Electron / WebView2 API（交接规范 §6.5）。

## 1. 适配器选择顺序

| 顺序 | 适配器 | 条件 | 用途 |
|---|---|---|---|
| 1 | 强制 | `?transport=mock\|webview2\|electron\|<已注册名>` | 开发与审查 |
| 2 | `webview2` | 存在 `window.chrome.webview` | 正式桌面版（`ArcDeckStudio.exe`） |
| 3 | `electron` | 存在 `window.arcdeckHost`（`preload.cjs`） | alpha.12 兼容宿主 |
| 4 | 已注册适配器 | `ArcDeckTransport.register(name, {detect, create})` 且 `detect()` 为真 | 预留：WebSerial + WebHID 网页调参版 |
| 5 | `unavailable` | 以上都没有 | 只读默认值，界面照常渲染 |

`mock` 适配器加载 `mock-host.js`（仅开发，**不进入发布包**）：
`index.html?transport=mock&backend=curva|prime-combo|prime-keys-only|prime-touch-only&scenario=dual-1p|bad-md5`。

## 2. WebView2 信封（`PostWebMessageAsJson` / `chrome.webview.postMessage`）

```text
前端 → 宿主  {"v":1,"t":"req","id":<正整数>,"op":"<操作名>","args":[...]}
宿主 → 前端  {"v":1,"t":"res","id":<同一 id>,"ok":true,"result":<任意 JSON>}
             {"v":1,"t":"res","id":<同一 id>,"ok":false,"error":{"message":"中文原因","code":"可选"}}
宿主推送     {"v":1,"t":"evt","op":"<事件名>","data":<任意 JSON>}
```

- `v` 不为 1 的消息一律忽略；未知 `op` 必须回 `ok:false`。
- 超时：普通操作 30 s；需要用户操作或长时间设备工作的操作（见 `LONG_OPS`）15 min。
- 宿主对每个请求只回一次；`error.message` 直接显示给用户，必须是可读中文。

## 3. 操作（`OPS`）

参数一律按 `args` 数组顺序传递。

### 3.1 通用与 RP2040（与 alpha.12 Electron 通道同名同参）

| op | args | result |
|---|---|---|
| `hello` | `[{v:1, client:"arcdeck-studio"}]` | `{v:1, host, capabilities:{desktop:true, prime:true, roleRestart:true, rolePreflight:true, bootselVerify:true}}` |
| `inventory` | `[]` | `{boards:[Board], primes:[Prime], unavailable?:bool}` |
| `ports` | `[]` | 兼容保留 |
| `connect` | `[path]`（Board.path 或 Prime.path） | `ConnectionState`（同时推送 `connection` 事件） |
| `disconnect` | `[]` | `true` |
| `action` | `[name, arg?]`：`read` `apply` `save` `calibrate` `psoc-link-read` `psoc-link-apply` `lighting-read` `lighting-apply` `maintenance` `lights` `bootsel` `restart` | 设备读回 |
| `bind-board` | `[boardPath, "auto"\|"psoc"\|primeLocation]` | `bool`（写 `%LOCALAPPDATA%\ArcDeck\p1.ini/p2.ini`） |
| `migrate-binding` | `[{serial, from, to, check?}]` | `bool`：双 1P 向导改角色后把 `p<from>.ini` 迁到 `p<to>.ini`；目标角色已绑定其他手台时报错。`check:true`（`rolePreflight`）为写入角色**之前**的预检，不改任何文件：该板仍在 `from`、`to` 没有其他在线手台、`p<to>.ini` 未绑定其他手台或触摸板、两个角色都不在游戏中，通过时返回 `{ok:true, migrate}`，否则报错 |
| `export-config` | `[payload, metadata, format]` | `bool` |
| `import-config` | `[base\|null]` | `{config?, prime?, metadata?, format, note}` 或 `null`（取消） |
| `export-csv` | `[rows]` | `bool` |
| `choose-firmware` | `[]` | `{name, version, sha256, bytes, blocks, target, targetKind, targetKindName, capFlags}` 或 `null` |
| `enter-boot` / `install-firmware` | `[]` | 见 §5 |
| `load-preferences` / `save-preferences` | `[]` / `[prefs]` | prefs |
| `toggle-maximize` | `[]` | `bool` |
| `com-capabilities` / `com-current` / `com-preview` / `com-apply` | 保留原通道，单独连接 PRIME Touch 时 `com-preview` 接收 `[1\|2]` | 端口助手 `ArcDeckPortHelper.exe`。Curva 适配触摸、灯光和管理串口。Prime 合一按 Keys 的当前角色适配 PRIME 触摸串口，独立触摸板按预览所选角色适配。 |

`ConnectionState`：

```json
{
  "connected": true,
  "backend": "curva | prime-combo | prime-keys-only | prime-touch-only",
  "path": "COM35 | PRIME:<id>",
  "info":   { "product": "...", "serial": "...", "version": "...", "bootRole": 1, "psocLink": 0, "hwRole": "prime-keys", "touchSupported": 0 },
  "config": { "...": "RP2040 配置（无 RP2040 时为 null）" },
  "prime":  { "connected": true, "fw": "4.28", "port": "COM9", "location": "..." }
}
```

`backend` 由宿主按 §6.4 免绑规则直接给出；前端 `capabilities.js` 也能从 `info`（`hwRole` / `touchSupported` / `product`）推断，用于 Electron 兼容宿主。

`Board`：`{role, serial, declaresPrime, path, location, hub, hid, live, pinned, selected, primePort, pairNeeded, primeLocation, backend:"psoc"|"prime", label, offline?}`。
`Prime`：`{port, location, hub, path?}`；`path` 存在表示可不经 Prime Keys 单独连接（`prime-touch-only`）。

双 1P 向导先用最新 `inventory` 与 `migrate-binding {check:true}` 预检（目标角色已被其他在线手台占用或已绑定其他手台时直接拒绝，**不写设备**），再保存目标板的新角色并调用 `action("restart")`。宿主发送管理协议 v1 的命令 `17`，前端等待同一序列号以 PID `0x52A6` 重新枚举后迁移绑定。

无 Hub 散件配对（§6.4 场景 4）：前端依次 `connect(Prime.path)` 每块 PRIME 触摸板并开启 `prime-stream`，用户“摸一下”时 `prime-levels.active` 出现触发的那块即为目标，随后预选为 `bind-board` 的触摸来源；按键板仍用“拍键识别”。打不开的候选（已拔出或被游戏占用）会被跳过并提示，其余候选继续探测。识别结果按 Prime Keys 序列号分别记录：切换到另一块 Prime Keys 时不会沿用上一块的触摸来源。

### 3.2 PRIME Touch（宿主与 `ArcDeckDiscover --prime-bridge` 共用原生 64B HID 实现）

| op | args | result / 说明 |
|---|---|---|
| `prime-read` | `[]` | `{fw:"4.28", thresholds[34], gates[34], gains[34], dirty}`（`0x21` + `0x41/0x49/0x4A`） |
| `prime-zone-apply` | `[{zones:[{index, threshold?, gate?, gain?}], save:bool}]` | 写后读回，同 `prime-read`。`threshold` → `0x43`；`gate`+`gain` 必须成对 → `0x48`；`save:true` 末尾 `0x44` |
| `prime-save` | `[]` | `0x44`（5 s 超时） |
| `prime-reload` | `[]` | `0x45` 后读回 |
| `prime-stream` | `[bool]` | `0x46 [1\|0]`；开启后推送 `prime-levels` |
| `prime-raw` | `[]` | `{raw[34], t}`（`0x47`，ZoneOptimiser 采样用，期间前端已关闭 `0x46` 流） |
| `prime-advanced-read` | `[]` | `{fw, reportRateHz, filterShift, adaptive, agc, recipe, baseline:{enabled,step}, baseTune:{idleDiv,touchDiv,quietPct}, accLut:[[lo,hi]×34], aDelay:[8 × (0..1000\|null)], zoneFilter[34]}` |
| `prime-advanced-apply` | `[{key, value}]`，key ∈ `reportRateHz filterShift adaptive agc recipe baseline baseTune accLut aDelay zoneFilter` | 写后读回，同 `prime-advanced-read` |
| `prime-manifest-fetch` | `[]` | 官方 HTTPS 端点 `prime-firmware-manifest.json`（≤ 4 s 超时）；失败直接报错，前端回退内置白名单 |
| `prime-firmware-choose` | `[]` | `{token, name, size, md5, sha256}`；宿主读入内存并计算哈希，`token` 指向这份内存 |
| `prime-firmware-flash` | `[{token, size, md5, sha256}]` | `{started:true}`；进度经 `prime-flash-progress` 推送 |

- `aDelay`：`0x5B` 回包 16 或 17 字节都接受，未完整覆盖的项为 `null`（界面显示“未知”）；写入时 `null` 项不写，其余逐项 `0x5A` 写后读回。
- 版本门槛：`gate` 上限 `fw >= 4.22` 为 60，否则 32；`zoneFilter` 需 `4.20+`；`accLut` 需 `4.28+`。宿主必须同样拒绝越界值。
- 互斥（§5.4）：前端只在概览/参数页、窗口可见、60 s 内有操作、无游戏会话（RP2040 快照 `game`）且未在优化/烧录时请求 `prime-stream:true`；宿主检测到 `arcdeck_io.dll` 游戏会话时也必须自行关闭 `0x46` 流。

## 4. 事件（`EVENTS`）

| 事件 | data |
|---|---|
| `connection` | `ConnectionState` 或 `{connected:false}` |
| `snapshot` | RP2040 管理快照（`buttons`, `raw`, `baseline`, `active`, `frames`, `errors`, `overflow`, `age`, `game`, `dirty`, `psocOnline` …） |
| `prime-levels` | `{levels[34], active[34]}`（`0xC1` 流，宿主可降采样至 ≥ 25 Hz） |
| `prime-flash-progress` | `{stage:"isp"\|"erase"\|"write"\|"verify"\|"reboot"\|"done"\|"error", percent, message?}` |
| `fault` `update-result` `window-state` `com-status` `lighting-status` | 同 alpha.12 |

## 5. 固件门禁（宿主与前端双重执行）

- **RP2040 UF2**：宿主用 `uf2.cjs` 同等逻辑解析 UF2 块内嵌 `ARCDECKFWv1\0` Meta（恰好 1 个、CRC32 正确）；已连接设备时 `target_kind` 必须等于 `capabilities.js` 的 `UF2_KIND[backend]`（Curva = 1，Prime Keys = 2）。不一致直接拒绝，不提供强制覆盖。前端再次比对并禁用写入步骤。
- **BOOTSEL 写盘（`install-firmware`，`bootselVerify`）**：标准 RP2040 ROM `RPI-RP2` 启动盘只提供 `INFO_UF2.TXT` 与 `INDEX.HTM`（不提供 `CURRENT.UF2`）。宿主先校验 `INFO_UF2.TXT` 与 USB 位置，再结合 Studio 本次进入 BOOTSEL 时记录的板卡型号/位置与（若存在时读取的）`CURRENT.UF2` 内嵌 `ArcDeckFwMeta` 做防跨刷门禁：任何一项与所选 UF2 不一致直接拒绝、**不写盘**；冷启动进入 BOOTSEL（未记录型号且无 `CURRENT.UF2`）或空白板/第三方固件时强制弹窗由用户确认实际硬件型号；若 `CURRENT.UF2` 存在但读取失败、短读或格式异常一律拒绝；最终确认后写盘前再次复核启动盘未更换。兼容（Electron）宿主经 `uf2.cjs installToBootsel()` 执行同一门禁；宿主未声明 `bootselVerify` 时前端禁用写盘按钮。
- **PRIME .bin**：前端 `prime-model.js verifyFirmware()` 以大小 + MD5 + SHA-256 三者同时匹配（在线清单或内置白名单）为准；宿主在 `prime-firmware-flash` 时必须对 `token` 指向的同一份内存重新计算并比对，再检查 BL `reply[2] == 0x77`，否则不得发送 `0x8A` 擦除。
