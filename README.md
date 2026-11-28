# 桌宠内置专家模型 · 框架源码文档（阶段 1 / 阶段 2）

版本：v1.6.1（v1.5 封存成果 + 阶段 2 风格层 + 代码评审修订，2026-11-27）
性质：**空框架 + 2 个验收样例包 + 1 个空模板**，零第三方依赖、零模型调用、零写盘。
语言：简体中文；包内文件名全 ASCII（避免 Windows 解压乱码）。

> **v1.5 修订：清 P1′（装载沙箱容器逃逸）+ 四条 P3。**
> 装机前终审抓到 L3-2 修复的残留洞：v1.4 只修了 ctx 路径，
> `vm.createContext({ module:{ exports:{} } })` 的容器仍是宿主 realm 对象，
> 规则顶层 `module['con'+'structor']['con'+'structor']` 一次拼接即可拿到
> 宿主 `process`（修前 PoC 真跑答出 `pwn:v24.21.0`）。现容器 / module /
> exports 三者全 `Object.create(null)`，赋值与读回行为不变；
> `--audit` 新增 P1-a / P1-b 两条反证，`String(module.constructor)` 应为
> `undefined`。申报 3 按「双路径三条件」重发。
> 四条 P3 一并落地：`applyWrites` 改两阶段校验（不再部分落 draft）、
> C-2 首装分支补断言（新增仅测试用 `resetForTest()` 钩子）、
> 继承轨正路径补 fixture（E-05 / regression / audit 三处，断言
> `topicOnly=true`，修掉「标签写继承、实走 FOLLOWUPS」的漂移）、
> 申报 5 补降级序列起点。`--audit` 20 → 25 条；全装回归 10 → 12 条。
>
> **v1.4 修订：按《源码挑刺 v2 · 以 L3 前提为组织轴》清 L3 债。**
> 两条装机前必修已清：
> - **L3-2 宿主完整性**：运行期钩子改走 loader 的 vm realm 桥，参数经
>   JSON 往返并在 vm 内解析；`ctx` 用 `Object.create(null)` 构造，
>   `history` / `session` / `warnings` 全部去原型 + 深克隆 + 冻结。
>   修前 PoC：`ctx.constructor.constructor('return process')()` 能拿到
>   `process.version`，`ctx.history.length=0` 能清空宿主 messages；
>   修后两者都失效（见 `--audit`）。`ctx.set` 仍可用，写入经白名单回写。
> - **L3-4**：话题继承改判 `hadHit`（本轮存在 H 非空规则即不继承），
>   修掉「这个容量多少钱？」误接上一轮除垢配方。
> 另清契约债 C-1~C-4 与 10 项可跑记账项；L3-1 的契约条款已出
> 《源码挑刺答辩与契约修订单》申报废弃，**不动已签的 v0.3.1 签字版**。
> 新增 `cli.js --audit`：25 条专项反证，不占 E-01~E-28 编号。（v1.4 当时值，历史段保留）
>
> **v1.3 修订：修掉双击秒退。**
> v1.2 把全角括号改成半角后，多个 `echo` 行正好落在 cmd 的 `( ... )`
> 括号块里，半角 `)` 提前闭合了块，整条 `if` 复合语句解析失败，脚本
> 直接终止，末尾的 `pause` 根本没执行——所以窗口一闪就没。
> 现在：**完全不用多行括号块**（全改 `goto` 标签）、**echo 文案不出现
> 任何半角括号**、不用带括号的空行写法；再加一层 `cmd /k` 守护，
> 即使还有解析错误，窗口也绝对不会关，输出一定看得见。
> 同时验证了全部 43 个 `goto` 目标与 2 个 `call` 子过程标签均存在
> （跳到不存在的标签也是秒退的常见原因）。

> **v1.2 修订**：修掉中文 bat 在中文 Windows 下被拆命令的问题。
> 旧版 bat 是 UTF-8 无 BOM + `chcp 65001`，cmd 按 CP936 读文件时，
> 含全角逗号「，」的 echo 行会被拆成命令执行（报
> `is not recognized as an internal or external command`），
> 开头还会出 `The filename, directory name, or volume label syntax is incorrect.`
> ——那是 `if exist %%~P` 没加引号。
> 现在：**bat 存成 GBK(CP936) + `chcp 936` + 全角标点一律改半角 + 路径全加引号**。
> 同时扩大部署包搜索：同目录已解压 / 套一层目录 / 同目录 zip /
> `%USERPROFILE%\Downloads` / `Desktop` / `PETAPP_ZIP` 手动指定。
>
> ⚠ **最省事的用法：只解压 zip，然后双击解压出来的 `INSTALL.bat`。**
> 这时 bat 与 `brain\` 天然同目录，根本不需要再找 zip。

> **v1.1 修订**：不再要求系统 PATH 里有 `node`。
> 桌宠是 Electron 程序，Node 运行时嵌在 `桌宠.exe` 里，不会注册成系统命令，
> 所以旧版 bat 的 `where node` 会失败——**这不代表你没装环境**。
> 新版自动改用宿主自己的做法（`main.js:2470`）：
> `ELECTRON_RUN_AS_NODE=1` 让 `桌宠.exe` 当 Node 用，无需安装任何东西。

---

## 1. 先认目录，别装错层

你的 `D:\PetApp\` 下有两个 `tools` 文件夹，**都不是本包的目标**：

| 路径 | 是什么 | 本包是否碰 |
|---|---|---|
| `D:\PetApp\tools` | 外层，安装盘级，与 `桌宠.exe`、`resources\` 并列 | **不碰** |
| `D:\PetApp\resources\app\tools` | 内层，验收/工位脚本 | **不碰** |

唯一正确目标：`D:\PetApp\resources\app\`（`main.js` 所在目录）。
本包解压后得到的是 `brain\expert\`，与 `brain\concept\` 并列，属于应用源码。

---

## 2. 两种用法

**A. 自动安装（推荐，最省事）**：**只解压 `桌宠专家框架-阶段1部署包.zip`，
然后双击解压出来的 `INSTALL.bat`**。它会自动定位 `D:\PetApp`、复制框架、
跑自检、并打 `v1Chat` 接线补丁。bat 与 `brain\` 同目录，不会再出现
「未找到可用的部署包」。

外层单独那个 `自动安装.bat` 是给「zip 和 bat 分开放」的场景用的，
内容逐字相同；它会自动去同目录、一层子目录、下载文件夹、桌面找 zip。

⚠ **不要在压缩软件窗口里直接双击 bat**——那样 Windows 只把单个文件
解到临时目录执行，`brain\` 不在旁边，必然找不到部署包。先解压出来。

**窗口会一直保持**：v1.3 用 `cmd /k` 守护，跑完停在命令行提示符，
`pause` 是第二层保险。看完直接关窗口即可，不会再闪退。

**B. 手动**：把 zip 解压到 `D:\PetApp\resources\app`（zip 内**无外层目录**，
直接得到 `brain\expert\`）。你的机器上系统 PATH 里没有 `node`，
所以别直接敲 `node xxx.js`，用桌宠自带的运行时：

```bat
cd /d D:\PetApp\resources\app
set ELECTRON_RUN_AS_NODE=1
"D:\PetApp\桌宠.exe" brain\expert\cli.js --selftest
"D:\PetApp\桌宠.exe" brain\expert\cli.js --verify
"D:\PetApp\桌宠.exe" brain\expert\cli.js --regression
"D:\PetApp\桌宠.exe" brain\expert\cli.js --diag
"D:\PetApp\桌宠.exe" brain\expert\wire.js --dry-run
"D:\PetApp\桌宠.exe" brain\expert\wire.js --apply
```

（若你另外装了 Node.js，`node brain\expert\cli.js ...` 同样可用。）

`自动安装.bat` 支持的参数：

| 参数 | 含义 |
|---|---|
| `--no-wire` | 只部署与自检，不改 `main.js` |
| `--revert` | 只还原 `main.js` 接线（框架文件保留） |
| `--dry-run` | 接线只预演不写盘 |
| `--probe` | **只探测运行时并打印 Node 版本，不改任何文件**（排查用） |
| `--copy-only` | 只复制框架，不跑自检、不接线（零运行时依赖的兜底） |
| `--root <路径>` / 环境变量 `PETAPP_ROOT` | 指定 PetApp 根目录（默认 `D:\PetApp`） |
| 环境变量 `PETAPP_NODE` / `NODE_EXE` | 手动指定任意 `node.exe` 路径（最高优先级） |
| 环境变量 `ELECTRON_PATH` | 与宿主 `scripts/start.js` 同名约定，指定 electron.exe |
| 环境变量 `PETAPP_ZIP` | 手动指定部署包 zip 的全路径（v1.2 新增，最高优先级） |

**v1.2 部署包搜索顺序**（任一命中即停）：
`PETAPP_ZIP` → 同目录已解压的 `brain\expert\index.js` → 同目录下一层子目录
（Windows 右键「全部提取」会套一层）→ 同目录 `*.zip` →
`%USERPROFILE%\Downloads\*.zip` → `%USERPROFILE%\Desktop\*.zip`。
全落空时打印 bat 所在目录与该目录文件列表，方便一眼定位。

**v1.1 运行时探测顺序**（与宿主 `scripts/start.js` 的候选清单一致）：

1. `PETAPP_NODE` / `NODE_EXE` 手动指定
2. 系统 PATH 里的 `node`
3. 常见安装位置（`Program Files\nodejs`、`LOCALAPPDATA`、`app\node.exe`…）
4. Electron 兜底：`ELECTRON_PATH` → `D:\PetApp\桌宠.exe` → `electron.exe` →
   `node_modules\electron\dist` → `.bin\electron.cmd` → `%USERPROFILE%\.dsh\electron`

第 4 级命中时，bat 用 `ELECTRON_RUN_AS_NODE=1` 调 exe（和宿主
`main.js:2473` 的 `spawn(process.execPath, ['tools/bili.mjs'])` 完全同款），
`setlocal` 保证环境变量不污染你的 cmd 会话。选定后还会先跑一次
`-e "process.stdout.write('OK node=' + process.versions.node)"` 打印版本，
屏幕上能直接看到用的是哪个运行时。

**如果双击后仍报找不到运行时**，先跑 `自动安装.bat --probe` 把输出截图发来；
或直接用 `自动安装.bat --copy-only` 先把文件放好，之后补跑 `INSTALL.bat`。

---

## 3. 文件树

```
brain/expert/
  index.js                  出口 + 调度器（observe/respond/arbiter/after）
  normalize.js              中文前置层
  loader.js                 包加载器（守卫 / expand / 确定性枚举）
  session.js                按 petId 分桶的会话状态
  style.js                   阶段 2 风格引擎（94 特质 -> 4 轴 / 心情 6 格）
  verify.js                 28 条验收（E-01~E-28）
  audit.js                  挑刺 v2 + 风格层专项反证 43 条（不占 E 编号）
  cli.js                    命令行入口
  wire.js                   接线脚本（幂等 / 可回滚）
  framework-probe.jsonl     工具意图探针 ×3
  regression.jsonl          全装回归数据用例
  packs/bili-howto/          Q-07 第一个真包（B站使用说明 + STYLES 11 例）
  packs/
    _template/              空包模板（enabled:false，不加载，给 WorkBuddy 照抄）
    sample-kettle/          ★ 验收样例包 1：水壶除垢（契约 5.2/5.3/5.5 已定稿内容）
    sample-intent/          ★ 验收样例包 2：身份回忆 + 整句取消（契约 5.8/5.9 已定稿内容）
```

> **样例包不是 Q-07 的头 3 个真包**。它们只用于证明「装得上、跑得动、弃权对」；
> 阶段 2 扩编前可整体删除 `packs/sample-*`，框架本身不含任何领域知识。
> ⚠ 但 **`verify.js` / `audit.js` 需样例包在场**（记账 #9）：两者多处断言
> 直接 `L(index.PACKS_DIR)` 取样例包。删样例包后请先替换这两份脚本的
> 数据集，否则 9 条以上验收会翻红。README 之前说「可整体删除」未带
> 这个限定，现已更正。

---

## 4. 命令一览

```bat
node brain\expert\cli.js --selftest              全部启用包单包隔离自测
node brain\expert\cli.js --pack sample-kettle   单包自测
node brain\expert\cli.js --regression           全装回归 + 工具意图探针 + 顺序无关性
node brain\expert\cli.js --pets                 同进程双 petId 分桶反证（单窗口可验）
node brain\expert\cli.js --verify               28 条验收（含公式复算）
node brain\expert\cli.js --audit                挑刺 v2 专项反证 43 条
node brain\expert\cli.js --diag                 装载/跳过/warning/deps 诊断
node brain\expert\cli.js --chat                 交互试聊
node brain\expert\wire.js --status              接线状态
node brain\expert\wire.js --revert              回滚接线
```

---

## 5. 实现口径申报（与契约逐条对应，供审阅复核）

这几条是「契约文字 → 可执行代码」的翻译决策，不是契约变更：

1. **包级同义词不改写 `norm`**：`loader.expand()` 把规范词展开成候选集，
   对 `norm` 做整条子串匹配。效果等价于 §5.4「口语短语整条收敛」，
   且避免多包各自改写 `norm` 互相污染。全局表只放语气词/疑问词/通用指代。
2. **表 B 的「命中」= 规范词整体由通用虚词构成**，不是「包含某个虚词」。
   否则 §5.9 合法身份包 `any:['我叫什么']` 会被误拒，与契约自身示例冲突；
   N-5③ 堆词操纵堆的是「怎么」这类独立虚词本身，本判定仍将其拒装。
3. **vm 双路径隔离，措辞按 P1′ 重发**（原申报成色高于实现，已两次修正）：
   v1.3 只有装载期 vm，运行期钩子在宿主 realm 调用、收到宿主 realm 的
   `ctx` → 可 `ctx.constructor.constructor` 逃逸到 `process`、可篡改宿主
   `history`。v1.4 补运行期桥（`__expert_call`，参数 JSON 往返）、`ctx` 改
   `Object.create(null)`、history/session/warnings 去原型深克隆冻结。
   **v1.5 再补装载容器**：`sandbox` / `module` / `exports` 三者全
   `Object.create(null)`——v1.4 的 `{ module:{exports:{}} }` 是宿主 realm
   对象，vm 内 `module` 与宿主同一对象，原型链直通宿主
   `Object.prototype → constructor → Function`，规则顶层一次括号拼接即可
   拿到宿主 `process`（P1′）。现 `module.constructor === undefined`，
   `--audit` 的 P1-a / P1-b 为反证。
   ★ 条件写死：**「够不到宿主」只在三条同时成立时成立**——
     ① 装载容器 null-proto；② 运行期参数 JSON 往返后在 vm 内解析；
     ③ ctx 及所有可达对象去原型。任一撤回即失效。
   vm 内仍有 vm realm 的 Function（如
   `Object.getPrototypeOf(ctx.set).constructor`），但它无 `process` /
   `require`；这不构成「没有 Function」，只构成「够不到宿主」。
   文本守卫仍是第一层；`--audit` 的 L3-2a/2b 与 P1-a/b 共四条为反证。
4. **索引方程**：`lenWeight(n)=clamp(1+(n−2)×0.5, 0.5, 4)`，
   `score = max(w_i) + 0.25×Σ(其余 w_i) + topicBonus`，
   `topicBonus = 0.5` 仅当 `topicOnly=false` 且 `r.TOPIC === session.lastTopic`；
   首轮 `lastTopic=null` → 恒 0。`#topic` 固定 0.500，不进公式。
5. **降级链单轨**：`candidates` 是「H 非空且 text 非 null」的准入结果；
   arbiter 覆盖仅首名阶段执行一次；after 对当前实际返回的候选执行，
   逐名降级时对新胜者重跑、每候选至多一次、不回头；
   全体 after 空 → `EMPTY-REPLY`，准入后全空 → `ABSTAIN`。
   ★ 覆盖后的降级序列起点 = 新胜者在全序中的位置
     （`ordered.slice(winnerIdx)`），**不回访全序首位**（记账 #1，
     v1.5 补进申报正文；变更清单早已列出、此前正文漏写）。
6. **`ctx.isNegated` 是只读软信号**，框架不据此裁决；
   整句取消由包的 `CANCEL` 短语承载（词在包、机制在框架）。
7. **`source` 对外是「包ID/规则ID」**；selftest 的 `expect` 判的是
   覆盖 + 降级后的最终胜者**规则 ID**（不含包 ID）。
8. **`deps` 仅登记不解析**；`conflictsWith` 记进 candidates 明细，
   消费方是 `--diag` 与全装回归，运行时不自动解决冲突。
9. **三条此前未申报的翻译决策**（记账 #11，现补）：
   - 声明式文本优先级 `VARIANTS > FOLLOWUPS > ANSWER`（同轨按 key 字符数
     降序、再按字典序，取最长命中）；
   - `VARIANTS` / `FOLLOWUPS` 的 key 计入命中集 H 与得分（N-10）；
   - 胜者 `TOPIC:''`（空串）时 `lastTopic` 写 `null` 而非空串
     ——契约写「有胜者写 TOPIC」，空串归一到 null 才能与 N-6 的
     「无胜者清空」共用同一个判空条件。
10. **CANCEL / WHEN.not / 命中词统一走 `normWord`**（NFKC + 去标点），
    修掉 v1.3 三处归一化不对称（记账 #4）。

---

## 6. 接线做了什么、没做什么

只改 `main.js` 一处：在 `async function v1Chat(messages, opts) {` 之后插入
一段 `try { ... }` 显式调用层。

- 命中 → `return hit.text.trim()`（A 档，零模型调用）
- 未命中 / 硬边界 / 异常 → 什么都不做，继续走 `v1GatewayChat → llmChat`
- **gate 前置**：直接取 `gate.classify` 的 `cls.blocked || cls.duty` 结构化布尔，
  不依赖中文提示词文案；拿不到 gate 结论时保守弃权（fail-closed）
- 前后处理（情绪 / 关系 / 记忆落账 / 会话档案 / 气泡）一步不跳
  ——**已用 15:26 宿主快照取证实裁**（挑刺 v2 L3-3，不再挂起）：
  `main.js:790-794` 的 `v1Chat` 只有 4 行，函数体内**没有任何前后处理**；
  三个调用点在 `await v1Chat(...)` **之后**执行
  `markMentalExpressed` / `rememberChat` / `recordConversation` / 气泡
  （2359-2368、3116-3125；碎碎念 3131 本就无前后处理）。
  所以 A 档在函数体内 early return 跳不过它们——它们在调用方。
  ★ 反向要申报的是：专家应答轮次**默认就在收经验**
  （`recordConversation` 无条件 `memory.recordDialogue`；
  `rememberChat` 只对纯问句按 `QUESTION/QWORD` 过滤）。
  Q-06 拍的「不进 i2」是**框架自己不主动写**，不是宿主没写；
  高频规则答案灌进会话档案是 L3 时点该管的事，不是「经验饥饿」。
- 备份只此 1 份：`.bak-expert-wire\main.js`。
  v1.4 起 `--revert` **优先精确切除自己插入的补丁块**，
  apply 之后对 `main.js` 的其他改动全部保留；只有补丁块被人工改过
  才回退整份备份，并如实返回 `backup-fallback`（记账 #13）。

> 若宿主 `main.js` 里 `gate` / `scheduler` / `mindState` 变量名与 15:26 快照
> 不同，专家层会**保守弃权**（不会绕过硬边界，但等于没接）。
> 请用 `--status` 与真机 E-10 / E-18 复核后，按本机变量名调整那几行。
> v1.4 起 `gate` 不可用会写一条 `GATE-UNAVAILABLE` 进 `expert.warn`，
> `--diag` 可见（仍 fail-closed，但不再静默永久哑）。
> `gate.classify(intent, lists)` 在 `brain/gate.js:46` 确为**两参签名**，
> 键名 `blacklist/whitelist/greylist` 与 `boundaryText()` 一致——
> 真机探针要核的是变量名与插入点，不是签名形状。
>
> `petId` 默认取 `opts.petId`，缺省 `'default'`。多 pet / 多窗口要显式传，
> 否则会共用同一个会话桶——这是真机必跑项 E-06 要验的。

**没做**：不改 `think.js` 决策层、不写 i2、不动两个 `tools`、
不改 `order.manifest.json`、不进 9.x 签名链、不写盘不联网。

---

## 7. 验收环境申报（真机必跑项不得以沙箱桩代签）

| 类别 | 项 | 沙箱 | 真机 |
|---|---|---|---|
| 纯框架 / 冲突 / 顺序 / 守卫 / 公式 | E-01~E-09、E-11~E-17、E-19~E-28 | 是 | 否 |
| gate 直调 | E-18 | 桩 | **是**（真三名单） |
| 未命中回落 | E-10 | 否 | **是** |
| v1Chat 接线、前后处理不跳 | — | 否 | **是** |
| L3-3 第 0 验：命中一轮后查记忆/事件流/气泡 | — | 否 | **是** |
| gate 变量名 + classify 二参形状 + 插入点 + config 可达性四项核对 | — | 否 | **是** |
| L3-4 连带（「这个容量多少钱？」不误接） | 沙箱已绿 | 是 | **是**（同轮看） |
| `--audit` 43 条专项反证 | — | 是 | 否 |
| 多窗口 petId 不串、气泡显示 | — | 否 | **是** |

阶段 1 跑通后真机收三个数作为阶段 2 扩编判据：
**弃权率 30~60% / 误接率 <5% / 单包维护 <1 小时**。

---

## 8. warning 落点

全部进进程内环形缓冲 `expert.warn[]`（上限 100），由 `--diag` 打印；
**不写盘、不进宿主日志、不进气泡**。`loaded / skipped / stale` 三个计数
同样由 `--diag` 暴露，GBK 包不再静默跳过。

---

## 9. 加自己的规则（给 WorkBuddy 的口径）

复制 `packs\_template\` → 改名（全 ASCII）→ 填 `pack.json` 的 13 个字段 →
写 `rules\*.js` → 补 `selftest.jsonl`（**至少 6 例**，必含 ABSTAIN / 多轮 /
工具意图负例 / 形近反义疑问句 / CANCEL veto / VARIANTS 分支各 1 条）。
`--reload` 或重启后自动发现；自测不过的包会被跳过并在 `--diag` 里列出原因。

完整的字段语义、禁止项、书写规范见《框架契约 v0.3.1 签字版》第 5、6、11 章。


## 10. 阶段 2 风格层与专家模式开关（v1.6 新增）

**只加功能，不改已签契约。** v1.5 的 28 条验收 / 25 条专项反证 / 12 条回归 /
25 条单包自测口径未放宽；专项反证随版本递增：v1.6=31、v1.6.1=39、v1.6.2=41。

- `brain/expert/style.js` 新增：性格 94 特质 -> 4 条语气轴，心情
  (valence, arousal) -> 6 格；纯代码查表，零模型、零随机、确定性。
  输入来自宿主 `persona.profile.traits`（main.js:831 / brain/persona.js:438）
  与 `currentMental()`（main.js:1079 / brain/mental.js:234），
  **不重新实现情绪公式**，阈值沿用 DEAD_ZONE=0.12 与 arousal 0.62/0.32。
- 包侧新增可选字段 `FACT` / `STYLES`；无 STYLES 或不传 style 时，
  `answer()` 输出与 v1.5 **逐字不变**（S-1 反证）。
  STYLES 模板只认 `{{fact}}`，其它插值装载期 `STYLE-INTERP` 拒装。
- `wire.js` 升 v1.1：加 `config.expert.enabled===false` 整层跳过，
  并把 style 上下文传给专家层。v1.0 旧补丁可精确切除后平滑升级。
- `cli.js --pets`：同进程双 petId 分桶反证（单窗口也能验）。
- `audit.js` 新增 S-1~S-6 六条风格层反证，--audit 25 -> 31 条。
- 第一个 Q-07 真包 `packs/bili-howto/`：11 条 selftest，自带
  「怎么让你看视频」命中 / 「帮我看看B站」弃权的工具意图判别对。
- 测试页开关、4 个 IPC、面板按钮由增量包 `INSTALL-TOGGLE.bat` 安装，
  详见 `STAGE2-README.txt`。

如实申报：风格层是**确定性模板选择**，不是语义生成；想要更自然的嗓音可
走契约预留的 `MODE:'context'` B 档（事实注入 + 模型润色），但那会破坏
`modelCalls=0`，本阶段不动。

## 11. v1.6.1 代码评审修订（2026-11-27）

评审轮抓到 P1 一条、P2 两条、P3 八条，本版全部落地；v1.5 封存件
（session.js / normalize.js / verify.js）SHA 未动，28 条验收口径未放宽。

- **P1 · TRAIT_AXES 重复键静默覆盖**：原对象字面量按轴分组，12 个多轴
  特质被拆成同名键，ES 静默以后者覆盖前者 —— `playful` 丢 energy、
  `sarcastic` 丢 warmth 甚至反语义。现改 `AXIS_ROWS` 数组，一个 id 一行、
  多轴合并，构造时重复**直接抛错**（静默 → 可见）。`--audit` S-7/S-8
  钉死轴值；`getDiag().styleUnmappedSeen` 暴露未映射特质 id（S-9）。
- **P2 · config 裸引用**：PATCH 改 `typeof config !== 'undefined'` 守卫；
  config 不可达时视为默认开，不再被最外层 try 吞成静默永久哑（S-14）。
  变量假设申报补列 config，真机探针由三项扩为四项。
- **P2 · FACT 死字段**：接线为事实骨架（`r.FACT || text` 已渲染），
  与 ANSWER 同规做插值白名单校验，并禁止与 VARIANTS/FOLLOWUPS 同写
  （`FACT-BRANCH-CONFLICT` 拒装）。S-10/S-11 反证。
- **P3**：标题/版本/文件树/计数/节号/--pets 六处漂移同步；
  `getDiag().styleEnabled` 硬编码删除，改 `styleTraitsMapped` +
  `styleUnmappedSeen`；require 注释改如实措辞；bili short 表补 `mid`
  让第 5 例真走 short（注记同步）；`renderStyle` 调序为「short/play 覆盖
  → energy 最后调标点」（S-12）；包注释声明 6 格中只覆盖 3 格（S-13）。
- **另记一笔（申报）**：v1.0→v1.1 升级时 `wire.js` 的 BAK 落盘的是
  **安装前原文**（含 v1.0 旧补丁），这是正确的回滚基准；revert ① 按
  BEGIN/END 标记优先切掉 v1.1 块，不会复活旧补丁，已在真机模拟反证。

口径：`--verify` 28 项 27 PASS / 1 SKIP；`--audit` **41 项**；
`--selftest` 25/25；`--regression` 12/0。

<!-- 机器校验标记：由交付物生成脚本从 `node cli.js --audit` 的总数自动写回，
     audit.js 的 S-15 会读它并与实际断言数比对。请勿手写改这个数。 -->
AUDIT_COUNT_CURRENT: 43

## 12. v1.6.2 · 双件联读残账修订（2026-11-27）

评审轮六条残账（F-1~F-6）逐条取证后全清，全 P3，其中 F-3 带纪律含义。

- **F-1 计数漂移**：文件树 / 命令表 / 环境表三处 31 -> 41；v1.4 历史段
  误写的 31 恢复为 25（那个时代真值）；v1.5 口径行改为「随版本递增」
  的显式序列，不再把一个数字套到所有时代。**结构性修法**：加
  `AUDIT_COUNT_CURRENT` 机器标记 + `audit.js` S-15 断言（标记与三处当前
  口径行全部 = 实际 R.length），由交付物生成脚本自动写回。手写漂移从此
  变成退出码里的红。
- **F-2** 标题自身重复：`## 10` 行删掉重复半句。
- **F-3（真洞）**：FACT 走 `render()`，插值未赋值返回 `null`；`style.js`
  把 `null` 转成 `''` 后模板照展开 -> 空洞话术被准入，绕开 §5.9/N-10
  的「插值未赋值 -> 不进 candidates」纪律。现 `factBase==null` 时置
  `text=null`，交给准入过滤整条弃权。S-16 反证（含「无插值正常命中」
  对照，证明不是整包误杀）。
- **F-4**：S-12 补一条真正「修前会红」的断言（`short.mid` 键，v1.6 前态
  没有）；注记改「组合守卫型」并如实写明 `endsWith` 那半修前也绿，不再
  冒充。audit 头部契约同步改成「多数修前会红 / 少数组合守卫」。
- **F-5**：验收环境表「三项核对」-> 四项，补 `config 可达性`。
- **F-6**：两套 revert 语义没写清造成的表观矛盾，**不是笔误也不是代码错**
  —— `apply-toggle.js --revert`（增量包整体）与 `wire.js --revert`（只
  回滚接线）是两个命令、两个产物状态。已在阶段 2 说明补 §12 对照表，
  并给回执 [12] 与 §11 各自加命令名限定词，另补两条分别反证。

口径：`--verify` 28 项 27 PASS / 1 SKIP / 0 FAIL；
`--audit` **41 项**（宿主 app 树 41 PASS / 0 SKIP；纯源码包 40 PASS /
1 SKIP，因 README 不在包内，S-15 可见跳过、不计 PASS 也不计 FAIL）；
`--selftest` 25/25；`--regression` 12/0。v1.5 封存件 SHA 仍未动。

## 11 · 同义词书写规范（v1.6.3 真机教训）

`synonyms.txt` 的格式是 `规范词=口语变体1,口语变体2`。`loader.expand()` 只以
`WHEN.any` 里的词为 key 去查同义词表，**左侧规范词必须出现在某条规则的
`WHEN.any` / `FOLLOWUPS` / `VARIANTS` 里**，否则整组同义词静默失效。

反例（v1.6.2 三领域包的写法）：`WHEN.any=['课程表', ...]`，词表却写
`课表=课程表,作息表` —— `expand('课程表')` 查 `synonyms.get('课程表')`
得到 undefined，「课表」「班排表」永不命中。

`--diag` 的 `synonymOrphans` 会列出所有 `包id/孤立规范词`。框架自带样例包
`sample-intent` / `sample-kettle` 仍有历史 orphan（`名字` / `水壶` / `清除`），
**可见但不拒装**，留待阶段 3 统一整理；S-17 只钉住新包不得带 orphan。

`TRAIT_AXES` 现映射 54 个特质 id；真机 `styleUnmappedSeen` 若出现新 id，
说明宿主 `brain/traits.js` 有框架未覆盖的特质，应补映射而非忽略。
