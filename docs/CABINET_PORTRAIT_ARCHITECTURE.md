# ArcDeck Studio 竖屏机台全屏模式架构与维护指南

> **文档地位**：本文档记录 ArcDeck Studio **43 寸 9:16 竖屏机台全屏模式（Cabinet Shell）** 的完整重构架构、物理 CAD 安全区、状态机、双宿主实现与高频踩坑红线。  
> **使用原则**：后续凡是给 ArcDeck Studio **新增页面、设置项、弹窗、校准工具、快捷键、打包资源或宿主 IPC**，请在改动前先阅读本文档与 [FRONTEND_DESIGN_SPEC.md](FRONTEND_DESIGN_SPEC.md)，确保横屏桌面与竖屏机台双形态同步达标、横屏零回归。

---

## 1. 物理机台 CAD 几何与视窗分区

竖屏模式针对自制舞萌密度板机台 + 43 寸竖屏（参考屏：雷鸟 6SE 43S365C，16:9 纯显示区约 `530~535 mm × 941~952 mm`）实测 CAD 开窗设计，所有逻辑坐标统一缩放到 **`1440 × 2560` CSS 逻辑像素**（1080×1920 @ 100% 缩放时 `zoom = 0.75`；125% 缩放时 `zoom = 0.6`；150% 缩放时 `zoom = 0.5`）。

| 区域 | 物理尺寸（CAD） | 竖屏纵向占比 | `1440×2560` 逻辑区 | 允许放置的内容 |
|---|---|---|---|---|
| **上屏矩形开窗** | `530 × 230 mm` | `0% ~ 24.4%` | `y: 16 ~ 601 px`（安全区高 ~585px） | 顶栏状态/窗口键、概览 34 路电平与果冻条/功能键、非概览页标题+按键条+未保存明细、顶部工具弹窗（实战体检 / 节拍器 / 零漂过程 / 一键校准过程） |
| **实心密度板横梁（绝对死区）** | 高 `184 mm` | `24.4% ~ 44.0%` | `y: 625 ~ 1126 px` | **禁止放置任何 UI、弹窗、Toast 或交互控件** |
| **下屏大圆开窗** | `Ø522 mm`（`R = 261 mm`） | `44.0% ~ 99.5%` | `y: 1135 ~ 2547 px`（圆外四角完全被挡板遮挡） | 概览页 1:1 34 区触摸圆盘；非概览页中心安全框（糖果胶囊页 / 磁贴菜单 / 确认弹窗 / 高级设置 960×960 滚动区）+ 外圈 8 键弧形提示牌 |

**机台实装微调**：首次进入竖屏机台模式会进入 `align` 校准态，允许微调圆盘缩放（`circleScale`）与纵向偏移（`circleY`），持久化到 `localStorage["arcdeck.portraitAlign.v2"]`。

---

## 2. 整体架构与文件职责

竖屏模式采用 **独立外壳（Shell）+ 极薄桥接层 + 原生节点 Portal 搬运** 架构：**未进入竖屏机台模式时零副作用、零额外遥测订阅、零横屏样式污染**。

```text
[WebView2 C++ Host / Electron Host]
  ├── io/studio_layout.hpp          (C++ 竖屏缩放/CAD几何/多屏匹配纯函数，与 display-layout.cjs 1:1)
  ├── io/studio_host.cpp            (WebView2 无边框全屏、ZoomFactor、窗口级 UI 线程 IPC)
  ├── io/studio_config.cpp          (preferences.json 互斥读写，灯光偏好与 cabinetMode 互不覆盖)
  └── desktop/src/display-layout.cjs + main.cjs + preload.cjs (Electron 兼容开发宿主)
            │
            │  Transport 事件: window-state { shell, fullScreen, portrait, cabinetEnabled, cabinet }
            │  Transport 调用: enter/exit/toggle-cabinet-mode, minimize-window, close-window
            ▼
[Frontend Bridge] desktop/src/renderer.js 尾部
  └── window.__arcdeckCabinetBridge { getSnapshot, subscribe, actions, onCabinetEnter }
            │
            ▼
[Cabinet Shell 模块（严格顺序加载，见 desktop/src/index.html）]
  1. desktop/src/cabinet-states.js  (28 个状态的唯一真源：按键映射、长按时长、页面分组)
  2. desktop/src/cabinet-input.js   (纯输入状态机：8 键短按/连发/长按/组合键、10s 粘滞检测、条件门、磁贴触摸投票)
  3. desktop/src/cabinet-views.js   (DOM 构建、Portal 搬运/还原、糖果胶囊页、SVG 弧形键、未保存明细)
  4. desktop/src/cabinet-shell.js   (总控调度：桥接订阅、原生弹窗接管、鼠标长按驱动、键盘吞噬)
  5. desktop/src/cabinet.css        (全部选择器强制以 html[data-shell="cabinet"] 开头，双主题)
```

### 2.1 宿主端与打包清单
- **WebView2 正式客户端**：由 `io/build.ps1` 编译 `ArcDeckStudio.exe`，由 [scripts/package-release.mjs](../scripts/package-release.mjs) 组装到 `release/ArcDeckStudio-win64/`（体积门禁 `< 15 MB`）。
- **静态资源白名单**：新增任何前端 `.js` / `.css` 文件时，必须**同时**加入：
  1. [desktop/src/index.html](../desktop/src/index.html)
  2. [scripts/package-release.mjs](../scripts/package-release.mjs) 的 `FRONTEND` 数组（同时会自动纳入 `NotoSansSC.woff2` 字形子集化）

---

## 3. 交互与状态机规范

### 3.1 页面结构（主菜单 6 宫格）
1. **设备概览 (`overview`)**：上屏实时 34 路紧凑电平条 + 6 功能键状态 + 全局灵敏度果冻条；下圆 1:1 34 区触摸盘（常规测试时隐藏外圈文字，防挤压错位）。
2. **校准体验 (`calibration`)**：4 宫格入口 —— `实战体检`、`延迟与节拍`、`一键校准`、`零漂复位`。
3. **基础设置 (`settings`)**：2 个分组 —— `舞萌 COM 口`（适配前弹 UAC 提示，确认方案弹窗支持 4/5 键）、`灯光`（8 色糖果色板 + 精调色板 + 亮度 + 连接检测 + 不休眠/待机灯效/休眠超时严格互斥）。
4. **读卡器 (`reader`)**：2 个分组 —— `刷卡检测`（上移并完整保留原版 `#reader-stage` 卡片动画与最近刷卡记录）、`模式与灯光`（工作模式 + 读卡器灯光全糖果胶囊行，零裁切）。
5. **固件与更新 (`update`)**：2 个分组 —— `固件更新`（默认仅展示在线自动更新，**仅在线降级/失败时显示本地 UF2 刷写**）、`上位机更新`（内嵌版本/更新日志/检查更新/长按安装 4 行，不弹独立模态窗）。
6. **高级设置 (`advanced`)**：进入前二次确认提示需键鼠；进入后在下圆 960×960 滚动区挂载原横屏 `#page-config` 与 `#page-advanced`（PRIME 端附带全屏测试入口）；**长按 5 键 2.5s 退出**。

### 3.2 全局 8 键语义（与舞萌机台习惯对齐）
- `1` / `8`：下一页 / 上一页（概览态组合长按 `1+8` 进入主菜单）
- `2` / `7`：右选 / 增加 / 减少（概览态组合长按 `2+7` 唤起全局灵敏度果冻条）
- `3` / `6`：下一项 / 上一项（概览单区微调态切下一区/上一区；`dirty-confirm` 中 `3` 为长按不保存继续）
- `4`：确认 / 进入 / **高危动作长按 2.5s 确认**（写 Flash、开始校准、刷写固件、确认 COM 改号、保存并继续）
- `5`：返回 / 取消（高级设置态长按 `5` 键 2.5s 退出；概览态组合长按 `4+5` 退出全屏）

### 3.3 手感分层（统一时序，严禁随意改秒数）
| 类别 | 触发方式 | 进度条反馈 | 典型场景 |
|---|---|---|---|
| **硬件测试态隐式长按** | `0~1.5s` 静默 → `1.5s` 出提示条 → `3.0s` 触发 | 防止正常拍打误触 | 概览长按某区进入单区微调、`1+8` 进菜单、`2+7` 调全局、`4+5` 退全屏、实战体检完成/重置 |
| **高危写入 / 丢弃 / 校准 / 退出高级** | 按下立即出进度条 → **`2.5s`** 触发 | 防误写 Flash / 防误丢修改 | 保存到设备、长按不保存继续 (`3`)、开始零漂/一键校准、COM 方案确认、固件/上位机更新、退出高级设置 |
| **普通导航与确认** | 实体键短按即响应 | 立即切焦点/进子页 | 菜单/列表移动、调值、进入子页、普通取消 |

### 3.4 触摸与安全保护机制
- **大磁贴触摸选择（仅 `menu` 与 `calibration` 开启）**：手指拍下后采集 `30 ms` 稳定触发区集合，按严格多数投票命中磁贴；**第一拍选中，再拍同一已选磁贴进入**（`prime-keys-only` 无触摸时自动关闭并显示 `▶ 已选 · 4 进入`）。自动剔除故障区、禁用区、粘滞区。
- **单区常亮 10s 粘滞提醒 (`sticky-alert`)**：概览态某分区持续触发 ≥10s 弹出提示，支持一键跳转零漂复位或暂不处理。
- **零漂 / 一键校准撤手条件门 (`*-wait`)**：点击确认后先检测全盘 + 全键空载，确认手完全离开机台后再正式采样（异常卡住时可按 `4` 强制按漂移继续，或按 `5` 取消）。
- **前台门禁与按键吞噬**：窗口失焦立即取消一切进行中的长按/连发，重新聚焦后各键独立释放再武装；非高级设置且非文本输入时，`cabinet-input.js` 拦截手台已映射的 HID 键盘事件，避免中文输入法误弹候选框。

---

## 4. 开发与修改红线（踩坑备忘）

> 以下是重构与实机验收过程中真实踩过的坑，新增或修改功能时**必须逐条核对**：

1. **CSS 作用域红线**：`desktop/src/cabinet.css` 中**每一条规则**都必须以 `html[data-shell="cabinet"]` 开头（`tests/cabinet-shell.test.cjs` 有自动化门禁校验）。同时必须覆盖亮色与暗色（`html[data-theme="dark"]`）双主题，遵循 Candy Pop 粗描边 + 无模糊硬阴影，**禁止 `backdrop-filter`**，所有 `font` / `font-family` 规则必须保留 `"Noto Sans SC", "Microsoft YaHei", sans-serif` 回退（`tests/capabilities.test.cjs` 门禁）。
2. **CSP 红线**：`index.html` 实行严格 `style-src 'self'`。**禁止**在 JS 中写 `el.style.cssText = ...` 或 `el.setAttribute("style", ...)`；动态进度、几何位置一律通过 `el.style.setProperty("--var", value)` 传 CSS 变量。
3. **弹窗绝对禁止在机台模式下直接调用 `dialog.showModal()`**：
   - **原因**：浏览器 modal top-layer 会让圆盘外圈的 `.cab-arc-key`（特别是 `④ 长按确认` 和 `⑤ 取消`）彻底变成 `inert`，鼠标点击完全无响应。
   - **正确做法**：所有机台可触发的 `<dialog>` 必须通过 `renderer.js` 的 **`showCabinetDialog(dialog)`**（或顶屏专用 `showToolDialog(dialog)`）打开：机台模式下自动调用 `dialog.show()`，横屏模式保持 `dialog.showModal()`。底层的 `.cab-circle-content` 由 CSS `body:has(dialog[open]:not([data-cab-slot="top"]))` 自动隐藏，无需 modal 遮罩。
4. **原生节点 Portal 搬运必须 100% 归位**：
   - `cabinet-views.js` 通过 `portal.mount()` 把横屏 DOM（如 `#reader-stage`、`#prime-preset-bar`、`.touch-stage`、`#prime-fullscreen-test`）临时搬入机台槽位；退出机台模式或切页时必须 `portal.restore()`，并通过 E2E 断言退出后所有原生节点回到原父容器。
   - 顶屏弹窗（`TOP_DIALOGS`：`field-check-dialog`、`latency-meter`、`curva-zero-drift-dialog`、`prime-optimiser`）在 `createCabinetDOM` 初始化时统一挂上 `data-cab-slot="top"`，销毁时移除。
5. **未保存设置提示必须展示具体修改项**：
   - 上屏 `.cab-dirty-list` 数据来自 `renderer.js` 中 `M.unsavedItems(unsaved)` 展平后的 `dirtyDetails`（如 `灯光亮度：50% → 25%`、`空闲灯效：休眠 → 单色`、`分区灵敏度：A1 122 → 130`）。
   - 前端限制最多展示 **6 条胶囊 + `+N 项` 折叠标签**，防止修改项过多撑破上屏 `601px` 下边界侵入横梁死区。
   - 任何高危丢弃操作（如 `dirty.discard`）都必须走 `2.5s` 长按保护，且鼠标短点不能绕过。
6. **本地 UF2 刷写默认隐藏**：
   - 固件更新页 `update.chooseLocal` 行的显隐必须严格跟随 `$("fw-local-section").hidden`（由 `M.updateChannelState` 统一决策：仅离线、所有源失败、60s 超时降级或宿主不支持在线更新时显示）。
7. **行光标必须绑定稳定 `data-cab-row` ID**：
   - 胶囊列表行必须声明唯一 `data-cab-row`（如 `light.brightness`、`delay.save`），不要靠数组下标在异步刷新/互斥灰显时维持焦点，防止光标错位误触相邻保存键。
8. **SVG 弧形键焦点与包围盒**：
   - `.cab-arc-key` 内嵌的进度条 `<svg>` 必须紧贴该弧形键自身的局部包围盒（不可设为整圆 `height="1420"`），并关闭 `:focus` / `:focus-visible` 默认矩形 `outline`，避免鼠标点击时画出贯穿屏幕的黄色大矩形框。
9. **WebView2 与 Electron 双宿主一致性**：
   - 修改窗口几何、缩放系数、多屏匹配或 `window-state` 字段时，必须**同步更新** `io/studio_layout.hpp` + `io/studio_host.cpp` 与 `desktop/src/display-layout.cjs` + `desktop/src/main.cjs`。
   - `preferences.json` 的读写在 WebView2 端走 `io/studio_config.cpp` 互斥合并，确保保存灯光设置不会抹掉 `cabinetMode`，切换全屏也不会抹掉灯光设置。
   - WebView2 进程当前保持 DPI-unaware（与横屏基线一致），`GetMonitorInfoW` 与 `GetClientRect` 均使用 96-DPI 虚拟坐标，计算 `dpi_scale` 只用 `GetDpiForWindow(hwnd)`，**严禁混用物理 `GetDpiForMonitor`**。
   - `close-window` 在 WebView2 端同时兼容 **0 参数**（机台顶栏 `×` 在走完 `dirty-confirm` 后直接关闭）与 **1 参数 `requestId`**（原生 `WM_CLOSE` / `Alt+F4` 关闭拦截握手）。

---

## 5. 新增功能快速接入指南（Playbook）

### 场景 A：在现有页（基础设置 / 读卡器 / 延迟 / 更新）新增一个设置项
1. **横屏先行**：先按 `docs/FRONTEND_DESIGN_SPEC.md` 完成横屏控件、状态逻辑、`M.unsavedItems()` 差异文案与能力矩阵 `data-cap`。
2. **桥接透出**：在 `renderer.js` 的 `window.__arcdeckCabinetBridge` 中补齐 `getSnapshot()` 对应字段和 `actions` 操作方法（不要在 `cabinet-*.js` 里直接操作底层串口或私有状态）。
3. **机台胶囊行**：在 `cabinet-views.js` 对应页面用 `pillRow("page.featureId", 标题, 副标题, 控件)` 添加行，确保：
   - 左右调值支持 `2/7` 键（在 `cabinet-shell.js` 的 `adjustControl` 注册）；
   - 涉及写入 Flash 或高危操作的按钮必须带 `{ "data-key": 4 }` 并加入 `cabinet-shell.js` 的 `holdRows`（`2.5s` 长按保护）；
   - 如存在互斥关系，在 `pillSyncs` 中用 `setMuted(row, disabled)` 实时同步。
4. **高度自检**：确认单页总高度不超出下圆安全框（底部不裁切、不需要滚动即可看到保存行）。

### 场景 B：新增一个弹窗或校准工具
1. **决定摆放位置**：
   - 需要同时看下圆 34 区实时触摸或需要玩家拍打屏幕 → 放**上屏**（加入 `cabinet-views.js` 的 `TOP_DIALOGS` 数组，打开时调用 `showToolDialog(dialog)`）。
   - 普通二次确认或参数选择 → 放**下圆中心**（打开时调用 `showCabinetDialog(dialog)`，**切勿直接 `showModal()`**）。
2. **注册按键视图**：在 `cabinet-states.js` 定义对应状态及 `4/5` 键绑定，在 `cabinet-shell.js` 的 `dialogViews` 或 `syncNative()` 中接管。

### 场景 C：新增一个前端文件
1. 加入 `desktop/src/index.html`；
2. 加入 `scripts/package-release.mjs` 的 `FRONTEND` 白名单；
3. 如涉及新的测试或门禁，在 `tests/cabinet-shell.test.cjs` 补充断言。

---

## 6. 必跑验证与打包门禁

每次修改机台竖屏相关代码后，按顺序执行以下校验，全部为 `0` 方可提交：

```powershell
# 1. C++ 原生核心 + 宿主编译与自测（改过 io/ 时必跑）
powershell -NoProfile -ExecutionPolicy Bypass -File io\build.ps1

# 2. 前端与机台全量单元测试（含 CSS 作用域、CSP、打包白名单、状态机、触摸投票）
cd desktop; npm test; cd ..

# 3. 组装完整 WebView2 便携客户端（自动子集化字体 + 15 MB 门禁 + 固件校验）
node scripts/package-release.mjs

# 4. 真实 WebView2 客户端冒烟 + 产物一致性核验
.\release\ArcDeckStudio-win64\ArcDeckStudio.exe --smoke-test
node scripts/package-release.mjs --verify
```
