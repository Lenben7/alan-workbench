[简体中文](SECURITY.md) | English

# Security notes

Alan Workbench starts AI agents on your computer to read and write files and run commands. It tries to keep the boundaries small, but it is **not a hard sandbox** — use it only within limits you are comfortable with.

## 1. Keys

- The key is read only from the environment variable `DEEPSEEK_API_KEY` (or the variable name configured via `apiKeyEnv` in `workbench.config.json`). Lookup order: the launching process environment → a `.env` file in the workbench folder → the Windows user-level environment variable (read-only registry query of `HKCU\Environment`).
- The key is passed only to the environment of `dsh` subprocesses launched by the workbench. It is never written to `status.json`, the event stream, logs, the UI, or any job archive.
- The workbench does not read or modify DSH's own account credential store (`~/.dsh/.credentials.yaml`, etc.). It runs headless agents with an API key only.
- `.env`, `workbench.config.json`, `.studio.json`, `jobs/`, and `workspace/` are all listed in `.gitignore`. Run `git status` once more before committing.

## 2. Local UI

- `bin/studio.mjs` listens only on `127.0.0.1`; it is not exposed to the network.
- Each launch generates a random 24-byte access token. API calls require the `x-alan-token` header (or `?token=`), and raw artifact routes carry the token in the path (`/raw/<job>/<token>/<relative-path>`) so relative assets load correctly inside the preview iframe. That also means **do not share a tokenized URL with others or post it publicly**.
- `.studio.json` stores only the port, token and pid so a double-click can reuse an instance that is already running; it is removed on exit. Do not commit it.
- HTML artifacts are previewed in an iframe with `sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock"` and **without** `allow-same-origin`: scripts in the preview cannot read the workbench token or page context. Some pages that rely on localStorage or other browser storage may be limited in this preview sandbox; use **Open in new tab** to run them in a real browser (at that point it is a local artifact you trust).
- The UI loads no external CDN, fonts or scripts. The avatar `assets/alan-avatar.png` is a local file.
- Do not leave the workbench running unattended on a shared machine. Closing the console window (or Ctrl+C) stops the running tasks that instance launched.

## 3. What the AI is allowed to do

- Every DSH call uses `--approval-policy never`: nobody is clicking Approve next to each action, so **actions allowed by the sandbox rules run immediately**, and anything outside the rules simply fails.
- Writable stages (lead / subagents / revisions) use `--permission-mode workspace-write`:
  - the working directory is the task's `project` folder;
  - the only extra `--add-dir` grant is that task's archive folder `jobs/<id>/`.
- The independent auditor (Full mode) uses `--permission-mode read-only` and cannot write any file; the workbench saves its final reply as `20-review.md`.
- Subagents are spawned by the lead with DSH's native `subagent` tool and inherit the lead's sandbox mode. There is no per-subagent read-only switch: a reviewer's "read-only" role is enforced by protocol and prompts. The independent auditor in Full mode is the real hard read-only second gate.
- If `project` points at an existing important repository, the AI has write access to that folder. Commit or back it up before starting. The workbench does not manage version control beyond leaving `.git` alone, and it will not roll back for you. Letting the workbench create a fresh `workspace/<id>/` folder is the safest default.

**Not absolutely secure**: `workspace-write` limits where files can be written, but it does not limit what a program the AI runs can do, nor does it stop allowed commands from reaching the network or reading readable files. Keep sensitive folders, production systems and real account credentials out of task directories.

## 4. File locks, concurrency and stopping

- Only one `hub run/revise` process may work on a job at a time (`jobs/<id>/.lock` stores pid, stage and start time); different jobs can run in parallel.
- To stop a running job, click **Stop** in the UI or close the studio console window. On Windows the workbench terminates the job's process tree with `taskkill /T /F`. Locks expire automatically when their pid is no longer alive (and after a 6-hour timeout).
- A forced stop gives the AI no chance to wrap up: the workbench records the state as `cancelled`, files and logs already written are kept, and the job can be rerun later.
- `archive` only moves a job to `jobs/_archive/`; it never deletes. Clean up workspaces/archives manually after checking them yourself.

## 5. Known limits

- Live subagent observation (`engine/sessions.mjs`) parses DSH Session logs (multi-frame zstd) read-only. It is best-effort: a format change or an unfinished log only means fewer subagent updates are shown — execution is unaffected. The lead's NDJSON event stream and files on disk are authoritative.
- The subagents may all run on the same model and share blind spots. The read-only independent auditor in Full mode has no execution context, which makes it an extra check — not an infallible one. Look at important results yourself.
- The Mock engine calls no model; its artifacts are only a demo page, and states/UI are always labelled as Mock.
- Only the Windows launch/termination paths (`taskkill`, registry key lookup) are tested. Linux/macOS should work in theory but are unverified.
