简体中文 | [English](SECURITY.en.md)

# 安全说明

阿蓝工作台会在你的电脑上启动 AI 代理去读写文件、运行命令。它尽量把边界做小，但**不是强沙箱**，请只在你能接受的范围里使用。

## 1. 密钥

- 只从环境变量读取 `DEEPSEEK_API_KEY`（或 `workbench.config.json` 里的 `apiKeyEnv` 指定的变量名）。查找顺序：启动进程环境 → 工作台目录 `.env` → Windows 用户级环境变量（注册表 `HKCU\Environment` 只读查询）。
- 密钥只交给工作台拉起的 `dsh` 子进程环境；不写入 `status.json`、事件流、日志、界面或任何任务档案。
- 不读取、不修改 DSH 自己的账号凭据库（`~/.dsh/.credentials.yaml` 等）；工作台只用 API Key 方式跑 headless。
- `.env`、`workbench.config.json`、`.studio.json`、`jobs/`、`workspace/` 都已列入 `.gitignore`。提交前请再检查一遍 `git status`。

## 2. 本地界面

- `bin/studio.mjs` 只监听 `127.0.0.1`，不对外网开放。
- 每次启动生成随机 24 字节访问令牌：API 要 `x-alan-token` 头（或 `?token=`），交付物原文件路由把令牌放在路径里（`/raw/<job>/<token>/<相对路径>`），这样 iframe 里的相对资源才能正常加载，也意味着**不要把带令牌的地址发给别人或贴到公开场合**。
- `.studio.json` 只存端口、令牌和 pid，用于双击时复用已经开着的实例；退出时删除。不要提交它。
- HTML 交付物在 iframe 中预览时带 `sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock"`，**没有** `allow-same-origin`：预览里的脚本拿不到工作台的令牌和页面上下文。部分依赖 localStorage 等浏览器存储的页面在预览沙箱里可能受限，可以点「在新标签打开」用真实浏览器运行（这时它是你信任的本地产物）。
- 界面不加载任何外部 CDN、字体、脚本；头像 `assets/alan-avatar.png` 是本地文件。
- 多人/共享机器上不要同时开着工作台不管；退出黑窗口（或 Ctrl+C）会停止由该实例拉起的运行中任务。

## 3. 任务给 AI 的权限

- 每次 DSH 调用都带 `--approval-policy never`：没有人在旁边逐条点批准，所以**被沙箱规则允许的操作会直接执行**，规则之外的操作直接失败。
- 可写的阶段（主代理 / 子代理 / 返修）用 `--permission-mode workspace-write`：
  - 工作目录是任务的 `project` 目录；
  - 额外 `--add-dir` 只放开该任务的档案目录 `jobs/<id>/`。
- 独立复审员（精工模式）用 `--permission-mode read-only`，不能写任何文件；审查报告由工作台把它的最终回复写入 `20-review.md`。
- 子代理由 DSH 原生 `subagent` 工具派发，继承主代理的沙箱模式（没有单独的只读开关，reviewer「只读」由协议与提示词约束；精工模式的独立复审员才是真正只读的第二道关）。
- 如果用户把 `project` 指向一个已有的重要项目，AI 有该目录的写权限。开始前请确保项目已提交或已备份；工作台不会碰 `.git` 之外的版本管理，也不会替你回滚。默认让工作台自动新建 `workspace/<id>/` 是最稳的用法。

**不是绝对安全**：`workspace-write` 限制能写的位置，但不限制 AI 执行的程序本身能做什么，也不阻止它通过允许的命令访问网络或读取可读文件。高敏感目录、生产环境、真实账户凭据不要放在任务目录里。

## 4. 文件锁、并发与终止

- 同一任务同时只允许一个 `hub run/revise` 进程（`jobs/<id>/.lock`，记录 pid/阶段/时间）；不同任务可并行。
- 停止任务：界面点「停止」或关闭 studio 黑窗口。工作台用 `taskkill /T /F` 终止该任务的进程树（Windows）；锁文件按 pid 存活性自动判定过期（也认 6 小时超时）。
- 强杀不会给 AI 机会收尾：状态由工作台落为 `cancelled`，已写出的文件和日志保留，下次可重新开跑。
- `archive` 只移动到 `jobs/_archive/`，不删除。清理工作区/归档请自己确认后再手动处理。

## 5. 已知边界

- 子代理实时观测（`engine/sessions.mjs`）以只读方式解析 DSH 的 Session 日志（zstd 多帧）。它属于最佳努力：格式变化、日志还没写完只会少显示一些子代理动态，不影响执行。主代理的 NDJSON 事件流和落盘文件是权威来源。
- 三个子代理可能跑在同一个模型上，存在共同盲区；精工模式的只读独立复审员没有执行上下文，是额外一道核对，但也不是万无一失，重要结论仍请自己看一眼。
- Mock 引擎不调用模型，产物只是演示页，状态/界面始终标注 Mock。
- 只做了 Windows 的启动与终止路径（`taskkill`、注册表读 Key）；Linux/macOS 理论可用但未验证。
