/**
 * DSH（DeepSeek Harness）无头执行器。
 *
 * 每个「阿蓝」或「独立复审员」都是一个独立的 `dsh --profile headless --json` 进程：
 *  - 用 --json 拿到一行一个 JSON 的事件流（session / status / thinking / text / tool_call / tool_result / final）；
 *  - 用 --permission-mode 控制可写/只读；--add-dir 只额外放开任务档案目录；
 *  - 子代理由主代理通过 DSH 原生 subagent 工具在同一进程里派发，不需要我们再起进程。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, loadConfig } from './protocol.mjs';

export function locateDsh(config = loadConfig()) {
  const env = process.env;
  const exeCandidates = [
    env.DSH_EXE,
    config.dshExe,
    config.dshRoot ? path.join(config.dshRoot, 'DeepSeek Harness.exe') : '',
    env.DSH_NODE_EXECUTABLE && /\.exe$/i.test(env.DSH_NODE_EXECUTABLE) ? env.DSH_NODE_EXECUTABLE : '',
    env.DSH_ROOT ? path.join(env.DSH_ROOT, 'DeepSeek Harness.exe') : '',
    'C:\\Work\\AIWorkStation\\DSH\\DeepSeek Harness.exe',
    'C:\\DSH\\DeepSeek Harness.exe',
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe') : '',
  ].filter(Boolean);

  let exe = '';
  for (const c of exeCandidates) {
    try { if (fs.existsSync(c) && fs.statSync(c).isFile()) { exe = c; break; } } catch { /* 下一个 */ }
  }
  if (!exe) return { ok: false, exe: '', cliJs: '', reason: '找不到 DeepSeek Harness（DSH）可执行文件。请安装 DSH，或在 workbench.config.json 里配置 dshExe。' };

  const cliCandidates = [
    env.DSH_CLI_JS,
    config.dshCliJs,
    path.join(path.dirname(exe), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'),
    env.DSH_INSTALL_DIR ? path.resolve(env.DSH_INSTALL_DIR, '..', 'dsh-desktop-host', 'lib', 'cli.js') : '',
    env.DSH_INSTALL_DIR ? path.join(env.DSH_INSTALL_DIR, 'lib', 'bin.js') : '',
  ].filter(Boolean);
  const cliJs = cliCandidates.find((c) => { try { return fs.existsSync(c); } catch { return false; } }) || cliCandidates[0] || '';
  return { ok: Boolean(exe && cliJs), exe, cliJs, reason: exe && cliJs ? '' : '找到了 DSH 可执行文件，但没找到 CLI 入口（可在配置里填 dshCliJs）。' };
}

function parseDotEnv(file) {
  const out = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      out[m[1]] = v;
    }
  } catch { /* 没有 .env 就算了 */ }
  return out;
}

/**
 * 找 API Key。顺序：启动环境变量 → 工作台目录 .env → Windows 用户级环境变量（注册表）。
 * 只返回来源和值给子进程 env 用；任何日志、界面、状态文件都不落密钥。
 */
export function readApiKey(config = loadConfig()) {
  const envName = config.apiKeyEnv || 'DEEPSEEK_API_KEY';
  if (process.env[envName]) return { key: process.env[envName], source: '环境变量' };
  const dotenv = parseDotEnv(path.join(ROOT, '.env'));
  if (dotenv[envName]) return { key: dotenv[envName], source: '.env 文件' };
  if (process.platform === 'win32') {
    try {
      const r = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', envName], { encoding: 'utf8', windowsHide: true });
      const m = String(r.stdout || '').match(new RegExp(`${envName}\\s+REG_(?:EXPAND_)?SZ\\s+([^\\r\\n]+)`, 'i'));
      if (m && m[1].trim()) return { key: m[1].trim(), source: 'Windows 用户环境变量' };
    } catch { /* 忽略 */ }
  }
  return { key: '', source: null };
}

export function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      try { process.kill(-pid, 'SIGTERM'); } catch { process.kill(pid, 'SIGTERM'); }
    }
  } catch { /* 进程可能已经退出 */ }
}

function cleanStderr(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('[llm-deepseek-api-key] model listing'))
    .join('\n');
}

/**
 * 启动一个 headless DSH 任务。
 * @returns {{promise: Promise<object>, kill: () => void, pid: number|undefined}}
 */
export function startHeadless(opts) {
  const config = opts.config || loadConfig();
  const d = locateDsh(config);
  if (!d.ok) {
    return { promise: Promise.resolve({ ok: false, error: d.reason, code: -1, stderr: '' }), kill() {}, pid: undefined };
  }
  const keyInfo = readApiKey(config);
  if (!keyInfo.key) {
    const name = config.apiKeyEnv || 'DEEPSEEK_API_KEY';
    return { promise: Promise.resolve({ ok: false, error: `缺少 ${name}。在「设置用户环境变量」里配好它（或写到工作台目录的 .env 文件）后重新打开工作台。`, code: -1, stderr: '' }), kill() {}, pid: undefined };
  }
  const mode = opts.mode || 'workspace-write';
  const envName = config.apiKeyEnv || 'DEEPSEEK_API_KEY';
  const args = [
    '--expose-internals', d.cliJs,
    '--profile', config.profile || 'headless',
    '--patch', path.join(ROOT, 'engine', 'dsh.patch.yml'),
    '--permission-mode', mode,
    '--approval-policy', 'never',
  ];
  for (const dir of opts.addDirs || []) { if (dir) args.push('--add-dir', path.resolve(dir)); }
  if (opts.resumeSessionId) args.push('--session-id', opts.resumeSessionId);
  args.push('--json', opts.prompt || '');

  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', [envName]: keyInfo.key };
  const startedAt = Date.now();
  let child;
  try {
    child = spawn(d.exe, args, { cwd: opts.cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    return { promise: Promise.resolve({ ok: false, error: `启动 DSH 失败：${err.message}`, code: -1, stderr: '' }), kill() {}, pid: undefined };
  }

  let stderr = '';
  let stdoutBuf = '';
  let lineBuf = '';
  let sessionId = null;
  let finalEvent = null;
  let timedOut = false;
  let cancelled = false;
  let settled = false;
  let timer = null;

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('{')) { stdoutBuf += trimmed + '\n'; return; }
    let ev;
    try { ev = JSON.parse(trimmed); } catch { return; }
    if (ev.type === 'session' && ev.sessionId) sessionId = ev.sessionId;
    if (ev.type === 'final') finalEvent = ev;
    try { opts.onEvent?.(ev, trimmed); } catch (err) { opts.onHandlerError?.(err); }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    lineBuf += chunk;
    let idx;
    while ((idx = lineBuf.indexOf('\n')) !== -1) {
      const line = lineBuf.slice(0, idx).replace(/\r$/, '');
      lineBuf = lineBuf.slice(idx + 1);
      handleLine(line);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    if (stderr.length > 30000) stderr = stderr.slice(-20000);
    opts.onStderr?.(chunk);
  });

  const kill = () => {
    if (settled) return;
    cancelled = true;
    killTree(child.pid);
  };

  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 0;
  if (timeoutMs) {
    timer = setTimeout(() => { if (!settled) { timedOut = true; killTree(child.pid); } }, timeoutMs);
  }

  const promise = new Promise((resolve) => {
    const finish = (code, signal, spawnError) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (lineBuf.trim()) { handleLine(lineBuf); lineBuf = ''; }
      const durationMs = Date.now() - startedAt;
      const cleanErr = cleanStderr(stderr);
      const reasonKind = finalEvent?.reason?.kind || null;
      let error = '';
      if (spawnError) error = `启动 DSH 失败：${spawnError.message}`;
      else if (timedOut) error = `执行超时（${Math.round(timeoutMs / 60000)} 分钟），已终止。`;
      else if (cancelled) error = '已手动停止。';
      else if (code !== 0) error = cleanErr.split('\n').slice(-6).join('\n') || `DSH 退出码 ${code}`;
      else if (!finalEvent) error = 'DSH 没有给出最终回复（事件流不完整）。' + (cleanErr ? `\n${cleanErr.split('\n').slice(-4).join('\n')}` : '');
      else if (reasonKind && reasonKind !== 'completed') error = `本轮没有正常完成（${reasonKind}）。` + (cleanErr ? `\n${cleanErr.split('\n').slice(-3).join('\n')}` : '');
      resolve({
        ok: !spawnError && !timedOut && !cancelled && code === 0 && Boolean(finalEvent) && (!reasonKind || reasonKind === 'completed'),
        code: code ?? -1, signal: signal || null, sessionId,
        final: finalEvent || null, text: finalEvent?.text || '',
        reason: finalEvent?.reason || null,
        error, stderr: cleanErr, rawStderr: stderr, cancelled, timedOut, durationMs,
      });
    };
    child.on('error', (err) => finish(-1, null, err));
    child.on('close', (code, signal) => finish(code, signal, null));
  });

  return { promise, kill, pid: child.pid };
}
