# ArcDeck Studio 前端设计规范 v1.0

> 适用范围：`desktop/src/{index.html, style.css, renderer.js, ui-model.js, capabilities.js, mock-host.js}`，协议与工程门禁见附录 D。
> 基线版本：`0.1.0-alpha.13`（页头 `<span class="tag">ALPHA 13</span>`）。
> 地位：**本文件是后续所有前端更新的唯一准绳。** 与旧文档（`UI_DESIGN_ALPHA10.md`、各轮审计 / 圆桌记录）冲突时以本文件为准；与代码冲突时，先判断是否为已登记的技术债（附录 B），否则以本文件为准修正代码，或在同一 PR 内同步修订本文件并写明理由。
>
> 用词约定：**必须 / 禁止** = 红线，违反即打回；**应当** = 默认做法，偏离需在 PR 中说明；**可以** = 允许的变体。

---

## 0. 总则

1. **一个视觉系统，两套色板**：Candy Pop（亮色，默认）与 Cozy Candy Dark（`html[data-theme="dark"]`）。所有新组件必须同时交付两套主题样式。
2. **一套数据口径**：Curva 面向用户的灵敏度 / 阈值 / 按压读数一律 `1~999`；原始阈值和 `65535` 永不出现在 UI 上。
3. **一张能力矩阵**：按后端隔离 DOM 使用 `data-cap` + `capabilities.js`。设备能力与运行状态参与计算 token 或控件可用性。
4. **两种屏幕形态**：横屏桌面窗口 + 9:16 竖屏机台（底部物理圆盘、中段物理挡板）。任何页面改动必须在两种形态下都验收；竖屏机台全屏模式的架构、状态机、8 键规范与避坑红线以 [CABINET_PORTRAIT_ARCHITECTURE.md](CABINET_PORTRAIT_ARCHITECTURE.md) 为准。
5. **CSP 不放宽**：`index.html` 的 CSP 为 `default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; …`。禁止内联 `<script>` / `<style>`、禁止外链字体与 CDN；动态样式只能通过 `element.style.setProperty()` 写 CSS 变量或切换 class / attribute。

---

## 1. 视觉风格与双主题色板

### 1.1 风格关键词

Candy Pop：奶油底 + 糖果色块 + **深墨色粗描边 + 无模糊硬阴影**（"贴纸 / 果冻"质感）。不使用渐变模糊投影、不使用毛玻璃、不使用细灰边框。

背景：`body` 使用 `var(--bg)` 叠 24px 点阵：
```css
background: var(--bg) radial-gradient(#ebd9bc 1.4px, transparent 1.4px) 0 0 / 24px 24px;   /* 亮色，点色 = --ad-dot */
background: var(--bg) radial-gradient(#2d2645 1.4px, transparent 1.4px) 0 0 / 24px 24px;   /* 暗色 */
```

### 1.2 Candy Pop 亮色变量（`:root`）

| 变量 | 值 | 用途 |
|---|---|---|
| `--ink` | `#2b2438` | 正文、描边、硬阴影（深紫墨） |
| `--bg` | `#fff4e4` | 页面奶油底 |
| `--muted` | `#6b6280` | 次要文字、hint、caption |
| `--line` | `#eadfcc` | 虚线分隔线（`2px dashed var(--line)`） |
| `--pink` | `#ff8fb8` | 主操作色（`button.primary`）、概览页色、禁用分区"开"态 |
| `--mint` | `#7ce3c6` | 参数与映射页色、成功 / 已连接 |
| `--sky` | `#8ccbff` | 基础设置页色 |
| `--yellow` | `#ffe07a` | 固件与更新页色、`.tag` / `.pill` 默认底 |
| `--lavender` | `#c3b0ff` | 高级设置页色、选中态 tab |
| `--page-color` | 随 `body[data-page]` | 当前页主题色（见 1.4） |
| `--header-height` | `146px`（初值） | 由 renderer `ResizeObserver` 实测 `.app-header` 高度回写 |

**语义 token（新组件必须优先使用，暗色自动切换）：**

| 变量 | 亮色 | 暗色 |
|---|---|---|
| `--ad-surface` | `#fff` | `var(--dm-surface)` = `#231e33` |
| `--ad-surface-soft` | `#fffdf9` | `var(--dm-surface-2)` = `#2c2642` |
| `--ad-surface-inset` | `#f8f3ea` | `var(--dm-surface-inset)` = `#1b1729` |
| `--ad-border` | `var(--ink)` | `var(--dm-border)` = `#5a4f7c` |
| `--ad-shadow` | `var(--ink)` | `var(--dm-shadow)` = `#0c0914` |
| `--ad-on-candy` | `var(--ink)` | `var(--dm-ink-candy)` = `#231c30` |
| `--ad-tint-lavender` | `#f6f1ff` | `#28223a` |
| `--ad-tint-yellow` | `#fff6d6` | `#332c22` |
| `--ad-tint-mint` | `#ddf7ee` | `#1d3531` |
| `--ad-warn-bg` | `#ffe3ee` | `#3b1e2d` |
| `--ad-warn-border` | `#b3164d` | `#e0618d` |
| `--ad-warn-ink` | `#8f113d` | `#ffc2d7` |
| `--ad-dot` | `#ebd9bc` | `#2d2645` |
| `--ad-zone-hot` | `#ff4f93` | （沿用） |

常用固定色（仅限已有组件沿用，新代码应改用语义 token）：悬停暖黄 `#fff6d6`、主按钮悬停 `#ffa7c7`、焦点环 `#7c5cff`、复选 / 滑块强调 `#ff6fa3`、已连接绿点 `#238566`、禁用虚线 `#cfc4da`。

### 1.3 Cozy Candy Dark（`html[data-theme="dark"]`）

主题由 `<html data-theme="dark">` 切换，`localStorage["arcdeck.theme"]` 持久化（`"dark"` / `"light"`，缺省亮色）；按钮 `#theme-toggle` 同步 `aria-pressed` 与 `title` / `aria-label`（"切换暗黑模式" ↔ "切换浅色模式"）。

| 变量 | 暗色值 | 说明 |
|---|---|---|
| `color-scheme` | `dark` | |
| `--ink` | `#ece6f7` | 暗色下 `--ink` 变为**浅色文字**，不再适合作描边 / 阴影 |
| `--bg` | `#171422` | |
| `--muted` | `#b7add0` | |
| `--line` | `#3e3656` | |
| `--dm-surface` | `#231e33` | 卡片 / 面板 / 弹窗底 |
| `--dm-surface-2` | `#2c2642` | 按钮、连接面板、胶囊底 |
| `--dm-surface-inset` | `#1b1729` | 输入框、下拉框底 |
| `--dm-border` | `#5a4f7c` | 中性描边 |
| `--dm-shadow` | `#0c0914` | 硬阴影 |
| `--dm-ink-candy` | `#231c30` | 糖果色块上的深色文字 |

**暗色红线：**
- **禁止**在暗色下用 `var(--ink)` 作描边或阴影（它是浅色）。中性组件用 `--dm-border` / `--dm-shadow`；**糖果色填充块**（`.primary`、选中 nav、`.tag`、`.pill`、`.page-badge`、`aria-pressed="true"` 按钮等）描边用 `#14101f`、文字用 `var(--dm-ink-candy)`、阴影 `3px 3px 0 var(--dm-shadow)`。
- 糖果色本身（`--pink/--mint/--sky/--yellow/--lavender`）**暗色不改值**，保持鲜艳；只改其上的文字与描边。
- 中性按钮：底 `--dm-surface-2`，悬停 `#3a3256`；nav 悬停 `#312a4a`；输入禁用态底 `#181424`、边 `#3a3252`、字 `#7d7396`；placeholder `#8b80a6`。
- Toast 暗色：成功 `#1d3531 / #4ea892 / #d4f7ec`，错误 `#3b1e2d / #e0618d / #ffc2d7`。
- 新组件若只写了 `--ad-*` token，暗色通常零额外代码；若写了任何硬编码浅色（`#fff`、`#fff6d6` 等），**必须**补对应 `html[data-theme="dark"] …` 覆盖。
- 当暗色通用规则会冲掉组件的 `background` 简写（例如自绘下拉箭头），必须在暗色规则里**用完整 background 简写重写**（参照 `html[data-theme="dark"] .curva-mode-select`）。

### 1.4 页面主题色（`--page-color`）

| `body[data-page]` | `--page-color` | 导航名 |
|---|---|---|
| `overview`（默认） | `var(--pink)` | 设备概览 |
| `config` | `var(--mint)` | 参数与映射 |
| `settings` | `var(--sky)` | 基础设置 |
| `reader` | `#ffb894` | 读卡器 |
| `advanced` | `var(--lavender)` | 高级设置 |
| `update` | `var(--yellow)` | 固件与更新 |

`--page-color` 仅用于"当前页"标识（选中 nav 底色、页内 badge），禁止用于告警或状态。

### 1.5 描边、圆角、硬阴影

| 元素 | 描边 | 圆角 | 硬阴影（亮色） |
|---|---|---|---|
| 通用按钮 `button` | `2px solid var(--ink)` | `12px` | `3px 3px 0 var(--ink)` |
| 输入 / 下拉 | `2px solid var(--ink)` | `11px` | 无 |
| 卡片 `.card` | `2px solid var(--ink)` | `24px` | `5px 5px 0 var(--ink)` |
| 弹窗 `.studio-dialog` | `2px solid var(--ink)` | `24px` | `7px 7px 0 var(--ink)` |
| Toast `#toast` | `2px solid var(--ink)` | `14px` | `4px 4px 0 var(--ink)` |
| 状态子卡 `.status-card` | `2px solid var(--ink)` | `16px` | 无 |
| 胶囊 `.pill` / nav 按钮 | `2px solid` | `999px` | 选中时 `3px 3px 0` |
| 紧凑胶囊（`.zone-disable-toggle`） | `2px solid var(--ink)` | `999px` | `2px 2px 0 var(--ink)` |
| 竖屏紧凑态（选择器、backend 徽章） | 同上 | 同上 | 降为 `2px 2px 0` |

**红线：** 阴影一律 `Xpx Xpx 0 <color>`（零模糊、正偏移、右下方向）；禁止 `blur > 0` 的 box-shadow 作为组件阴影（`.preset-jelly-body` 等果冻内阴影 `inset` 为唯一例外）。

### 1.6 交互态规范（按钮为基准，其他可点击组件对齐）

| 状态 | 规范 |
|---|---|
| 默认 | 上表描边 + 阴影 |
| 悬停 `:hover:not(:disabled)` | `transform: translate(-1px, -1px)`；阴影 `+1px`（`4px 4px 0`）；底色 `#fff6d6`（主按钮 `#ffa7c7`）。过渡 `transform/box-shadow/background 0.08s` |
| 按下 `:active:not(:disabled)` | `transform: translate(2px, 2px)`；`box-shadow: none`（"按进去"） |
| 键盘焦点 `:focus-visible` | `outline: 3px solid #7c5cff; outline-offset: 2px`（胶囊用 `:focus-within`） |
| 禁用 `:disabled` | `opacity: 0.5`；`box-shadow: none`；`cursor: default`；**不得**有悬停位移 |
| 可点但不可用 `[aria-disabled="true"]` | `opacity: 0.55`；无阴影；`cursor: not-allowed`；悬停 / 按下不位移、不变色 |
| 输入 / 下拉禁用 | `border: 2px dashed #cfc4da; background: #f8f3ea`（暗色见 1.3） |
| 选中（toggle） | `aria-pressed="true"` / `aria-selected="true"` 驱动，**禁止**仅靠 class 表达选中 |
| 减少动态 | `@media (prefers-reduced-motion: reduce)` 下关闭 transition 与 hover 位移；新增动效必须补此分支 |

---

## 2. 字体与排版红线

### 2.1 字体族与用途

字体全部本地打包于 `desktop/src/fonts/`，以 `@font-face` 声明（`font-display: swap`）：

| CSS 族名（声明中必须这样写） | 文件 | 字重 | 用途 |
|---|---|---|---|
| `Fredoka` | `Fredoka.woff2` | 300–700 | 拉丁展示字：品牌 `.brand`、`h1`、`.latin` |
| `"ZCOOL KuaiLe"` | `ZCOOLKuaiLe.woff2` | 400 | 中文标题：`h2`、卡片标题（如 `.config-file-title`） |
| `"DM Mono"` | `DMMono-Regular/Medium.woff2` | 400 / 500–700 | 数字与代码：`input[type=number]`、`.tag/.pill`、`.backend-badge`、统计读数 `dd`、HEX、端口号、倒计时 |
| `"Noto Sans SC"` | `NotoSansSC.woff2` | 100–900 | 正文默认（`body`）、控件文字、胶囊开关 |

> 注意族名带空格：`"DM Mono"`、`"ZCOOL KuaiLe"`、`"Noto Sans SC"`；文件名 `DMMono` / `ZCOOLKuaiLe` / `NotoSansSC` 只出现在 `src: url()` 中。

### 2.2 字号阶梯

| 层级 | 规格 |
|---|---|
| `h1` | `600 40px/1.1 Fredoka`（竖屏概览 `20px/1.2`） |
| `h2` | `400 26px/1.2 "ZCOOL KuaiLe"`；侧栏卡 `22px`；竖屏触摸卡 `17px` |
| 品牌 | `600 20px/1.1 Fredoka` |
| 正文 | `14px/1.5 "Noto Sans SC"` |
| `p` 描述 | `13px`，`line-height: 1.8`，`color: var(--muted)` |
| `small` / `.caption` / `.hint` | `12.5px`，`line-height: 1.7`，`color: var(--muted)` |
| 胶囊 / tag | `500–700 12px/1.5 "DM Mono"`，`letter-spacing: 0.02–0.06em` |
| 统计读数 `dd` | `500 18px/1.4 "DM Mono"` |
| 竖屏最小可读 | `11.5px`（不得再小） |

### 2.3 【红线】CJK 兜底

**规则 F-1（测试强制）：** 任何 `font:` 简写或 `font-family:` 声明，只要出现 `Fredoka`、`"ZCOOL KuaiLe"` 或 `"DM Mono"`，**必须**同时包含 `"Noto Sans SC"` 和 `"Microsoft YaHei"`，并且**不得以 `monospace` 结尾**。标准尾巴：

```css
font: 500 12px/1.5 "DM Mono", "Noto Sans SC", "Microsoft YaHei", sans-serif;
font-family: Fredoka, "Noto Sans SC", "Microsoft YaHei", sans-serif;
```

`tests/capabilities.test.cjs` 的 *"style.css enforces CJK font fallback…"* 用例会剥离注释后逐块扫描，缺任何一个即失败。

**规则 F-2（本规范强制，测试暂未覆盖）：** **所有** `font:` 简写（包括只写 `"Noto Sans SC"` 的）都必须带 `"Microsoft YaHei"` 兜底，统一尾巴 `"Noto Sans SC", "Microsoft YaHei", sans-serif`。理由：`font:` 简写会重置 `font-family`，Noto 加载失败或子集缺字时，没有 YaHei 会退到系统西文无衬线，中文字形与基线跳变。现存违规见附录 B-1，触及所在规则块时必须顺手修正。

**规则 F-3：** 表单控件统一 `font: inherit; color: inherit;`（已在全局 `button, input, select` 设定）。禁止在控件上单独写不带兜底的 `font-family`。

**规则 F-4：** 禁止引入新的字体族或外链字体；确需新字体，必须本地打包、加 `@font-face`、同步扩展 F-1 的测试正则。

### 2.4 排版细则

- 中文与数字混排的读数（如"本区未触发 · 共 1 区"）**禁止折行**：`white-space: nowrap; word-break: keep-all`。
- 截断一律 `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`；flex/grid 子项忘写 `min-width: 0` 视为缺陷。
- 文案中的范围用全角波浪号：`1～999`、`-5～+5`（提示 / toast）；控件旁短标注可以用 `1–999`。
- 中点分隔统一 `·`（U+00B7），两侧各一个半角空格。

---

## 3. 组件规范

### 3.1 卡片 `.card`

```css
.card { border: 2px solid var(--ink); border-radius: 24px; background: #fff;
        box-shadow: 5px 5px 0 var(--ink); padding: 28px; min-width: 0; }
```
- 断点：`max-width: 1150px` 时 `padding: 22px`；侧栏卡 `.device-state-card / .function-card` 为 `22px`（1150 以下 `18px`，竖屏概览 `8px 12px` + 圆角 `18px`）。
- 标题行 `.card-heading`：`display:flex; justify-content: space-between; flex-wrap: wrap; gap: 16px; margin-bottom: 24px`。
- 暗色：底 `--dm-surface`、边 `--dm-border`、阴影 `5px 5px 0 var(--dm-shadow)`。
- 卡内分区用 `2px dashed var(--line)` 顶部虚线 + `padding-top: 12–16px`，**禁止**卡中套卡的二次硬阴影。
- 「配置文件」卡 `.config-file-card` **永远展开**：禁止 `<details>` / `<summary>` / `.config-file-toggle`；`#import-config`、`#config-format`、`#export-config` 必须在卡内（测试强制）。

### 3.2 按钮

| 类型 | 选择器 | 规格 |
|---|---|---|
| 普通 | `button` | `min-height: 40px; padding: 7px 16px; border-radius: 12px; font-weight: 700; white-space: nowrap`，白底 |
| 主操作 | `button.primary` | `background: var(--pink)`，悬停 `#ffa7c7`。**每个操作区最多 1 个** |
| 文字按钮 | `.text-button` | 无边框无阴影，`13px`，`color: var(--muted)`，悬停变 `--ink`，不位移 |
| 图标按钮 | `.icon-button` | `width: 40px; padding: 0`；必须有 `title` + `aria-label` |
| 分段 / 效果选择 | `.effect-tabs button[aria-pressed]` | 选中底 `var(--lavender)` |
| 导航 | `nav button` | 胶囊 `999px`、透明边；`.selected` → `--page-color` 底 + 墨边 + `3px` 阴影 + `aria-current="page"` |

- 弹窗操作区 `.dialog-actions`：右对齐，`gap: 14px`，顺序「取消 → 主操作」，主操作在最右。
- 危险操作（写 Flash、刷固件、改 COM 号）必须二次确认（`<dialog>` 或 `window.confirm`），并在文案中写明后果与"取消不会更改…"。

### 3.3 胶囊 / 标签（pill / tag）

- `.tag`、`.pill`、`.device-tag`：`2px solid var(--ink)`，底 `var(--yellow)`，字体 `"DM Mono"` 兜底链（F-1）。`.tag` 圆角 `8px`；`.pill` 圆角 `999px`、`padding: 3px 12px`、`font-weight: 700`。
- `.backend-badge`（`#backend-badge`）：显示 `Caps.LABELS[backend]`；暗色按 `body[data-backend]` 着色：`curva` → `--sky`，`prime-combo` → `linear-gradient(90deg, var(--mint), var(--lavender))`，`prime-keys-only` / `prime-touch-only` → `--lavender`，未连接 → `--dm-surface-2`。
- 版本标签固定为 `<span class="tag">ALPHA 13</span>`（测试强制精确匹配；升版本时同步改测试）。

### 3.4 下拉框（select）

- **红线 S-1：所有下拉箭头一律朝下 `▼`**。禁止朝右 `›`、朝上或双向箭头；展开 / 收起状态也不旋转箭头。
- 两种合规实现：
  1. **`.select-shell` 包裹**：`select { appearance: none; min-height: 44px; padding: 8px 38px 8px 14px; }`，`::after` 为 `8×8` 的右 + 下 `2px` 边旋转 `45deg`（朝下的 V），`right: 16px; top: 15px; pointer-events: none`；禁用时 `opacity: 0.4`；暗色改 `border-*-color: var(--ink)`。
  2. **紧凑胶囊下拉**（参照 `.curva-mode-select`）：`appearance: none; border-radius: 999px; padding: 0 24px 0 9px; height: 26px`（竖屏 `23px`），箭头为
     `conic-gradient(from -45deg at 50% 100%, var(--ink) 25%, transparent 0) right 8px center / 8px 4px no-repeat`（底边在上、尖朝下的实心楔形）。暗色必须以完整 `background` 简写重写（见 1.3）。
- 原生 `select`（未 `appearance: none`）可以保留系统箭头（系统箭头本身朝下）。
- **红线 S-2：** 表格 / 网格单元内的下拉必须可收缩：`.zone-cell > select { min-width: 0; }`（测试强制）。
- 选项按能力过滤时，在 `<option>` 上直接写 `data-cap`（参照 `#config-format`：curva → `ini / legacy-ini / json`；prime-combo / prime-touch-only → `prime-json`；prime-keys-only → `keys-json`）。

### 3.5 复选 / 开关胶囊（`.zone-disable-toggle`）

结构（`<label>` 包裹，复选框在前、文字在后）：
```html
<label id="stats-disable-field" class="zone-disable-toggle" data-cap="touch-curva"
  ><input id="stats-disable" type="checkbox" class="zone-disable-check" disabled
  /><span>禁用该分区</span></label>
<small id="stats-disable-hint" class="zone-disable-hint" data-cap="touch-curva" role="note"></small>
```

| 状态 class（由 `syncZoneDisableSwitch` 维护） | 样式 |
|---|---|
| 默认 | `inline-flex; min-height: 30px; padding: 3px 12px 3px 8px; border-radius: 999px; 白底; 2px 2px 0 阴影; 700 12.5px/1.2 "Noto Sans SC", "Microsoft YaHei"` |
| 悬停 `:hover:not(.is-disabled)` | 底 `--ad-tint-lavender`，`translate(-1px,-1px)`，阴影 `3px 3px 0` |
| `:focus-within` | `outline: 3px solid #7c5cff` |
| `.is-on`（分区已禁用） | 底 `var(--pink)`，字 `--ad-on-candy`；悬停 `#ffa6c6` |
| `.is-disabled`（控件不可用） | `opacity: 0.55`，无阴影，`cursor: not-allowed` |
| `.is-locked`（旧固件 + ITO 稳星） | 虚线边 + 底 `--ad-tint-yellow`；`title` = 锁定原因 |
| `.is-compact`（配置表 / TEST） | `min-height: 26px; padding: 2px 9px 2px 6px; 12px`，复选框 `14×14` |

- 复选框本体：`16×16`（紧凑 `14×14`），`accent-color: #ff6fa3`。
- 提示 `.zone-disable-hint`：`500 11.5px/1.35`，`:empty` 时 `display: none`。
- **红线 T-1（防失焦）：** 概览的开关作用于"当前点选的分区"，而点选状态由圆盘内联编辑器的焦点维持；按下开关**不得**移动焦点。任何同类"作用于当前选中项"的开关必须通过 `keepFocusOnZoneToggle(label)` 绑定：
  - `label` 上 `mousedown` → `preventDefault()`（阻止焦点转移）；
  - `label` 上 `click`：若目标不是 `input`，`preventDefault()` 后在未禁用时调用 `input.click()`（触发 `change` 而不移焦）。
- 点选空白处（不匹配 `SELECTION_KEEP` 选择器）或无弹窗时按 `Enter` / `Escape` 清除已选的禁用分区；新增可交互元素若需保留选中，必须加入 `SELECTION_KEEP`。
- `aria-label` 随选中变化："禁用 <分区名>" / "禁用该分区（请先点选分区）"。

### 3.6 折叠区（details / summary）

- `summary`：`cursor: pointer; font-weight: 700; font-size: 14px`；`details[open] > summary { margin-bottom: 16px; }`；焦点环同按钮。
- 只用于**次要 / 精细**内容（如颜色弹窗的「RGB 精细调整」`.color-details`）。**禁止**把主流程控件、能力矩阵中的必见控件（如配置文件导入导出）放进折叠区。
- 竖屏概览的分区诊断**默认单行内联展示**，不使用折叠。
- 若自绘折叠指示箭头，同样遵守 S-1 的"朝下"语义：收起 `▼` 不旋转，禁止 `›`。

### 3.7 弹窗 / 模态框

- 统一使用原生 `<dialog class="studio-dialog …">`：`width: min(660px, calc(100vw - 48px)); max-height: calc(100dvh - 64px); overflow: auto; border-radius: 24px; padding: 28px; box-shadow: 7px 7px 0 var(--ink)`；`::backdrop { background: #2b243866; }`。必须有 `aria-labelledby` 指向标题。
- 浮动面板（非模态，如 `#layout-align-panel`）用 `role="dialog"` + `aria-labelledby`，触发按钮维护 `aria-controls` / `aria-expanded`，关闭时把焦点还给触发按钮。
- **红线 D-1（不遮挡圆盘）：**
  - **横屏**：与圆盘并行使用的工具弹窗（校准 / 优化器 `.optimiser-dialog`）必须贴右上：`margin: 18px 24px auto auto; width: min(460px, 40vw, calc(320px + max(0px, (100vw - 1344px) / 2)))`，背景遮罩只能淡化（`rgba(43,36,56,0.12)`）。
  - **竖屏**：所有在概览 / 全屏 TEST 中打开的弹窗必须限定在圆盘上方的可视带内：
    - 通用工具：`margin: var(--portrait-tools-top) auto auto; max-height: var(--portrait-tools-height)`；
    - 校准类（`.optimiser-dialog`、`#curva-zero-drift-dialog`）：`--calibration-top: clamp(12px, calc(var(--portrait-top-offset, 0px) + 12px), max(12px, calc(var(--portrait-visible-h, 44dvh) - 96px)))`，`max-height: calc(var(--portrait-visible-h, 44dvh) - var(--calibration-top) - 12px)`，`width: min(94vw, 680px)`，`overflow-y: auto`，`::backdrop { background: transparent; }`（用户需要看到并按压圆盘）。
  - 新增弹窗若可能在概览 / TEST 打开，必须按上述两类之一处理；禁止居中全屏遮罩盖住圆盘。
- 点遮罩关闭：仅当 `pointerdown` 与 `click` **都**落在对话框矩形之外才关闭（参照 `isColorPickerBackdrop`），防止从内部拖出误关。
- 进行中的采样（如零漂 `data-phase="sampling"`、优化器 `applying`）必须拦截 `cancel` 事件。

### 3.8 颜色选择器（`#color-picker`）

- 触发器 `.color-trigger`（`min-width: 176px`）内含色块 `#light-swatch`（`52×26`、`border-radius: 7px`）与 HEX 文本（`"DM Mono"` 兜底链）。
- 弹窗 `.color-dialog`：`width: min(460px, calc(100vw - 48px))`；色板 `.color-plane` 高 `190px`、`2px` 墨边 + `3px` 硬阴影、`touch-action: none`；色相条 `#color-hue`（0–360，step 0.1）；预设网格 `.color-presets`（4 列，按钮高 `34px`，选中 `aria-pressed="true"` + `outline: 3px solid #7c5cff`）；`<details class="color-details">` 内 RGB 微调；HEX 输入 `#color-hex`（`maxlength="7"`）；错误 `#color-error`（`role="status"`，空时隐藏）。
- **红线 C-1（预览与应用分离）：**
  - 点击预设、拖动色板 / 色相、改 RGB / HEX **只调用 `setPickerColor()`**：更新高亮、光标、`#color-preview`、HEX；**不得写设备、不得改偏好、不得改触发器色块**。
  - 只有点击 `#color-confirm`「使用颜色」（或 HEX 框内 Enter）才调用 `usePickerColor()` 应用并关闭。
  - `#color-cancel`「取消」、`Esc`、点遮罩 → 关闭且**不应用**。
- 读卡器页的颜色选择复用同一弹窗与同一规则。

### 3.9 Toast 与状态提示

- 唯一 Toast 节点：`<div id="toast" role="status" popover="manual" hidden>`，通过 `toast(message, error = false)` 调用；**禁止**新建第二套提示浮层。
- 样式：`position: fixed; inset: auto auto 24px 50%; transform: translateX(-50%); max-width: min(760px, 80vw); border-radius: 14px; padding: 12px 20px; 13px`；成功底 `#ddf7ee`，错误 `.error` 底 `#ffe3ee`；`z-index: 50`。
- 每次 `toast()` 先 `hidePopover()` 再 `showPopover()`，重新提到 Top Layer，保证盖过随后打开的 `<dialog>`；5000 ms 自动隐藏。
- 竖屏：`inset: var(--portrait-tools-top) 12px auto auto; max-height: var(--portrait-tools-height); overflow: auto; transform: none`（右上角，不压圆盘）。
- 文案：成功用陈述句并写结果（"已修改 3 个分区；保存到设备后断电保留。"）；错误写原因 + 下一步（"请输入 1～999 的整数"）。禁止只写"失败"。
- 页内持续状态用 `.hint` / `#config-status` / `#prime-preset-status` 等文本节点，不用 Toast 刷屏。
- 连接状态 `#connection`：胶囊 `min-height: 36px`，前置 `10px` 圆点；未连接 `#efeaf6` + 空心灰点；`.connected` → `#ddf7ee` + 实心 `#238566`。

---

## 4. 横屏与 9:16 竖屏机台布局规范

### 4.1 横屏（桌面窗口）

- `body { min-width: 1000px; }`（`max-width: 1000px` 或竖屏下解除）。
- 页头 `.app-header`：`position: sticky; top: 0; z-index: 30`，两行网格——第 1 行品牌 + `.header-actions`，第 2 行 `nav` + `.connection-panel`；`padding: 14px 48px`（≤1150px `14px 24px`）。≤900px 时 nav 换行、连接面板独占第 3 行。
- 内容区 `.content`：`max-width: 1344px; padding: 24px 48px 20px; gap: 24px`；`min-height: calc(100dvh - var(--header-height) - 1px)`。
- 概览 `.overview-layout`：`grid-template-columns: minmax(0, 1fr) 320px; gap: 28px`（≤1150px 右栏 `290px`）。
- 页宽上限：`#page-settings { max-width: 960px }`，`#page-advanced { max-width: 1080px }`。

### 4.2 竖屏几何模型（`@media (orientation: portrait)`）

机台为 9:16 竖屏：**底部是物理触摸圆盘**，**中段有一条物理挡板**遮住屏幕，页头与信息框必须落在挡板之上的可视带内。

**输入变量（写在 `<html>` 上）：**

| 变量 | 来源 | 默认 | 含义 |
|---|---|---|---|
| `--cabinet-diameter` | 宿主 `window-state.cabinet.diameter`（px） | 未设置 → `min(100vw, 56.25dvh)` | 物理圆盘直径 |
| `--cabinet-x` | 宿主 `cabinet.x` | `50%` | 圆心横坐标 |
| `--cabinet-bottom` | 宿主 `cabinet.bottom` | `0px` | 圆盘距屏幕底 |
| `--portrait-top-offset` | 位置微调 | `0px` | + 下移上方信息框 |
| `--portrait-top-max-h` | 位置微调 | `100dvh`（"不限"） | 从屏幕最顶端量起的可视区上限（= 挡板上沿） |
| `--portrait-circle-offset-y` | 位置微调 | `0px` | + 下移触摸圆 |
| `--portrait-circle-scale` | 位置微调 | `1` | 圆缩放倍数 |
| `--header-height` | `ResizeObserver` 实测 | `146px` | 页头实际高度 |

**派生变量（只读，禁止在别处重新赋值）：**
```css
--portrait-circle-size:   calc(var(--cabinet-diameter, min(100vw, 56.25dvh)) * var(--portrait-circle-scale));
--portrait-circle-bottom: calc(var(--cabinet-bottom, 0px) - var(--portrait-circle-offset-y));
--portrait-visible-h:     min(var(--portrait-top-max-h),
                              calc(100dvh - var(--portrait-circle-size) - var(--portrait-circle-bottom)));
--portrait-tools-top:     clamp(6px, calc(var(--portrait-top-offset) + 6px), calc(100dvh - 166px));
--portrait-tools-height:  max(160px, calc(var(--portrait-visible-h) - var(--portrait-tools-top) - 6px));
```
9:16 屏上 `56.25dvh = 100vw`，即默认圆盘为**底部锚定的 `100vw × 100vw` 正方形**。

### 4.3 圆盘锚定（红线 L-1）

```css
body[data-page="overview"] .touch-stage {          /* TEST 中为 .pt-stage，规则相同 */
  position: fixed; left: var(--cabinet-x, 50%); bottom: var(--portrait-circle-bottom);
  transform: translateX(-50%); width: var(--portrait-circle-size); aspect-ratio: 1;
  z-index: 0; pointer-events: none;
}
#topology { position: absolute; left: -6.25%; top: -6.25%; width: 112.5%; pointer-events: auto; }
.touch-outer-ring { display: none; }  .touch-backdrop { r: 400px; }
```
- 900 单位 viewBox 内感应圆为 800 单位，故 SVG 放大到 `112.5%`、偏移 `-6.25%`，让**感应圆本身**（而非留白）对齐物理圆盘。概览与全屏 TEST **必须使用同一几何**。
- **禁止**用 `transform` 位移内容区来避让（会破坏 fixed 圆盘的视口锚定），只能用 `top` / `height`。
- 圆盘之上的所有卡片 `position: relative; z-index: 2`；圆盘层 `z-index: 0`。

### 4.4 挡板避让（红线 L-2）

- 概览（非 `prime-keys-only`）：`body { overflow: hidden; height: 100dvh; }`——**整页禁止滚动**，空闲时不得出现滚动条。
- 上方信息框 = 页头与挡板之间的全部内容：
  ```css
  .content {
    --portrait-content-height: max(0px, calc(var(--portrait-visible-h) - var(--header-height) - var(--portrait-top-offset)));
    position: relative; top: var(--portrait-top-offset); height: var(--portrait-content-height);
    min-height: 0; overflow-y: auto; padding: min(6px, …/2) 14px min(8px, …/2); gap: 6px;
  }
  ```
- 任何竖屏浮层（Toast、`.pt-panel`、`#layout-align-panel`、校准弹窗）的 `top` 必须 ≥ `--portrait-tools-top`，`max-height` 必须 ≤ `--portrait-tools-height` 或由 `--portrait-visible-h` 推导，**不得**伸入挡板或圆盘区域。
- `prime-keys-only`（无触摸）不锁滚动、不绘圆盘。

### 4.5 位置微调与持久化

- 入口：页头 `#layout-align-btn`（全屏 TEST 中为 `#prime-test-align-btn`），打开 `#layout-align-panel`。
- 控件与范围（`input[type=range]`）：

| id | 变量 | min / max / step / 默认 | 显示 |
|---|---|---|---|
| `align-top-offset` | `--portrait-top-offset` | -200 / 200 / 1 / 0 | `N px` |
| `align-top-max-h` | `--portrait-top-max-h` | 240 / 2000 / 4 / 2000 | 取最大值时写 `100dvh` 并显示"不限" |
| `align-circle-offset` | `--portrait-circle-offset-y` | -200 / 200 / 1 / 0 | `N px` |
| `align-circle-scale` | `--portrait-circle-scale` | 80 / 110 / 0.5 / 100 | `N%`，写入 `N/100` |

- 拖动即生效（`input` 事件 → `updatePortraitAlign()` → `document.documentElement.style.setProperty`），并写入 `localStorage["arcdeck.portraitAlign.v1"]`（JSON：`{ id: number }`）。「恢复默认」`#layout-align-reset` 恢复 `defaultValue` 并 `removeItem`。
- **红线 L-3：** 新增微调项必须：加入 `portraitAlignVars` 映射；数值非法时回退 `defaultValue`；键名结构变化时 bump 为 `.v2`，不得复用旧键写不兼容数据。微调值是**按机台**的本地设置，禁止写入设备或导出配置。

### 4.6 竖屏单行状态条（红线 L-4：防截断、防折行）

- 页标识：竖屏概览隐藏 `#page-title`；`.page-heading { flex-wrap: nowrap }`；`.page-identity` 单行 `white-space: nowrap`，依次为 `h1`（`20px`，`flex: none`）→ `#device-detail`（`flex: 0 1 auto`）→ `·` → `#deck-status`（`flex: 1 1 0; min-width: 9ch`），后两者 `12px` + 省略号。`≤420px` 宽时改两列网格、`h1` 独占一行、去掉 `·`。
- Curva 模式下拉与 backend 徽章在竖屏统一 `height: 23px`、阴影 `2px 2px 0`、`11.5px`，并 `align-self: center` 对齐标题中线。
- 分区诊断卡 `.touch-stats` 单行：「caption · Raw · Baseline · 触发 · 开关」。
  - **触发读数（`#stats-trigger`，如"本区未触发 · 共 1 区"）与 Shaped Level 永不收缩、永不折行、永不省略**：其容器 `flex: none; overflow: visible`，`#stats-trigger { overflow: visible; text-overflow: clip; }`。
  - Raw / Baseline 先让出宽度：`min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`。
  - 开关为紧凑胶囊（`min-height: 24px; padding: 1px 9px 1px 6px; 700 11.5px/1.2`，复选框 `14×14`）保持自身宽度。
  - 锁定提示 `.zone-disable-hint` 出现时独占下一行（`flex: 1 0 100%`，右对齐）。
- 触摸卡说明文字最多 2 行（`-webkit-line-clamp: 2`，`11.5px`）。
- 新增任何竖屏单行元素，必须在最窄 9:16 目标分辨率下验证"最长中文读数 + 最长设备名"不折行、不把关键读数挤成省略号。

---

## 5. 交互与数据口径红线

### 5.1 Curva 全站 `1~999` 换算刻度（红线 N-1）

- 换算（`ui-model.js`，`SCALE = 16384`，`STEPS = 999`）：
  - 显示 ← 原始：`thresholdDisplay(raw) = raw === 65535 ? 0 : min(998, floor(raw × 999 / 16384)) + 1`
  - 原始 ← 显示：`thresholdRaw(d)`，`d ∈ [1, 999]` 整数，`d === 1 → 16`，否则 `ceil((d − 1) × 16384 / 999)`；越界抛「灵敏度应为 1～999 的整数」。
  - 实时按压量：`curvaDeltaDisplay(d)`，同一刻度（≤0 → 0）。
  - 释放线：`curvaThresholdView(raw)` → `"<display> · 释放 <release>"`，release 为 `13/20 T` 换算后的值。
- **必须：** Curva 的所有灵敏度输入框 `min="1" max="999"`；所有显示、提示、校准 / 优化报告、TEST 读数、CSV 之外的导出摘要都只说 `1~999`。
- **禁止：** 在 UI 任何地方出现原始阈值、原始按压 delta、`65535`、`65534`、`16384`；禁止"原始值"切换开关。
- 例外（仅此两处）：概览分区诊断卡的 `Raw` / `Baseline`（传感器计数，诊断用途，`data-cap="touch-curva"`），以及高级页 Curva 专属的波形 / CSV 导出。二者不得标注为"灵敏度 / 阈值"，也不得出现在可编辑字段旁。
- PRIME 使用自身 `0~255` 刻度（`strength-*` 的 `max` 随能力切换 `255 / 999`），两套刻度**不得**出现在同一视图。
- 全局灵敏度糖果条：`-5～+5` 档，Curva 每档 `CURVA_PRESET_STEP = 10`（显示值 `base − level × 10`，夹在 `1~999`），默认基准 `CURVA_DEFAULT_DISPLAY_THRESHOLD = 122`；两端标签固定 `<span class="preset-end">低</span>` / `<span class="preset-end">高</span>`（测试强制）。状态文案："全局灵敏度当前：标准档 / +N / -N / 自定义 / —"。

### 5.2 独立「禁用该分区」开关（红线 N-2）

- 语义：禁用 = 向设备写原始阈值 `65535`（`CURVA_ZONE_DISABLED_RAW`）；UI 只显示「已禁用」与开关 `.is-on`，**永不显示 65535**。
- 出现位置：概览诊断卡 `#stats-disable`、参数表每行 `#disable-<i>`（`.is-compact`）、全屏 TEST `#curva-test-disable`。三处共用 `syncZoneDisableSwitch()`、`setCurvaZoneDisabled()`。
- 可用条件：分区索引有效（0～33）、已连接 Curva、`config` 与 `draft` 就绪、非 busy、**不在游戏中**（`last.game`）。仅当 `curvaItoStatus.mode === 2` 且 `connection.capabilities.curvaZoneDisable === false` 时锁定新增禁用（`.is-locked`）；已禁用的分区满足上述可用条件即可恢复。能力缺省与回读规则见附录 D。
- **基准与恢复规则：**
  1. 每台设备一份显示基准 `localStorage["arcdeck.curvaBase.<serial>"]`（34 个 `1~999` 整数；旧数据中的 `0` 视为默认 122）。
  2. 恢复分区写入 `curvaZoneToggleRaw(base, i, false, 当前档位)` = 该区基准按**当前全局档位**平移后的值，使糖果条高亮保持不变、不掉成"自定义"。
  3. **禁用期间调整全局灵敏度：** 预设对禁用分区保持 `65535`（`curvaPresetThresholds` 对基准 0 的区输出 65535），基准不变；恢复时按新档位同步，即"禁用期间调全局灵敏度，恢复后与其他分区同步"。
  4. **手改单区：** 任一启用分区的灵敏度被手动修改（概览内联、参数表、TEST），`rebaseCurvaAfterEdit()` 把当前所有启用分区的值写成新的 **0 档基准**，糖果条回到 0；禁用分区保留其原非零基准。启用 / 禁用切换本身**不算**手改（`curvaSensitivityEdited` 忽略）。
  5. 校准后只修补被测且启用的分区（`curvaPatchBase`），禁用 / 失败分区保留旧基准，保证"取消禁用"总能恢复真实灵敏度。
- 批量写入（"应用到所选 / 应用到全部"）**跳过**禁用分区（`curvaBatchThresholdTargets`），只能用开关恢复。
- 健康检查 / 告警对 `65535` 分区不报警。
- 概览上的开关带 Flash 保存语义；若有其他未保存 RAM 修改，先 `confirm` 询问是否一并保存（取消则仅写 RAM）。

### 5.3 顶部导航与页面标识不重复（红线 N-3）

- 导航固定 6 项且顺序不可变：`overview`（设备概览）→ `config`（参数与映射）→ `settings`（基础设置）→ `reader`（读卡器）→ `advanced`（高级设置）→ `update`（固件与更新）（测试强制）。
- 当前页由 `nav button.selected` + `aria-current="page"` 标识。**`#page-title.page-badge` 必须保留静态 `hidden`**：DOM 保留供 renderer 同步文本，但不显示（测试强制）。**禁止**新增任何与导航重复的页名徽章 / 面包屑。
- `.page-badge` 只允许出现在弹窗内部作为步骤 / 模式标记（如 `.curva-ito-dialog .page-badge`），不得用作页标题。
- 不得恢复已并入的旧入口：`#open-diagnostics`、`#page-wave` 必须不存在；诊断、波形、CSV 导出、在线检测、PSoC 链路、PRIME 高级、游戏绑定位于 `#page-advanced`；配对引导、COM 适配、灯光颜色、偏好保存位于 `#page-settings`（测试强制）。

### 5.4 `data-cap` 能力隔离矩阵（红线 N-4）

**基础矩阵（`Caps.MATRIX`）：** 四类后端如下，`none`（未连接等）基础 token 为 `idle`。每组另加 `desktop`（Electron / WebView2 宿主）或 `web`。渲染时，Curva 仅在 `connection.info.psocLink === 1` 时保留 `psoc-link`。已连接且后端含 `nfc` 时，`com-nfc` 由 COM 结果派生：`current.nfc` 须为字符串，并且 `nfcReady` 为真值；预览或应用结果缺省 `nfcReady` 时用字符串形式的 `plan.nfc` 判定。读卡器导航固定显示，读卡器操作按连接及 `nfc` 能力控制。

| token | curva | prime-combo | prime-keys-only | prime-touch-only |
|---|:-:|:-:|:-:|:-:|
| `touch` | ✓ | ✓ | | ✓ |
| `touch-curva` / `curva-stats` / `serial-curva` / `psoc-link` / `uf2-curva` / `config-curva` | ✓ | | | |
| `touch-prime` / `prime` / `com-prime` / `config-prime` | | ✓ | | ✓ |
| `keys` / `leds` / `role` / `uf2` / `rp2040` / `nfc` | ✓ | ✓ | ✓ | |
| `uf2-prime-keys` | | ✓ | ✓ | |
| `keys-only` / `config-keys` | | | ✓ | |
| `no-keys` | | | | ✓ |

**可见性规则（`Caps.visible(spec, caps)`）：** `spec` 以空格分隔；以 `!` 开头为否定 token。
- 任一否定 token 命中 → 隐藏；
- 否则：无正向 token，或任一正向 token 命中 → 显示。
- 例：`"touch idle"` 在触摸后端与未连接时都显示；`"touch-prime !no-keys"` 仅 `prime-combo` 显示。

**红线：**
1. 后端可见性统一由 `syncCapabilities(document, caps, updateControls)` 更新：切换 `hidden` + `inert` → 恢复离开能力隐藏区域的控件 → 执行页面自身 `update` → **强制禁用**仍处于能力隐藏区域的 `input/select/textarea/button`（含节点本身，`data-cap-lock="lock|keep"` 记录原状态）。禁止手写 `el.hidden = !caps.has(…)` 绕过。
2. 可见性为**祖先链合取**：元素本身及所有祖先的 `data-cap` 都通过才显示。
3. **四类后端互斥**：Curva 列（`touch-curva`）与 PRIME 列（`touch-prime`）永不同屏。参数表表头 Curva 2 列（`touch-curva idle`）、PRIME 3 列（`touch-prime`）；renderer 生成的行单元格必须携带同样 token（`2: "touch-curva idle", 3: "touch-curva idle", 4: "touch-prime", 5: "touch-prime", 6: "touch-prime"`）。
4. 圆盘内 SVG `<foreignObject>` 编辑器恰好 2 个，分别 `data-cap="touch-curva"` / `"touch-prime"`，并以 `hidden: ""` 初始隐藏。
5. 不得显示"假 0"：后端不提供的读数直接隐藏（如 prime-touch-only 无 Raw / Baseline / 位掩码）。
6. **PRIME 固件更新暂隐藏**：`#prime-fw-section` 自身保留静态 `hidden`，且不得加 `data-cap`；外层 PRIME 高级卡继续由 `data-cap` 控制。保留区内控件及 `choosePrimeFirmware` / `flashPrime` 绑定；UI 文案禁止引导用户到该区写入。
7. ArcDeck IO 游戏绑定（`#deck-binding-card`）：仅 PRIME 三类后端 + 未连接、且仅桌面宿主可见；Curva 与 web 宿主隐藏。
8. COM 适配卡在 Curva、Prime 合一、Prime 触摸和未连接时显示；Prime 按键隐藏整卡。灯光 / 管理槽在 Curva、Prime 合一和未连接时显示；Prime 触摸只显示触摸槽。
9. PWM / FET / 框体灯控制已永久移除：`index.html` 不得匹配 `/pwm|fet-output|case-light|框体/i`，renderer 不得出现 `pwm` / `fet_output`。
10. **新增后端相关元素时，在 `tests/capabilities.test.cjs` 的 `MATRIX` 登记其 id 与期望可见性**。新增基础后端 token 登记在 `capabilities.js` 的 `MATRIX`；派生 token 明确其输入条件并覆盖正负用例。
11. 开发预览栏 `#dev-preview-bar` 位于 `<!-- DEV_PREVIEW_START -->` / `<!-- DEV_PREVIEW_END -->` 之间，仅供目视验收（依赖随包临时携带的 `mock-host.js`，见 `scripts/package-release.mjs` 中的 `DEV_PREVIEW` 注释）；**正式生产发版前必须连同 mock-host 一并移除**。不得在标记外引用其按钮或 mock 接口。

### 5.5 其他交互通则

- **草稿 / RAM / Flash 三态**要可见：改动后显示"有未应用的修改；应用后写入 RAM"，已应用未保存显示"保存后断电保留"；`input.changed` class 标记未应用单元格。
- 输入非法时**回填旧值并 Toast 说明范围**，不得静默截断。
- 正在聚焦的输入框不被渲染循环覆盖（`document.activeElement !== el` 守卫）。
- 2 s 轮询刷新不得在 `#ports`、`#deck-binding` 聚焦时触发。
- 读卡器的最近刷卡记录**只在内存中**，禁止写入偏好或 `localStorage`。

---

## 6. 发版与回归自检 Checklist

### 6.1 每次改前端必跑命令

```bash
# 1) 能力隔离、配置文件与 Curva 协议专项
node --test tests/capabilities.test.cjs tests/mock-config-io.test.cjs tests/crossreview_fixes.test.cjs

# 2) 全量 JS 单测（含 ui-model / prime-model / color / display-layout / audit_track2 等）
npm --prefix desktop test

# 3) 发布包一致性（只读校验，不写文件）
node scripts/package-release.mjs --verify
```

- 三项**全部通过**才可提交；任何失败必须在 PR 中附完整输出，禁止以"与本次无关"跳过。
- 修改了 `MATRIX` 期望、导航、版本 tag 等被测试锁定的内容时，测试与实现在**同一提交**中修改，并在提交说明中写明原因。
- `--verify` 失败表示 `release/ArcDeckStudio-win64` 与当前源码不一致：需要重新打包（`node scripts/package-release.mjs`，涉及原生部分加 `--build`），再次 `--verify` 通过。

### 6.2 目视验收矩阵

使用开发预览栏（真实设备 / Curva / Prime 合一 / Prime 按键 / Prime 触摸）或 `npm run e2e`（mock 宿主）逐项核对：

| # | 项目 | 亮色 | 暗色 |
|---|---|:-:|:-:|
| V1 | 横屏 6 个页面逐页过一遍，无错位、无溢出、无横向滚动条 | ☐ | ☐ |
| V2 | 9:16 竖屏概览：圆盘贴底且与物理圆盘重合；空闲时整页无滚动条 | ☐ | ☐ |
| V3 | 竖屏：信息框、Toast、位置微调面板、校准 / 零漂弹窗均不越过挡板上沿、不盖圆盘 | ☐ | ☐ |
| V4 | 竖屏单行状态条：最长设备名 + "本区未触发 · 共 N 区" + 禁用开关，同一行、不折行、触发读数不被省略 | ☐ | ☐ |
| V5 | 位置微调四个滑杆实时生效；刷新后保持；"恢复默认"清除 | ☐ | — |
| V6 | 四类后端切换：无 Curva / PRIME 控件互串；无"假 0"读数；PRIME 固件更新区不可见 | ☐ | — |
| V7 | Curva：所有灵敏度相关显示均为 1~999，无 65535 / 原始阈值；禁用分区显示"已禁用" | ☐ | — |
| V8 | 禁用开关：点击不丢失分区选中；禁用 → 调全局档位 → 恢复，值与其他分区同档；手改单区后糖果条回 0 | ☐ | ☐ |
| V9 | 所有下拉箭头朝下 ▼；暗色下箭头可见 | ☐ | ☐ |
| V10 | 颜色选择器：点预设仅预览，"取消"/Esc/点遮罩不生效，"使用颜色"才应用 | ☐ | ☐ |
| V11 | 页头只有 nav 高亮标识当前页，无重复页名徽章；版本 tag 为 ALPHA 13 | ☐ | ☐ |
| V12 | 悬停 / 按下 / 焦点 / 禁用四态符合 §1.6；暗色糖果块文字为深色 `#231c30` | ☐ | ☐ |
| V13 | 中文在所有标题 / 胶囊 / 数字读数中字形一致，无回退到西文字体的"跳字" | ☐ | ☐ |

### 6.3 代码自查清单（提交前逐条勾选）

- [ ] 新增 `font:` / `font-family:` 均以 `"Noto Sans SC", "Microsoft YaHei", sans-serif` 结尾（F-1 / F-2），无 `monospace` 结尾。
- [ ] 新组件使用 `--ad-*` 语义 token，或已补 `html[data-theme="dark"]` 覆盖。
- [ ] 硬阴影零模糊；描边 `2px`；圆角取自 §1.5 阶梯。
- [ ] 新增后端相关元素已加 `data-cap`，并已登记到 `capabilities.test.cjs` 的 `MATRIX`。
- [ ] 后端隔离由 `data-cap` 控制；`#prime-fw-section` 自身保留静态 `hidden`。
- [ ] Curva 数值全部经 `thresholdDisplay` / `thresholdRaw` / `curvaThresholdView` 换算，无裸 `65535`。
- [ ] 竖屏下新浮层用 `--portrait-tools-top` / `--portrait-tools-height` / `--portrait-visible-h` 约束。
- [ ] flex / grid 子项已写 `min-width: 0`；不可折行读数已 `nowrap`。
- [ ] 无内联脚本 / 样式，未放宽 CSP，未引入外链资源。
- [ ] 新动效已补 `prefers-reduced-motion` 分支。
- [ ] 图标按钮有 `title` + `aria-label`；toggle 用 `aria-pressed` / `aria-expanded`。

---

## 附录 A：关键选择器 / 标识速查

| 名称 | 位置 | 说明 |
|---|---|---|
| `--portrait-*` 几何变量 | `style.css` `:root` 与竖屏媒体查询 | §4.2 |
| `portraitAlignVars` / `PORTRAIT_ALIGN_KEY` | `renderer.js` | `arcdeck.portraitAlign.v1` |
| `applyTheme` / `arcdeck.theme` | `renderer.js` | 主题切换与持久化 |
| `syncZoneDisableSwitch` / `setCurvaZoneDisabled` / `keepFocusOnZoneToggle` | `renderer.js` | 禁用开关 |
| `curvaBaseKey` → `arcdeck.curvaBase.<serial>` | `renderer.js` | 每设备显示基准 |
| `thresholdDisplay` / `thresholdRaw` / `curvaThresholdView` / `curvaZoneToggleRaw` / `curvaRebaseFromThresholds` / `curvaBatchThresholdTargets` | `ui-model.js` | 1~999 口径与禁用基准 |
| `Caps.MATRIX` / `visible` / `syncCapabilities` | `capabilities.js` | 能力隔离 |
| `toast()` | `renderer.js` | 唯一提示入口 |
| `setPickerColor` / `usePickerColor` | `renderer.js` | 颜色预览 / 应用分离 |

## 附录 B：已登记技术债（触及即修）

| 编号 | 位置 | 问题 | 处理 |
|---|---|---|---|
| B-1 | `style.css` `.brand div span`（约第 273 行） | `font: 400 12.5px/1.3 "Noto Sans SC", sans-serif` 缺 `"Microsoft YaHei"` | 违反 F-2，补兜底 |
| B-1 | `style.css` `.conflict-list`（约第 459 行） | `font: 13px/1.7 "Noto Sans SC", sans-serif` 缺 `"Microsoft YaHei"` | 违反 F-2，补兜底 |
| B-2 | `tests/capabilities.test.cjs` | F-2 无测试覆盖 | 建议把字体用例扩展为"所有 `font:` 简写必须含 Microsoft YaHei"，与 B-1 同提交 |
| B-3 | 多处旧组件 | 直接写 `#fff` / `#fff6d6` / `#ffe3ee` 等硬编码色并依赖单独暗色覆盖 | 新代码改用 `--ad-*`；旧代码重构时迁移 |

## 附录 C：修订记录

| 版本 | 日期 | 说明 |
|---|---|---|
| v1.0 | 2026-12-09 | 基于 alpha.13 前端源码首次成文 |

## 附录 D 后端契约与工程门禁

- **分区禁用**。原生宿主将固件管理信息 `capMask` 的 bit 1 映射为 `connection.capabilities.curvaZoneDisable`，无掩码按 0 处理。前端对缺省字段保持兼容，仅按 §5.2 的显式 `false` 锁定。写入 `65535` 或恢复阈值后，以 `apply` 回读为准，回读不符时报错并停止 Flash 保存。旧固件模拟在 ITO 稳星下将下发的 `65535` 回读为 `65534`。
- **Curva 采样流**。扩展流为 `snapshot.curvaStream = { generation, gap, frames }`，每个约 20 ms 的 300 Hz 采样窗含 `{ seq, samples, valid, peak, range16 }`，两组数组各含 34 个逻辑分区。旧固件及 `curva-old-fw` 模拟返回显式 `null`。按同代 `seq` 去重，遇 `gap`、换代或流消失时标记中断。空闲噪声在流无中断时取有效窗的 `range16` 峰值，否则回退快照估计。L1 优先用流捕捉短按，流不可用时回退快照，流中断或无效窗会打断正在跟踪的按压。L2 在连续按住的快照之间合并有效窗峰值。
- **Curva 故障码**。`curva-ito-status` 与 `curva-zero-drift` 同时提供 `faultZones` 和 `faultCodes`。扩展遥测按逻辑分区返回 34 个整数，0 正常、1 通信超时、2 坏通道、3 极差超限、4 漂移；旧遥测与旧固件模拟返回显式 `null`，保留 `faultZones`，健康卡将其作为码 3 处理并使用宿主空闲噪声估计。有码时浮地只统计未禁用、未饱和的码 3 分区，至少 12 区且无链路丢失才成立；启用区码 1 或 `gap100ms > 0` 抑制浮地判定。
- **模拟配置文件**。导出使用当前草稿和所选格式，优先调用 `showSaveFilePicker` 另存为。取消（`AbortError`）返回 `false`，无成功提示。接口不存在或未返回句柄时回退 Blob 下载，其他异常上报。Curva 新版 INI 和 JSON 保留禁用阈值，旧版 INI 遇禁用区拒绝导出。导入上限 32 KiB，检查格式及适用的版本、型号与字段，仅返回草稿或预设。显式「应用」写 RAM，「保存」写 Flash。取消返回 `null`，错误、跨型号或跨连接结果不得覆盖草稿和运行配置。浏览器选择器拒绝重入，断开时取消，窗口恢复焦点且 300 ms 内无选择结果时兜底取消。

| 门禁 | 必须覆盖 |
|---|---|
| `tests/capabilities.test.cjs` | 四类后端、祖先链隔离、隐藏控件强制禁用与恢复、配置格式、PRIME 固件区静态隐藏。 |
| `tests/mock-config-io.test.cjs` | 各格式往返、旧版 INI 兼容、另存为与下载、取消与非法文件、选择器重入及大小限制、断连与旧连接结果丢弃。 |
| `tests/crossreview_fixes.test.cjs` | 短按及峰值、流去重与断流、旧固件显式 `null`、显示刻度、批量保留禁用区、零漂及浮地判定、打包规则回归。 |
| `node scripts/package-release.mjs --verify` | 只读核对现有包的资源、原生产物时效、UF2 时效及清单、`.uf2.json` 与 SHA-256、发布清单版本及文件哈希、体积小于 15 MB。固件输入含 `firmware/src` 及 `firmware/` 顶层构建文件（`CMakeLists.txt`、`.cmake`、`.ld`、`.py`）。 |

联合签字 **opus-h + 6.2sol**
