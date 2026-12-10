# ArcDeck Studio 在线固件更新与上位机自更新架构设计（圆桌终版）

> **生成时间**：2026-12-09 11:08 (UTC+8)  
> **圆桌成员**：`4n` High（主持与安全裁决）、`6.2sol` High（服务端 / 协议 / 原生 C++ / 固件）、`opus-h` High（前端 UI / UX / 交互状态机）  
> **定位**：架构收敛与实施蓝图（尚未编码，待用户拍板后按 Phase 1 → 2 → 3 推进）。

---

## 一、核心目标与约束

- **服务器资源**：甲骨文云 **1C1G** + 自有域名。
- **在线固件更新**：
  - 正常隐藏本地更新入口，仅当服务器超过 **60 秒**无法拉取（或断网/DNS 秒级判定离线）时才显露本地更新通道；
  - 自动识别已连接设备（`Curva Zero`、`Prime 合一 (PRIME+RP2040)`、`Prime 按键 (单 RP2040)`）与当前版本，自动匹配对应固件；
  - 下载 → 校验（**Ed25519 离线签名 + SHA-256 + MD5 兼容展示**）→ **全自动静默刷写 RP2040，免用户手动拖拽 UF2**；
  - 展示更新日志、当前版本 vs 最新版本、支持**可逆降级**与自动配置备份恢复；
  - *注：PRIME 触摸 `.bin` 保持前端隐藏，本期 `Prime 合一` 仅自动更新其 RP2040 按键板（`prime-keys`）。*
- **上位机（ArcDeck Studio）自更新**：
  - 现阶段放右上角预览条旁（`DEV_PREVIEW_END` 之后），未来删掉预览条后自动紧挨版本号；
  - 每次启动后台静默检查，有新版本顶部弹出 Candy Pop 通知条（更新摘要 +「稍后更新」/「立即更新」+ 更新日志）；
  - 有更新时右上角版本徽章变为带红点/脉冲的更新提示，更新后显示新版本号；旁边附带手动刷新检查按钮（`⟳`）。

---

## 二、1C1G 服务器架构与安全红线

### 1. 纯静态源站 + Cloudflare CDN（零后端进程，防 1C1G OOM）
- **源站**：甲骨文云 1C1G 仅运行 **Caddy（自动 HTTPS）** 提供纯静态文件服务，前端套 **Cloudflare Full (Strict)** CDN。
- **目录结构**：
  ```text
  /manifest.json                                    # no-store / Cloudflare 绕过缓存
  /studio/<version>/ArcDeckStudio-win64-<hash>.zip  # 不可变长缓存 (1 year)
  /firmware/curva-zero/<version>/curva-<hash>.uf2   # 不可变长缓存 (1 year)
  /firmware/prime-keys/<version>/prime-<hash>.uf2   # 不可变长缓存 (1 year)
  ```
- **发布流程（防 404 / 半包）**：本地打包并离线签名 → `rsync`/`scp` 先上传带哈希文件名的制品 → 云端校验文件完整 → 同文件系统内 `mv` 原子替换 `manifest.json`。

### 2. `manifest.json` 精简 Schema 与 Ed25519 离线签名
- **为什么不能只用 MD5**：MD5 已可碰撞仅抗误码；SHA-256 若与文件同源，服务器/CDN 被入侵会被一并篡改。必须采用 **HTTPS + Ed25519 离线签名 + SHA-256**（MD5 仅保留用于兼容展示）。
- **离线私钥**：Ed25519 私钥永不放上服务器，仅存于本地发布机；上位机硬编码 **主 + 备双公钥**（`keyId` 支持无痛密钥轮换）。
- **防重放 / 防强制降级**：`seq` 单调递增，上位机持久化已见最大 `seq`，拒绝任何旧 `seq` 清单；主动降级仅允许选择**当前最新已签名清单中列出的历史版本**。
- **Schema**：
  ```json
  {
    "payload": {
      "schema": 1,
      "seq": 42,
      "expires": "2027-01-01T00:00:00Z",
      "studio": {
        "latest": "0.1.0-alpha.14",
        "releases": [
          {
            "version": "0.1.0-alpha.14",
            "path": "/studio/0.1.0-alpha.14/ArcDeckStudio-win64-a1b2c3.zip",
            "bytes": 8200000,
            "sha256": "...",
            "md5": "...",
            "forced": false,
            "changelog": ["新增在线固件更新与上位机自更新", "修复..."]
          }
        ]
      },
      "firmware": {
        "curva-zero": [
          {
            "version": "0.2.1",
            "recommended": true,
            "path": "/firmware/curva-zero/0.2.1/arcdeck-curva-zero-v1-0.2.1.uf2",
            "bytes": 174080,
            "sha256": "...",
            "md5": "...",
            "minStudioVersion": "0.1.0-alpha.14",
            "minProtocol": 3,
            "minDowngradeVersion": "0.2.0",
            "changelog": ["优化 ITO 稳星抗干扰", "..."]
          }
        ],
        "prime-keys": [ /* 同上 */ ]
      }
    },
    "keyId": "primary-2026",
    "sig": "<base64 Ed25519 signature over RFC 8785 canonical payload>"
  }
  ```
- **网络红线**：禁止 HTTP 降级与跨域重定向（`path` 强制同源相对路径），支持 `Range` + `If-Range` 断点续传与指数退避重试。

---

## 三、RP2040 免手动拖 UF2 全自动刷写与可逆降级

### 1. 为什么选「ROM BOOTSEL + C++ 静默写 UF2」而非自研 Bootloader？
- RP2040 的 BOOTSEL 固化在**掩膜 ROM** 中，物理不可擦除、**绝对零变砖风险、零 Flash 空间占用**；自研双 Bank Bootloader 会让 Flash 减半且 Bootloader 自身出 Bug 会真变砖。
- 用户侧体验与“免 UF2”完全一致：**全程不用打开资源管理器，不用手动拷贝文件，上位机内一键完成并显示进度条**。

### 2. 全自动刷写 7 步闭环（原生 C++ `io/`）
1. **前置门禁**：检查游戏未运行、获取跨进程设备互斥锁 + BOOTSEL 串行锁、调用 `SetThreadExecutionState` 阻止系统休眠。
2. **刷前自动备份**：按设备序列号将当前 `config`（含映射/阈值/按键/延迟）+ 当前固件版本 + CRC32 持久化到 `%LOCALAPPDATA%\ArcDeck\backups\<serial>\`。
3. **下载与验签**：`WinHTTP` 下载到用户缓存目录 → 校验 `bytes` + `SHA-256`（并核对清单签名）→ 复用现有 `inspect_uf2` 校验 `Family-ID`、目标板型（防 Curva/Prime 错刷）及 Flash 配置保留区不越界。
4. **自动进入 BOOTSEL**：发送软件 `BOOT` 指令让目标 RP2040 重启进入 BOOTSEL 模式。
5. **增量安全识盘**：监听新到达的 USB 卷，同时核对卷标 `RPI-RP2`、到达时间窗、`INFO_UF2.TXT` 以及 USB 位置；**若同时检测到 ≥2 个 `RPI-RP2` 卷或身份不明确，立即中止并转人工确认，绝不误刷**。
6. **静默分块写入**：分块写入 UF2 并实时推送字节进度百分比 → `FlushFileBuffers`（优雅忽略写入末尾板卡自动重启断开导致的正常设备移除错误）。
7. **重连校验与配置恢复**：等待同序列号板卡重连 → 回读型号与新版本号确认成功 → 按目标版本兼容策略自动恢复配置并回读校验（若跨算法大版本导致 `refBase` 不兼容，仅提示一次空载零漂复位）。

### 3. 可逆降级策略
- 固件页提供**版本历史抽屉**（横屏右侧抽屉 / 竖屏底部抽屉），清晰标注 `⭐ 推荐`、`● 当前`、`历史`。
- 选择低于当前版本的历史版时：
  - 受 `minDowngradeVersion` 保护（拦截不兼容新硬件修订的过旧固件）；
  - 优先恢复对应历史版本的本地备份快照，否则走显式字段迁移；
  - 弹出二次确认（提示可能重置部分新版本专属项，并提供一键导出配置兜底）。

---

## 四、ArcDeck Studio 上位机原子自更新（便携版 `ArcDeckStudio-win64`）

### 1. 目录外 `ArcDeckUpdater.exe` 安全切换与自动回滚
- **数据分离**：用户配置、校准基准、备份快照与更新缓存统一存于 `%LOCALAPPDATA%\ArcDeck\`，与程序目录完全解耦，更新绝不丢数据。
- **更新流程**：
  1. 主程序后台 `WinHTTP` 拉取并验签 `manifest.json`；用户点「立即更新」后下载 ZIP 并校验 `SHA-256`。
  2. 防 Zip Slip / 软链接 / 压缩炸弹校验后，解压至同卷临时目录 `ArcDeckStudio-win64.new`。
  3. 仅启动已验签的目录外 `ArcDeckUpdater.exe`（拷贝至 `%TEMP%\ArcDeckUpdater\`）并退出主进程。
  4. `ArcDeckUpdater.exe` 等待主进程退出（带文件占锁退避重试，只读目录直接告警不盲目提权）→ 落盘事务日志 → `ArcDeckStudio-win64` 改名 `.old` → `.new` 改名 `ArcDeckStudio-win64` → 拉起新版本。
  5. **两连崩自动回滚**：新版本启动并完成 WebView2 就绪心跳后写入 `healthy` 标记；若连续 2 次未写 `healthy` 即退出，启动器自动回滚 `.old` 并将该版本记入本地坏版本黑名单，防止更新死循环。

### 2. 前后端 IPC 契约（沿用现有 WebView2 `op/args`）
- `update-check []` → 返回 `{ status, studioOffer, firmwareOffers, checkedAt }`（每项含 `offerId`）。
- `studio-update-start [offerId]` / `firmware-online-flash [offerId, serial]` → 返回 `{ jobId }`（宿主绑定已验签制品，所有更新任务互斥）。
- 后端推送事件：`update-progress { jobId, stage, percent }`、`update-result { jobId, ok, code, message }`。

---

## 五、前端 UI/UX 规范（严格遵循 `docs/FRONTEND_DESIGN_SPEC.md`）

### 1. 右上角版本徽章与手动刷新按钮
- **DOM 锚点**：位于 `.header-actions` 中、**`DEV_PREVIEW_END` 标记之后**，替换原 `<span class="tag">ALPHA 13</span>` 为 `#update-badge` + `#update-refresh`（未来移除预览条时，徽章 DOM 与选择器零改动）。
- **状态机**：`idle → checking → latest / available / offline / error`。
  - `available`：版本徽章右上角出现红点并执行 2 次温和脉冲后静止，点击展开更新弹窗；更新完成重启后自动显示新版本号。
  - `#update-refresh`（`⟳`）：点击旋转检查，10 秒冷却防连点，结果以轻提示反馈不打扰操作。
- **启动顶部通知条**：后台检测到新版本时，在页头下沿叠加滑出 Candy Pop 通知条（不推挤文档流，9:16 竖屏落在 `--portrait-visible-h` 安全区内），展示版本号 + 摘要 +「稍后更新」/「立即更新」/「更新日志」，8 秒后自动收起回右上角红点（支持「跳过此版本」）。

### 2. 固件在线更新页 & 60 秒本地兜底策略
- **不让用户傻等 60 秒**：
  - 浏览器离线或 DNS/TLS 立即失败 → **秒级**切入离线态并显露本地更新通道；
  - `0–5s`：骨架屏加载；
  - `5–60s`：显示「正在连接更新服务器…」+ 细进度指示 + 小字提前出口「改用本地文件」；
  - `60s` 超时：自动展开本地更新卡片，旁附「重新连接」按钮。
- **四段进度条**：`下载 → 校验 → 刷写 → 重连验证`（失败停在对应阶段并支持重试本步）；刷写期间锁定页面导航、拦截关窗并弹出「请勿拔线」遮罩。
- **模拟模式演练**：仅在 `DEV_PREVIEW` 内支持全流程无害演练（含校验失败/重连超时注入，带「演练」水印）。

---

## 六、用户没想到的关键加分项清单
1. **Ed25519 离线签名 + 主备双公钥轮换**：哪怕 1C1G 服务器或 CDN 被攻破，黑客也无法给玩家推送恶意固件或木马 EXE。
2. **协议跨版本拦截（`minStudioVersion` / `minProtocol`）**：防止老版上位机误刷了新版固件导致协议不兼容，自动引导「先升上位机、再刷固件」。
3. **多 `RPI-RP2` 卷硬中止 + `INFO_UF2.TXT` 核对**：玩家电脑同时插了两块 RP2040 开发板时绝不会刷错板子。
4. **刷前自动备份配置 + 防休眠锁（`SetThreadExecutionState`）**：刷写过程不断电、不丢灵敏度与按键映射。
5. **两连崩自动回滚 + 坏版本黑名单**：上位机新版本若在某台电脑上闪退，自动退回旧版继续打歌。
6. **国内网络兼容**：Cloudflare 绕过 `manifest.json` 缓存 + 制品长期缓存 + 断点续传 + 秒级离线兜底。

---

## 七、分阶段实施路线（待拍板后执行）

| 阶段 | 核心交付 | 验收标准 |
|---|---|---|
| **Phase 1：服务端基建 + 清单验签 + 60s 兜底** | Caddy 静态配置、本地签名发布脚本、`WinHTTP` + Ed25519 验签模块、前端版本徽章/刷新/通知条与 60s 本地兜底 | 篡改包与旧 `seq` 100% 拒收；断网秒显本地通道、5s 提前出口、60s 自动展开 |
| **Phase 2：RP2040 免手动 UF2 在线刷写 + 可逆降级** | 刷前序列号备份、自动进 BOOTSEL + 增量识盘静默写 UF2、重连验版本号、版本历史抽屉与可逆降级 | 双 `RPI-RP2` 盘中止、错板拦截、连刷不丢配置、Prime 合一仅刷 `prime-keys` |
| **Phase 3：上位机原子自更新 + 故障注入验收** | 目录外 `ArcDeckUpdater.exe`、`.new`/`.old` 事务切换、2 次无心跳自动回滚、模拟演练与全量盲审 | 强杀/占锁/两连崩均能自动回滚不死循环、`%LOCALAPPDATA%\ArcDeck` 数据零损 |
