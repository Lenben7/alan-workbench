# 阿蓝工作台 · 协作协议（给 AI 与维护者）

> 这份文件是阿蓝（主代理）和她的子代理们的工作契约。collab-workbench 用三个不同的 AI 通过文件交接；
> 阿蓝工作台保留同一套「文件交接、状态机、全程留痕」的思路，但执行方换成**一个主代理 + 它通过 DSH 原生 `subagent` 工具下发的子代理小队**。

## 1. 角色

| 角色 | 谁 | 能写什么 | 产出 |
|---|---|---|---|
| 用户 | 人 | 提需求、验收、提返修意见 | `brief.md`、`feedback.md`、裁决里的 accept |
| 主代理（阿蓝 / lead） | 一个 `dsh --profile headless` 进程（DSH agent） | 项目目录、任务档案里的规格/交付说明/审查整理 | `00-spec.md`、`10-impl.md`、`final.md`（工作台保存最终回复） |
| 子代理（subagents） | 主代理用 DSH 原生 `subagent` 工具派出的独立 agent，各有自己的 Session 日志 | 按主代理在规格里划定的边界写文件；汇报写回主代理或各自的报告 | 产物文件；reviewer 写 `20-review.md`（或把报告交回主代理整理） |
| 独立复审员（auditor） | 精工模式下工作台另起的一个**只读** headless 进程，和主代理无共享上下文 | 不能写任何文件；只输出审查报告，由工作台保存 | `20-review.md` |
| 工作台（hub / studio） | `bin/hub.mjs`、`bin/studio.mjs` | `status.json`、`events.jsonl`、`history/`、`90-decision.md`；主代理回复写入 `final.md` | 界面与审计 |

## 2. 任务档案 `jobs/<id>/`

| 文件 | 谁写 | 内容 |
|---|---|---|
| `brief.md` | 工作台 | 用户原话 + 任务元信息。**不要改**（保持需求原貌） |
| `feedback.md` | 工作台 | 用户验收后的返修意见（如果有） |
| `00-spec.md` | 主代理（team/full） | 目标、交付物绝对路径、可验证的验收标准、明确不做的事、假设、分工表（子代理 name → 职责 → 可写范围） |
| `10-impl.md` | 主代理 | 交付了哪些文件（绝对路径）、怎么验证的+结果、分工完成情况、已知限制/未验证项 |
| `20-review.md` | reviewer 子代理 / 独立复审员 | 第一行必须是 `判定: PASS` 或 `判定: FAIL`；逐条验收 + 问题清单 + 未验证项 |
| `final.md` | 工作台 | 主代理的最终回复（面向零基础用户的交付说明，Markdown） |
| `90-decision.md` | 工作台 / 用户 | 接受、打回、放弃的裁决记录（`appendDecision` 追加写入） |
| `status.json` | 工作台 | 状态机、负责人、模式、工作目录、sessionId、verdict、team、用量等 |
| `events.jsonl` | 工作台 | 界面用的归一化事件流（每轮重写；含子代理日志翻译） |
| `logs/*.ndjson` | 工作台 | 每次 DSH 调用的原始 JSON 事件流（审计用） |
| `history/<时间>-<阶段>/` | 工作台 | 每个阶段结束后当时全部 `.md` + `status.json` 的快照 |
| `.lock` | 工作台 | 同一任务同时只能有一个进程在跑；不同任务可以并行 |

产物写到 `status.json` 的 `project` 目录：
- 不指定目录时默认 `workspace/<id>/`；
- 指定已有项目目录时，主代理只能改项目目录和任务档案目录里的文件，不得删除用户已有文件。

## 3. 状态机

```
draft ──▶ impl ──▶ reviewed ──▶ accepted
            │  ▲        │
            ▼  │        │ revise（用户返修）
          review       （精工模式独立复审）
            │ FAIL ──▶ impl（自动返修，最多 audit.maxRounds 轮）
            ▼ PASS
         reviewed
任意运行状态 ──▶ failed / cancelled；failed / cancelled 可重新开跑
```

- `draft` 草稿 → `impl` 阿蓝与小队工作中 →（仅 full）`review` 独立复审中 → `reviewed` 待用户验收 → `accepted` 已交付。
- 协作/闪电模式直接到 `reviewed`；`verdict` 从 `20-review.md` 行首解析（没有就是 null）。
- `90-decision.md` 由工作台在用户点「收下交付」或自动返修时追加；审查 FAIL 时用户想收下**必须写理由**。
- 归档只是移到 `jobs/_archive/`，不删除。

## 4. 三条铁律

1. **只写自己那一列**：主代理写规格/交付说明，子代理只改分给自己的产物边界，reviewer 只读产物，独立复审员只输出报告。reviewer 发现的问题写给对应的人去改，不要自己顺手修。
2. **交接必须自包含**：子代理看不到主代理和用户的聊天记录。下发给它的 prompt 必须写清：角色、要读的文件绝对路径、子任务、可写范围、必须产出的文件、验收要点。规格没写清的地方写进「假设」，不要停下来反问用户。
3. **不放任何密钥**；不删用户文件；不修改工作台自身、其它任务档案或无关目录。产物必须真实落盘、验证过；没验证的写进「未验证」。

## 5. 主代理（阿蓝）怎么做

- **闪电 quick**：单兵直做，不调用 `subagent`/`subagent_fork`/`workflow`；小任务快而稳，写 `10-impl.md` 和最终交付说明即可。
- **协作 team**：先读 `brief.md` 和本协议 → 写 `00-spec.md`（含分工）→ 用 `subagent` 工具派至少 2 个真正干活的子代理（可并行的同一步发起）+ 1 个只读 reviewer → 收到完成通知后整合、审查、返工（最多 2 轮）→ 写 `10-impl.md`、确保 `20-review.md` 是最新 → 最终回复给用户的交付说明。
- **精工 full**：与协作相同地组队交付，工作台还会再派只读独立复审员。FAIL 时工作台会自动把复审意见发回同一条 DSH 会话（`--session-id`），阿蓝逐条修完后再复审，直到 PASS 或达上限（默认 2 轮）转人工。
- 子代理 `name` 只用小写字母、数字、连字符；常见：`researcher`、`designer`、`builder-a`、`builder-b`、`writer`、`tester`、`reviewer`。界面会按名字/描述显示成「调研员 / 设计师 / 工程实现 / 审查员…」。
- 用 `list_agents` 看队员、`send_message` 补要求或发返修；收到完成通知再继续，不要空转轮询。

## 6. 审查报告格式

```
判定: PASS    （或 判定: FAIL）

## 逐条验收
- [过/不过] 标准：证据（文件路径 / 关键行 / 命令输出摘要）

## 问题清单
- [阻断/建议] 文件：问题 → 改法

## 未验证项
- 没能验证的写在这里并说明原因；没有就写「无」
```

- 工作台解析判定只认**行首**的 `判定: PASS/FAIL`，正文里提一嘴不算。
- FAIL 至少需要一条 `[阻断]`；PASS 需要每条验收标准都有证据通过且无阻断。
- 站在零基础用户角度：能打开、能玩/能用、不报错才算过。

## 7. 代码结构（维护者看）

```
bin/hub.mjs        命令行：check/list/new/run/revise/accept/show/history/archive
bin/studio.mjs     本地 HTTP 服务（127.0.0.1 + 随机令牌）：界面 API、原文件/预览服务、拉起 hub 子进程
bin/ui.html        单文件界面（原生 JS/CSS，无外部依赖，无 CDN）
engine/protocol.mjs 共享协议：目录、状态、解析判定、锁、快照、交付物枚举
engine/dsh.mjs     DSH headless 启动器：定位 DSH、读 Key、拼参数、解析 --json 事件流、超时/取消
engine/prompts.mjs 主代理 / 独立复审员的提示词
engine/sessions.mjs 子代理实时观测：只读解析 DSH 的 Session 日志（best-effort）
engine/mock.mjs    Mock 引擎：离线测试/演示用，状态带 mock 标记，不冒充真实产出
engine/runner.mjs  运行器：编排流程、团队花名册、事件归一化、状态与快照落盘
tests/             node --test 测试（全部离线，使用 Mock 引擎）
```

### 对 DSH 的依赖面

- 启动：`<DSH Electron exe>` + `ELECTRON_RUN_AS_NODE=1 --expose-internals <dsh-desktop-host/lib/cli.js> --profile headless --patch engine/dsh.patch.yml --permission-mode … --approval-policy never [--add-dir jobDir] [--session-id …] --json <prompt>`。
- 主代理的 NDJSON 事件：`session/status/thinking/text/tool_call/tool_result/final`（字段见 DSH `dsh-headless` 的 json-stream 投影）。我们只依赖这个公开投影；`tool_result` 本身不带工具名，用 `callId` 对回 `tool_call`。
- 子代理日志观测是额外增强：读 `$DSH_HOME/sessions/*/<sessionId>/session.v4.jsonl.zstd`（按 zstd 帧逐个解码），按 `parentSession === 主会话 id` 认领子会话。日志格式变了只会少一些子代理动态，不影响执行与交付。
- 凭据：只用环境变量 / `.env` / Windows 用户环境变量里的 `DEEPSEEK_API_KEY`，不读取、不写入 DSH 的账号凭据库。

## 8. 对安全与诚实的约定

- 工作台不自动删除任何任务或产物；归档是移动。
- 状态里的 `error` 永远写真实原因；没验证的事不写成已验证；Mock 产出永远带 Mock 标记。
- 详见 `SECURITY.md`。
