[简体中文](README.md) | English

# alan-workbench

> **💡 A quick note: why "Alan Workbench"?**
> **Alan (阿蓝, literally "Blue")** is the name of the AI agent behind this project. She isn't a faceless script: her personality and working habits grew out of real tasks, mistakes, and corrections over time. She *is* the lead agent of this workbench — you give her one sentence, and she reads it, breaks it down, assigns native DSH subagents, tracks their progress, runs the review, and hands the result back to you. The workbench is named after her because what works here isn't an anonymous pipeline: it's an AI team captain with a name, a memory, and a team.

> Tell 阿蓝 (Alan) what you want in one sentence. She breaks it down, **spawns native DSH subagents** as a small team, keeps everyone in their lane through file handoffs, independently audits the result — and hands you something that actually works. Comes with a local visual UI that non-technical users can drive.

![Home](docs/screenshot-home-en.png)

This is the AI-native sequel to [collab-workbench](https://github.com/Lenben7/collab-workbench): the same **file handoff · state machine · full audit trail · history snapshots · per-job file lock · local-only UI** ideas, but instead of three separate CLIs trading files, **one DSH lead agent (Alan) commands a team of subagents it spawns with DSH's native `subagent` tool.**

## What it looks like

| Home: one sentence + three modes | Job page: the team, live feed and deliverables |
|---|---|
| ![Home](docs/screenshot-home-en.png) | ![Team collaboration](docs/screenshot-team-en.png) |

The job page keeps **process** and **result** side by side:

- **Team**: one card for Alan (the lead) plus one for every subagent (researcher / designer / builder / reviewer / auditor …). Each card shows what that agent is doing right now; click it to open the agent's own work log drawer.
- **Live feed**: who was delegated what, which files are being written, and each review verdict (PASS/FAIL).
- **Deliverables**: Alan's final hand-off note in Markdown.
- **Files**: the real artifacts in the project folder. HTML files preview directly in an iframe (small games/tools are playable on the spot), images/text/audio/video preview too, and one button opens the folder in Explorer.
- **Process archive**: `00-spec.md`, `10-impl.md`, `20-review.md`, `90-decision.md`, revision feedback and history snapshots — all visible and traceable.
- Top-right actions: Stop while running; Accept / Ask for changes after delivery; Rerun after a failure; Archive only moves a job out of the list and never deletes files.
- **Bilingual UI**: a `中文 / EN` switch sits under the sidebar (in the top bar on mobile). Your choice is remembered, or append `&lang=en` to the URL to force a language for that visit. Interface chrome, states, buttons and hints switch; AI output and process documents keep their original language. Security notes are available in [English](SECURITY.en.md) and [Chinese](SECURITY.md).

## What you get

- **Zero-prompting UI**: type what you want, pick a mode, click start.
- **Three modes**
  - ⚡ `quick` — Alan does it solo; small things, fast.
  - 👥 `team` (default) — Alan writes a spec & ownership table, spawns ≥2 working subagents plus a reviewer, they build, review, and fix before delivery.
  - 🛡 `full` — team mode **plus** a separate read-only auditor started by the workbench with no shared context. On `FAIL`, the workbench resumes the same lead session (`--session-id`) with the audit findings; up to 2 automatic revision rounds by default, then it asks the human.
- **Live team view**: one card per agent (researcher / designer / builder / reviewer / auditor …) with current activity. Click a card to read that agent's own working log.
- **Live activity feed**: delegation, tool calls, subagent thinking/text, review verdicts — translated from DSH's `--json` projection (lead) and each child's Session log (best-effort, read-only zstd frames).
- **Deliverables**: Markdown final answer, file list, in-browser preview for HTML/images/text/audio/video, history snapshots, and all handoff docs (`00-spec`, `10-impl`, `20-review`, `90-decision`).
- **Human in the loop**: accept, ask for a revision in plain words (resumed on the same session), stop, rerun, archive (move-only, never delete).
- **Honest mock mode**: `ALAN_ENGINE=mock` exercises the whole flow and UI without calling a model; mock jobs are always labelled as mock.

### A real end-to-end run

![Delivered single-file Pomodoro timer](docs/screenshot-pomodoro.png)

On 2026-12-18 a one-sentence `team` request (a dark, offline, single-file 25/5 Pomodoro timer with start/pause/reset) was run for real on DSH. The lead wrote a detailed spec and spawned `designer`, `builder`, `tester` and `reviewer` through native `subagent` calls; the UI streamed their work live. The account ran out of balance mid-run, so the hub recorded an honest `failed` (QUOTA). After topping up on 12-19, `hub revise` sent wrap-up instructions back into the **same DSH session**: the lead kept the finished 32KB `index.html`, added Node static/logic verification, had the reviewer produce a final `判定: PASS` report, and the job reached `reviewed`. The maintainer side then verified the page in real headless Edge via CDP (13/13: countdown, pause/freeze, resume, reset, break 05:00, progress ring, zero external resources, zero console errors, zero external requests) and accepted it.

## Quick start

Requirements: Windows (tested), Node.js 24, DeepSeek Harness desktop installed, `DEEPSEEK_API_KEY`.

1. Provide the key: set a Windows user environment variable `DEEPSEEK_API_KEY`, or create a git-ignored `.env` with `DEEPSEEK_API_KEY=sk-...` in the app folder. The key is never written to job files, logs, events or the UI.
2. Double-click `bin\studio.cmd` (or run `node bin\studio.mjs`). A browser opens `http://127.0.0.1:<port>/?token=<random>`.
3. Type your request, choose a mode, click **交给阿蓝**. Output goes to `workspace\<job-id>\` unless you specify an existing folder under Advanced options.

Self-check: `node bin\hub.mjs check`.

CLI: `check | list | new | run | revise | accept | status | show | history | archive` — see `README.md` (Chinese) for the full reference.

## How it works

- Lead: one `dsh --profile headless --json` process per run, `cwd` = project dir, `--add-dir` = job dir only, `--permission-mode workspace-write`, approval `never`.
- Subagents: spawned by the lead through the native `subagent` tool inside the same DSH process; each gets its own Session and log.
- Auditor (`full`): a fresh `--permission-mode read-only` headless process; its answer is saved as `20-review.md`; a leading `判定: PASS/FAIL` line is parsed strictly.
- Audit trail: `jobs/<id>/events.jsonl` (normalized feed), `logs/*.ndjson` (raw DSH streams), `history/<time>-<stage>/` snapshots, `90-decision.md`, `status.json`.
- The UI polls these files through a token-protected API; refreshing or closing the browser never stops a running job. Closing the studio console stops the jobs it launched.

## Tests

```powershell
npm test
```

Fully offline (mock engine, isolated temp root): 11 tests covering verdict parsing, job creation, team flow, quick flow, full flow FAIL→auto-revise→PASS, audit-limit escalation, FAIL acceptance policy, human revision on the same session, concurrency lock and archive-move-only. The UI was also driven end-to-end through headless Edge + CDP: Chinese UI 17/17 checks; bilingual UI 25/25 (default Chinese, switch to EN across home / job page / team cards / live feed / files / archive / drawer / buttons, persistence across reload, `&lang=zh|en`, preserving typed input, same event count after switching, zero JS exceptions).

## Caveats

- Windows-first; other platforms untested.
- Child-log observation depends on DSH's current Session v4 zstd format; if it changes, the UI degrades to lead-only events plus files on disk — execution is unaffected.
- `workspace-write` is a sandbox boundary, not a guarantee against a determined program run by the AI; don't point it at sensitive/production folders without backups.
- Subagents share the lead's sandbox mode; the separate auditor in `full` mode is the hard read-only second pair of eyes.

MIT © 2026 Lenben7. See `AGENTS.md` (protocol), [SECURITY.en.md](SECURITY.en.md) / [SECURITY.md](SECURITY.md) (Chinese), `CHANGELOG.md`.
