# PetApp · B站 L3 安装后的接线待办

> 本文件由 `PetApp-Bili-L3-Install.bat` 释放。安装包**只落盘新增文件**，没有改动任何现有文件。
> 代码版本：v3 生产校准（双树 50 PASS / 0 FAIL）。

## 一、已经完成的事

- 5 个 `brain/bili*.js` 落到 `resources/app/brain/`
- `tools/v1-l3-scenarios.js` 落到 `resources/app/tools/`
- `patches/main.bili-l3.patch.md`（接线片段全文）落到 `resources/app/patches/`
- 若本机有 `node`：安装时已跑 `node --check` 与 50 条断言，结果写入 `PETAPP-L3-install.log`

## 二、必须由宿主侧粘贴的 4 处（变量名需现场确认）

| # | 目标文件 | 片段位置 | 说明 |
|---|---|---|---|
| 1 | `main.js` | patch 第 1 节 | require 区 + `biliLoginProbe()` + `biliIdle()` + `getBiliLoop()`。把 `schedule81 / currentMental / mstate / persona / memory / DATA_DIR` 换成现场真实变量名 |
| 2 | `main.js` | patch 第 2 节 | 9 个新 IPC：`browse:start/stop/setEnabled/takeover/resume/status/reason/summary/trace`、`bili:share:record`、`bili:choose`、`bili:consolidate:dayRoll`、`bili:feedback` |
| 3 | `main.js` | patch 第 3 节 | **O5 diff**：删掉 `bili:modelScore` 里无人消费的 `fetchImpl` / `ensureConnected` 组装（精确到行的 `-/+`） |
| 4 | `preload.js` / `panel.html` / `bili-addon.js` | patch 第 4、5、6 节 | contextBridge api、卡片④ HTML、卡片④ 完整 IIFE JS |

> 现有 6 个 B站 IPC 一行不改，它们是全部降级路径的回退面。

## 三、开关与灰度顺序

1. **先只读观察 1–2 天**：只接 `status / reason / takeover / trace`，此时 `enabled=false`，常规 skip 不落盘。
2. 确认 `getBiliLoop()` 里 `driveMin: 0.2` 没被改回 0.35（真实 `motivation.compute` 典型 0.252，0.35 会让系统永不启动）。
3. `setEnabled(true)`，`maxPerDay: 2` 灰度，验证 V1：按 `dayKey` 分组每日 >0 且 ≤ 上限、间隔 ≥ 45min。
4. 逐步放量到 8。
5. **回退一步**：`setEnabled(false)`。手动链路一行未改。

## 四、仍未清偿的工单（不许代签）

- V3：`resources/app` 完整目录树真跑一次 50 条（本包已做「准 app 树」代理复验，不等于全树）。
- V1：真机 7 天灰度数据。
- O4'-b：`memory.js` 消费 `noPrompt/visibility` + 语义定义。
- P3 前置：`hostFocus/about` 真实信号源（否则联合注意通道上线即死）。
- O5 宿主侧 diff 的粘贴执行。

## 五、边界（安装包装完也没有做的事）

- 未改 `main.js` / `preload.js` / `panel.html` / `bili-addon.js` 的任何一行。
- 未开 `enabled`，未注入 `setSecret`，未碰凭据，未新增任何 B站写动作。
- 不覆盖同名文件：若目标已存在同名文件，安装日志记 `SKIP`，原文件保持不动。
- 卸载：`PetApp-Bili-L3-Install.bat /uninstall [目标目录]`，按 manifest 删除本包新增文件，不递归删非空目录。
