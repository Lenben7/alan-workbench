简体中文 | [English](README.en.md)

# 阿蓝工作台 · alan-workbench

> **💡 小 tips：为什么叫「阿蓝工作台」？**
> 「阿蓝」是这个 AI 的名字（英文写作 Alan，字面是「蓝」）。她不是一行冷冰冰的脚本，而是在长期一起做事、踩坑、被纠正里慢慢有了自己脾气和做事习惯的 AI 搭子。这个工作台的主代理就是她本人：你丢给她一句话，她负责读懂、拆解、给子代理分工、盯进度、审查验收，再把结果交回你手上。用她的名字命名，是因为这里干活的不是一条流水线，而是一个有名字、有记性、会带团队的 AI 队长——**阿蓝在哪，工作台就在哪**。

> 一句话交给阿蓝，她拆解任务、**下发 DSH 原生子代理**组成小队分工协作，再把能用的东西交到你手上。带一个零基础也能用的本地可视化界面。

![首页](docs/screenshot-home.png)

这是 [collab-workbench](https://github.com/Lenben7/collab-workbench) 的「AI 原生化」续作：保留 **文件交接 · 状态机 · 全程留痕 · 历史快照 · 文件锁 · 本地只监听 127.0.0.1** 的设计；执行方式从「Claude / DSH / Codex 三个 CLI 各自领一份文件」换成 **一个 DSH 主代理（阿蓝）+ 它通过原生 `subagent` 工具派出的子代理小队**。人只需要说想做什么、点验收。

- 不用懂提示词、不用懂代码、不用配工作流图
- 不是把聊天记录截个图：每个子代理有自己的 DSH Session、自己的工作日志，界面实时显示谁在干什么
- 产物真实落盘、可在界面里直接预览，不满意一句话返修，记忆还在同一条会话里

---

## 它长什么样

| 首页：一句话 + 三种模式 | 任务页：小队 + 实时动态 + 交付物 |
|---|---|
| ![首页](docs/screenshot-home.png) | ![小队协作](docs/screenshot-team.png) |

任务详情页把「过程」和「结果」放在一起：

- **小队**：阿蓝（主理人）+ 每个子代理一张卡（调研员 / 设计师 / 工程实现 / 审查员 / 独立复审员…），卡片上实时显示谁在思考、谁在写文件、谁已经交卷；点卡片能看它自己的完整工作日志抽屉。
- **实时动态**：阿蓝委派了谁、子代理在写什么文件、审查判定 PASS/FAIL，一条条滚动；页面刷新/关掉都不会中断后台任务，回来还能接着看。
- **交付**：阿蓝最后给你的中文说明；带 Markdown 排版。
- **产出文件**：列出工作目录里的产物；HTML 直接 iframe 预览（小游戏、小工具当场能玩），图片/文本/音视频直接看，还能一键打开所在文件夹。
- **过程档案**：`00-spec.md` 规格、`10-impl.md` 交付说明、`20-review.md` 审查报告、`90-decision.md` 裁决、返修意见、历史快照，全都能看、能回溯。
- 右上角：运行中「停止」；交付后「收下交付」「再改改」；失败/停止后「重新开跑」；归档只是收起不删除。
- **中英文界面**：侧栏底部有 `中文 / EN` 切换（手机端在顶栏），选择会被记住，也可在地址后加 `&lang=en` 临时指定；界面外壳、状态、按钮、提示都会切换，AI 产出与过程档案保持原文。安全说明同样有[中文](SECURITY.md) / [English](SECURITY.en.md) 两版。

---

## 三种模式：把力气花在刀刃上

| 模式 | 内部流程 | 适合 |
|---|---|---|
| ⚡ **闪电** `quick` | 阿蓝单兵直做，不派子代理 | 小脚本、改段文字、单文件小页面，求快 |
| 👥 **协作** `team`（默认） | 阿蓝先写规格和分工 → 用原生 `subagent` 工具派 ≥2 个干活的子代理 + 1 个只读 reviewer → 并行/衔接执行 → 审查 FAIL 就返工（≤2 轮）→ 汇总交付 | 大多数任务：小游戏、网页、工具、文档方案、脚本 |
| 🛡 **精工** `full` | 先按协作模式做一遍；交卷后工作台再另起一个 **只读、无共享上下文** 的独立复审员，对照规格逐条核对真实产物。FAIL 就自动用 `--session-id` 把复审意见发回同一条阿蓝会话让她修，修完再复审，默认最多自动返修 2 轮；到上限转人工决定 | 重要交付、对外展示、不想自己逐条核对 |

三个模式最后都停在 **待你验收（reviewed）**：满意点「收下交付」；想改就写一句意见，阿蓝接着原来的会话返修（`sessionId` 不丢）。审查 FAIL 的交付如果仍然要收，**必须写明理由**，会写进 `90-decision.md`。

### 真实跑通样例：番茄钟小工具

![真实任务交付物：单文件番茄钟](docs/screenshot-pomodoro.png)

2026-12-18 晚，用 `team` 模式真实派发了一句话任务：「做一个单文件 HTML 的番茄钟小工具：25 分钟专注 / 5 分钟休息，开始、暂停、重置按钮，深色好看的界面，打开就能用，不需要联网、不依赖任何外部资源。」

- 真实 DSH 主代理写了 12KB 规格，通过原生 `subagent` 依次派出 **designer**（视觉交互设计，产出 05-design.md）、**builder**（写出 32KB 的单文件番茄钟与 README）、**tester**（写出 CDP 浏览器自动化测试脚本）、**reviewer**（独立只读审查）；界面实时显示了每个子代理的思考/工具调用/读写文件。
- 当晚进行到测试和截图自查时账户余额耗尽，任务被如实落为 `failed`（error 为 QUOTA）。12-19 恢复余额后用 `hub revise` 把收尾要求发回**同一条 DSH 会话**继续：阿蓝没有重做已完成部分，改用 Node 静态 + 逻辑验证补齐证据、让 reviewer 只读复审并修订文档，最终 `20-review.md` 首行 **`判定: PASS`**，任务进入待验收。
- 工作台维护侧另外用无头 Edge 独立实测了浏览器里的真实交互：**13/13**（标题/初始 25:00、开始后递减、运行禁用态、暂停冻结、继续不回满、重置、切休息 05:00、进度环、零外链、零控制台异常、零外部请求），随后验收为 `accepted`。
- 全过程原始事件、每轮快照、交接文档都在该任务的 `jobs/<id>/` 档案里；交付物在 `workspace/<id>/index.html`（运行时产物已 gitignore）。这也是为什么状态里 tester 显示「部分完成」：它的浏览器自动化脚本留了下来，但真正在浏览器里跑通是后来由工作台侧补做的。

---

## 快速开始

### 环境要求

- Windows（Linux/macOS 理论可用但未验证）
- **Node.js 24**（用到内置 zstd 解码；`package.json` 声明 ≥22.15，实测 24.14.1）
- 已安装 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 桌面版；工作台通过它的 `headless` profile 跑 agent（本机 `0.3.0-rc.4` 实测）
- 一个 `DEEPSEEK_API_KEY`

### 1. 配好 API Key（只配一次）

任选其一：

- **用户环境变量（推荐）**：Windows 搜索「编辑账户的环境变量」→ 新建用户变量 `DEEPSEEK_API_KEY`，值填你的 Key → 确定 → **重新打开**工作台。
- **工作台目录的 `.env` 文件**（已在 `.gitignore`）：

  ```text
  DEEPSEEK_API_KEY=sk-你的key
  ```

  注意：不要提交、不要发给任何人。密钥不会写进任务档案、事件或界面。

### 2. 启动界面

双击 **`bin\studio.cmd`**，浏览器会自动打开 `http://127.0.0.1:端口/?token=...`。

或者命令行：

```powershell
cd C:\AI_Project\alan-workbench
node bin\hub.mjs check      # 自检：DSH、Key、模式
node bin\studio.mjs         # 启动界面
```

已经开着时会直接复用旧实例打开浏览器，不会开一堆后台窗口；关掉启动的黑窗口会停止它拉起、还在跑的任务（界面刷新/关闭不受影响）。

### 3. 第一次用

1. 在首页输入框用大白话说想要什么（不用管提示词）。
2. 想改产出位置时展开「高级选项」填已有目录；不填就在 `workspace\<任务id>\` 新建目录。**重要项目请先提交/备份**，AI 对目录有写权限。
3. 选模式（默认协作），点「交给阿蓝」。
4. 在小队卡片和实时动态里看她干活；完成后点开「产出文件 → 预览」，或点「打开文件夹」。
5. 满意点「✓ 收下交付」；不满意点「✎ 再改改」写一句意见。

### 离线看界面（Mock 演示，不花 token）

```powershell
# PowerShell：只影响当前窗口
$env:ALAN_ENGINE = "mock"
node bin\studio.mjs
```

Mock 引擎会模拟一个完整的小队流程并写出一个演示页面，界面上始终有醒目的「Mock 演示模式」标记，不会冒充真实模型产出。测试套件也全部基于 Mock。

---

## 命令行（CLI）

不打开界面也能用；`studio` 在后台拉起的也是同一个 `hub`：

```powershell
node bin/hub.mjs check                                     # 环境自检
node bin/hub.mjs list                                      # 所有任务
node bin/hub.mjs new "做一个贪吃蛇小游戏" --flow team        # 建任务（draft）
node bin/hub.mjs new "一句话" --title "标题" --flow full --project "D:\已有项目" --run
node bin/hub.mjs run <id> [--flow quick|team|full]          # 开跑 / 重试
node bin/hub.mjs revise <id> "把按钮改成蓝色"                # 验收后返修（接着原会话）
node bin/hub.mjs accept <id> [--reason "理由"]              # 收下交付（FAIL 时必须写理由）
node bin/hub.mjs status <id> [--json]                       # 看状态
node bin/hub.mjs show <id> [--json]                         # 状态 + 全部交接文档
node bin/hub.mjs history <id>                               # 历史快照
node bin/hub.mjs archive <id>                               # 移到 jobs/_archive（不删除）
```

`run` 会实时打印：阿蓝委派了哪个子代理、子代理开始/交回、独立复审第几轮 PASS/FAIL、自动返修等。`--quiet` 交给后台用。

---

## 配置

`workbench.config.json`（可选，从 `workbench.config.example.json` 复制，不提交）：

```json
{
  "engine": "dsh",
  "dshRoot": "C:\\Work\\AIWorkStation\\DSH",
  "profile": "headless",
  "timeoutMs": { "lead": 1200000, "audit": 600000 },
  "audit": { "maxRounds": 2 }
}
```

| 字段 | 说明 |
|---|---|
| `engine` | `dsh`（默认）或 `mock`；环境变量 `ALAN_ENGINE` 优先 |
| `dshExe` / `dshRoot` / `dshCliJs` | DSH 位置。不填会按环境变量 → 常见安装路径自动查找；找不到时 `hub check` 会告诉你缺哪个 |
| `profile` | 默认 `headless` |
| `timeoutMs.lead` / `timeoutMs.audit` | 主代理/返修、独立复审的单次超时（毫秒） |
| `audit.maxRounds` | 精工模式独立复审 FAIL 时最多自动返修几轮（默认 2） |
| `apiKeyEnv` | 改读哪个环境变量，默认 `DEEPSEEK_API_KEY` |
| `flows` | 可自定义界面上的模式名称/提示（内置 quick/team/full 三种执行流程） |

环境变量：`ALAN_ENGINE=mock|dsh`、`DSH_EXE`、`DSH_CLI_JS`、`ALAN_STUDIO_PORT`、`ALAN_NO_BROWSER`（待实现项以代码为准）。

工作台**不改**你的 DSH profile：用 `--patch engine/dsh.patch.yml` 临时关掉 headless profile 里那个可能刷 npx 报错的 stylekit MCP 行，其余沿用 `headless` 原样。

---

## 工作原理

```mermaid
flowchart LR
  U[用户] -->|一句话| S[studio 本地界面<br/>127.0.0.1 + 随机令牌]
  S --> H[hub 运行器]
  H -->|每次任务一个 headless 进程| L[阿蓝主代理<br/>DSH agent · workspace-write]
  L -->|原生 subagent 工具<br/>同一 DSH 进程内| A[子代理 builder-a]
  L -->|原生 subagent 工具| B[子代理 designer / tester / ...]
  L -->|原生 subagent 工具| R[reviewer 子代理]
  L -.交接文件.-> J[(jobs/&lt;id&gt;/<br/>brief · 00-spec · 10-impl<br/>20-review · final · status)]
  A -.写.-> P[(project 工作目录<br/>真实产物)]
  B -.写.-> P
  H -->|full 模式：只读新进程| Q[独立复审员]
  Q -->|审查报告交回| H
  H -->|FAIL 自动返修 --session-id 续会话| L
  L -->|--json NDJSON 事件流| H
  H -.只读轮询子会话日志<br/>best-effort 可视化.-> C[各子代理的 Session 日志]
  H --> E[events.jsonl / status.json / history 快照]
  E --> S
```

1. **建任务**：`createJob` 在 `jobs/<id>/` 写 `brief.md`、`status.json`，在 `workspace/<id>/`（或你指定的目录）准备项目目录。
2. **主代理**：`engine/dsh.mjs` 启动一个 `dsh --profile headless --json` 进程，`cwd` = 项目目录，`--add-dir jobs/<id>` 放行档案目录；提示词见 `engine/prompts.mjs`。
3. **原生子代理**：阿蓝用 DSH 自带的 `subagent` 工具派子代理，子代理由 DSH 进程内管理（各自有独立 Session、可并行、可 `send_message` 返修）。她们不是另起进程的「假团队」。
4. **实时观测**：
   - 主代理的 `thinking / text / tool_call / tool_result / status` 直接来自 `--json` 投影；
   - 子代理在自己的 Session 日志里写事件。`engine/sessions.mjs` 只读轮询 `$DSH_HOME/sessions/*/<child>/session.v4.jsonl.zstd`（按 zstd 帧拼接解码），认领 `parentSession === 主会话id` 的子会话，把它们的思考、工具调用、发言翻译成同一套界面事件；父代理 `tool_call(subagent)` 里的 `name/description` 用来给子会话起名对号。日志格式变了只是少显示动态，不影响执行。
5. **精工复审**：full 模式在阿蓝交卷后，工作台另起 `--permission-mode read-only` 的复审进程，原文写入 `20-review.md`；FAIL 时 `appendDecision(revise)` → 用 `--session-id` 继续同一条主代理会话并附上复审意见。PASS 或达上限才停。
6. **落盘与留痕**：每阶段结束 `snapshotHistory` 把当时全部 `.md` + `status.json` 复制到 `history/<时间>-<阶段>/`；每次 DSH 调用的原始 NDJSON 存在 `logs/`；界面只读这些文件与 SSE-like 轮询接口，所以刷新、重开浏览器都不丢进度。
7. **验收 / 返修**：`accept` 追加 `90-decision.md` 并快照；`revise` 把用户意见写进 `feedback.md`，用同一 `sessionId` 续会话返修。

### 和 collab-workbench 的对照

| 设计点 | collab-workbench v0.2 | 阿蓝工作台 v0.1 |
|---|---|---|
| 执行者 | planner=Claude、implementer=DSH、reviewer=Codex、judge=Claude 四个角色可换 CLI | 一个 DSH 主代理 + 它下发的原生子代理小队；reviewer 是小队里的只读角色，full 模式再加一个工作台直管的只读独立复审员 |
| 交接文件 | `00-spec / 10-impl / 20-review / 90-decision / status.json` | **沿用同一套文件名与角色边界**，多 `brief.md / feedback.md / final.md / events.jsonl / logs/ / reports` |
| 状态机 | draft→ready→impl→review→reviewed→accepted，FAIL revise 回环 | 保留骨架，加 `failed/cancelled` 与 full 模式自动返修回环；审查判定行首解析 |
| 流程 | 配置 roles + workflows（design/implement/review/judge 组合） | quick / team / full 三种面向用户的模式；精工 = 协作 + 独立复审 + 自动返修 |
| 留痕 | history 快照、每任务 .lock、归档不删除 | 同样有；额外存原始事件日志与每轮复审快照 |
| 界面 | 任务看板/抽屉/运行日志/角色流程设置 | 零基础首页 + 任务页：小队卡片、实时动态、子代理个人日志抽屉、交付/产出文件/过程档案三标签、HTML/图片直接预览、验收与返修弹窗 |

---

## 目录结构

```
alan-workbench/
├─ bin/
│  ├─ hub.mjs            CLI + 运行入口
│  ├─ studio.mjs         本地界面服务（127.0.0.1 + 随机令牌 + 预览）
│  ├─ ui.html            单文件前端（原生 JS/CSS，无外部依赖）
│  ├─ studio.cmd         双击启动界面
│  └─ hub.cmd            命令行快捷方式
├─ engine/
│  ├─ protocol.mjs       共享协议：状态/判定/锁/快照/交付物枚举/安全路径
│  ├─ dsh.mjs            定位 DSH、读 Key、启动 headless、解析 --json、超时/取消
│  ├─ prompts.mjs        主代理/复审员提示词（quick/team/full/返修）
│  ├─ sessions.mjs       子代理实时日志观测（只读 zstd 多帧）
│  ├─ mock.mjs           离线 Mock 引擎
│  ├─ runner.mjs         任务编排：团队花名册、事件流、复审回环、落盘
│  └─ dsh.patch.yml      本次调用专用的 headless 覆盖层
├─ assets/alan-avatar.png 阿蓝头像（界面用）
├─ jobs/                 任务档案（运行时生成，已 gitignore；_archive 归档）
├─ workspace/            默认产物目录（运行时生成，已 gitignore）
├─ tests/hub.test.mjs    离线测试（Mock 引擎）
├─ docs/                 README 截图
├─ AGENTS.md             协作协议（给 AI 与维护者）
├─ SECURITY.md / SECURITY.en.md   安全边界（中 / 英）
├─ workbench.config.example.json
├─ package.json / LICENSE / CHANGELOG.md
```

## 测试

```powershell
npm test        # 等价于 node --test tests/hub.test.mjs
```

测试不调用模型、不碰真实 `jobs/`：用 `ALAN_WORKBENCH_ROOT` 隔离到临时目录、`ALAN_ENGINE=mock`。覆盖：判定行首解析、slug/路径越界、工具摘要、子代理日志折叠、建任务/交接文件、team 全流程（子代理花名册/事件/快照/原始日志/验收/归档）、quick、full 的 FAIL→自动返修→PASS、达上限转人工且 FAIL 无理由不能收、用户返修续会话、同任务并发锁、归档只移动不删除。当前 **11/11 通过**。

另外用无头 Edge + CDP 做过界面端到端验收（Mock 引擎）：中文界面 17/17（建任务、模式切换、chip 填入、小队卡片角色识别、动态流、文件列表、HTML 预览 iframe、过程档案切换、子代理日志抽屉、返修弹窗提交、验收弹窗/横幅、全程无 JS 异常）；双语界面 25/25（默认中文、切 EN 后首页/任务页/小队卡/动态流/文件/档案/抽屉/按钮全英文、刷新保持、`&lang=zh|en`、首页输入与展开状态保留、切语言前后事件条数一致、全程无 JS 异常）。

## 已知限制与后续

- 子代理日志观测依赖 DSH 当前 Session 格式（v4，多帧 zstd）；升级 DSH 后若格式变化会退化为只看主代理事件与落盘文件。
- Windows 优先；Linux/macOS 的启动、进程终止、读 Key 未适配验证。
- 子代理继承主代理沙箱模式，没有单独的只读开关；要硬只读请用精工的独立复审员。
- 没有「在任务运行中插话打断/改需求」；运行中只能停止后重跑，或等交付后返修。
- 子代理实时卡片依赖日志轮询（约 600ms），并非逐 token 流式；主代理的思考也是按提交点投影，不是逐字。
- 尚未做任务搜索、导出报告 PDF、自动提交 git、多轮返修历史 diff 对比。
- 同一模型下的多子代理互审存在共同盲区；精工模式的价值在于多一道无执行上下文的只读核对，不是绝对保证。

## 致谢与 License

- 协议骨架来自作者的 [collab-workbench](https://github.com/Lenben7/collab-workbench)。
- 执行引擎：[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）及其原生子代理能力。
- MIT，见 [LICENSE](LICENSE)。© 2026 Lenben7
