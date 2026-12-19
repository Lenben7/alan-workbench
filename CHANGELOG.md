# Changelog

## Unreleased — 2026-12-19

- **双语安全说明**：新增 `SECURITY.en.md`（英文），`SECURITY.md`（中文）顶部互相链接；README 中英文版同步引用。
- **界面中英文切换**：`bin/ui.html` 新增 `中文 / EN` 开关（侧栏底部，手机端顶栏），记忆选择并支持 `?token=…&lang=en|zh`；首页、模式说明、任务页、小队卡状态、实时动态前缀、文件/档案面板、按钮、弹窗、提示都随语言切换，AI 产出/思考正文/过程档案保持原文。
- 测试文档同步（离线测试 11/11；界面双语验收）。

## v0.1.0 — 2026-12-18

第一个可用版本：把 collab-workbench 的「文件交接 · 状态机 · 留痕」带进了 DSH 原生子代理时代。

### 新增

- **阿蓝工作台（alan-workbench）**：一个主代理（阿蓝，`dsh --profile headless`）+ 它通过 DSH 原生 `subagent` 工具下发的子代理小队。
- **三种模式**：⚡ 闪电（单兵直做）/ 👥 协作（默认，子代理分工 + reviewer）/ 🛡 精工（再加只读独立复审员，FAIL 自动用 `--session-id` 续会话返修，默认最多 2 轮）。
- **可视化界面**（`bin/studio.mjs` + `bin/ui.html`，单文件、零外部依赖）：零基础首页、三种模式选择、灵感 chip、目标目录可选；任务页有小队卡片（主理人 + 子代理 + 独立复审员）、实时动态流、点击队员看个人工作日志抽屉、交付/产出文件/过程档案三标签、HTML/图片/文本/音视频预览、历史快照切换、验收/返修/停止/重跑/归档。
- **实时观测**：主代理事件来自 DSH `--json` 投影；子代理通过只读解析 DSH Session 日志（多帧 zstd）翻译成界面事件（best-effort）。
- **CLI**（`bin/hub.mjs`）：`check / list / new / run / revise / accept / status / show / history / archive`。
- **协议与留痕**：`brief.md / 00-spec.md / 10-impl.md / 20-review.md / 90-decision.md / final.md`、`status.json`、`events.jsonl`、原始 `logs/*.ndjson`、`history/<时间>-<阶段>/` 快照、每任务 `.lock`；归档只移动到 `jobs/_archive/`。
- **Mock 引擎**（`ALAN_ENGINE=mock`）：离线跑通全流程与界面演示，始终标注 Mock。
- **测试**：`tests/hub.test.mjs` 11 个用例全部离线，覆盖 team/quick/full（含 FAIL→自动返修→PASS、达上限转人工）、返修续会话、并发锁、归档不删除、判定行首解析、日志折叠等。
- **文档**：中文 README、AGENTS.md（协议）、SECURITY.md、配置示例。

### 已知限制

- Windows 优先；子代理日志观测依赖 DSH 当前 Session v4 格式；运行中不支持插话。
