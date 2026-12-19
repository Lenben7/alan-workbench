/**
 * 子代理实时观测（best-effort）。
 *
 * DSH 的 headless JSON 流只投影「主代理」自己的事件；原生子代理在同一个 DSH 进程里
 * 各自有独立 Session 日志（$DSH_HOME/sessions/<工作区>/<子会话id>/session.v4.jsonl.zstd）。
 * 这里按只读方式轮询新出现的子会话日志，把它们的思考 / 工具调用 / 文本解析出来，
 * 好让界面上的「小队」能看到每个子代理正在干什么。
 *
 * 这是对 DSH 持久化格式的软依赖：日志缺失、格式变化、解码失败都只会让观测变少，
 * 绝不影响任务本身执行（主代理的 JSON 流和落盘产物才是权威）。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** 解码一个由多个 zstd frame 追加而成的日志文件（Node 的 zstdDecompressSync 只解第一帧）。 */
export function decodeZstdFrames(buf) {
  if (!buf || !buf.length) return '';
  if (typeof zlib.zstdDecompressSync !== 'function') return '';
  let out = '';
  let at = 0;
  const starts = [];
  while ((at = buf.indexOf(ZSTD_MAGIC, at)) !== -1) { starts.push(at); at += 4; }
  if (!starts.length) return '';
  for (const start of starts) {
    try { out += zlib.zstdDecompressSync(buf.subarray(start)).toString('utf8'); } catch { /* 未写完的最后一帧或伪魔数，下次再试 */ }
  }
  return out;
}

function parseRawArgs(raw) {
  if (raw == null) return {};
  if (typeof raw === 'object') return raw;
  if (raw === '') return {};
  try { return JSON.parse(raw); } catch { return String(raw); }
}

function joinText(content) {
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
}

/** 把子会话原始事件行折叠成界面用的事件。 */
export function normalizeChildEvents(rawLines) {
  const out = [];
  for (const line of rawLines) {
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!ev || typeof ev !== 'object') continue;
    const d = ev.data || {};
    switch (ev.type) {
      case 'subagent/descriptor':
        if (d.label) out.push({ type: 'descriptor', label: String(d.label) });
        break;
      case 'turn/start':
        out.push({ type: 'turn_start', turn: d.turn });
        break;
      case 'assistant/message': {
        const content = d.message?.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (!block || typeof block !== 'object') continue;
            if (block.type === 'reasoning' && block.text) out.push({ type: 'thinking', text: String(block.text) });
            else if (block.type === 'text' && block.text) out.push({ type: 'text', text: String(block.text) });
            else if (block.type === 'tool-call') out.push({ type: 'tool_call', callId: block.id, tool: block.name, input: parseRawArgs(block.arguments) });
          }
        }
        if (d.usage) out.push({ type: 'usage', usage: d.usage });
        break;
      }
      case 'tool/result': {
        if (ev.surfaceOp && ev.surfaceOp !== 'append') break;
        const msg = d.message || {};
        out.push({ type: 'tool_result', callId: msg.toolCallId, status: msg.isError === true ? 'error' : 'completed', result: joinText(msg.content) });
        break;
      }
      case 'turn/end':
        out.push({ type: 'turn_end', reason: d.reason || null });
        break;
      default:
        break;
    }
  }
  return out;
}

/**
 * @param {object} opts
 * @param {string} opts.dshHome
 * @param {() => string|null} opts.getLeadSessionId
 * @param {number} [opts.startedAt]
 * @param {number} [opts.intervalMs]
 * @param {(ev:object)=>void} opts.onChildEvent  ev 里带 sessionId
 * @param {(child:object)=>void} [opts.onChildUpdate]
 */
export function createSessionWatcher(opts) {
  const sessionsRoot = path.join(opts.dshHome || '', 'sessions');
  const intervalMs = opts.intervalMs || 600;
  const startedAt = opts.startedAt || Date.now();
  const knownDirs = new Set();
  const children = new Map(); // sessionId -> { sessionId, dir, file, processed, label, createdAt, status, raw }
  let stopped = false;
  let timer = null;
  let polling = false;

  const scanKnown = () => {
    try {
      if (!fs.existsSync(sessionsRoot)) return;
      for (const ws of fs.readdirSync(sessionsRoot)) {
        const wsDir = path.join(sessionsRoot, ws);
        try {
          for (const name of fs.readdirSync(wsDir)) knownDirs.add(ws + '/' + name);
        } catch { /* 忽略 */ }
      }
    } catch { /* 忽略 */ }
  };
  scanKnown();

  function sessionFile(dir) {
    let names;
    try { names = fs.readdirSync(dir); } catch { return null; }
    const hit = names.find((n) => /^session\.v\d+\.jsonl\.zstd$/.test(n)) || names.find((n) => /^session\.v\d+\.jsonl$/.test(n));
    return hit ? path.join(dir, hit) : null;
  }

  function readAllLines(file) {
    let buf;
    try { buf = fs.readFileSync(file); } catch { return []; }
    let text;
    if (file.endsWith('.zstd')) text = decodeZstdFrames(buf);
    else text = buf.toString('utf8');
    return text.split(/\r?\n/).filter((l) => l.trim());
  }

  function discover() {
    let workspaces;
    try { workspaces = fs.readdirSync(sessionsRoot); } catch { return; }
    for (const ws of workspaces) {
      const wsDir = path.join(sessionsRoot, ws);
      let names;
      try { names = fs.readdirSync(wsDir); } catch { continue; }
      for (const name of names) {
        const key = ws + '/' + name;
        if (knownDirs.has(key)) continue;
        knownDirs.add(key);
        const dir = path.join(wsDir, name);
        let st; try { st = fs.statSync(dir); } catch { continue; }
        if (!st.isDirectory()) continue;
        if (st.mtimeMs < startedAt - 10000) continue; // 旧会话，不是这次派出来的
        const file = sessionFile(dir);
        if (!file) continue;
        // 只读第一帧拿 header（session 头）
        let header = null;
        try {
          if (file.endsWith('.zstd')) {
            const buf = fs.readFileSync(file);
            const first = zlib.zstdDecompressSync(buf.subarray(buf.indexOf(ZSTD_MAGIC))).toString('utf8');
            header = JSON.parse(first.split(/\r?\n/).find((l) => l.trim().startsWith('{')));
          } else {
            const first = fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.trim().startsWith('{'));
            header = JSON.parse(first);
          }
        } catch { knownDirs.delete(key); continue; } // 可能还没写完，下次再认
        if (!header || header.type !== 'session') continue;
        const leadId = opts.getLeadSessionId?.();
        if (!leadId || header.parentSession !== leadId) continue;
        const child = { sessionId: header.id || name, dir, file, processed: 0, label: '', createdAt: header.createdAt || st.birthtimeMs || Date.now(), status: 'running', header };
        children.set(child.sessionId, child);
        try { opts.onChildUpdate?.(snapshotOf(child)); } catch { /* 忽略 */ }
      }
    }
  }

  function snapshotOf(child) {
    return { sessionId: child.sessionId, label: child.label, status: child.status, createdAt: child.createdAt };
  }

  function readChild(child) {
    const lines = readAllLines(child.file);
    if (child.processed >= lines.length) return;
    const fresh = lines.slice(child.processed);
    child.processed = lines.length;
    const norm = normalizeChildEvents(fresh);
    let changed = false;
    for (const ev of norm) {
      if (ev.type === 'descriptor') {
        if (ev.label && ev.label !== child.label) { child.label = ev.label; changed = true; }
        continue;
      }
      if (ev.type === 'turn_start') { if (child.status !== 'running') { child.status = 'running'; changed = true; } }
      if (ev.type === 'turn_end') {
        const kind = ev.reason?.kind || 'completed';
        child.status = kind === 'completed' ? 'done' : 'failed';
        changed = true;
      }
      try { opts.onChildEvent?.({ ...ev, sessionId: child.sessionId }); } catch { /* 忽略 */ }
    }
    if (changed) { try { opts.onChildUpdate?.(snapshotOf(child)); } catch { /* 忽略 */ } }
  }

  function poll() {
    if (stopped || polling) return;
    polling = true;
    try {
      discover();
      for (const child of children.values()) readChild(child);
    } catch { /* 观测失败不影响主流程 */ }
    polling = false;
  }

  timer = setInterval(poll, intervalMs);
  if (timer.unref) timer.unref();

  return {
    poll,
    stop() { stopped = true; if (timer) clearInterval(timer); timer = null; },
    children() { return [...children.values()].map(snapshotOf); },
  };
}
