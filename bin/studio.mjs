#!/usr/bin/env node
/**
 * 阿蓝工作台 · 本地界面服务（studio）
 * 只监听 127.0.0.1，每次启动生成随机访问令牌；浏览器里的界面全部来自 bin/ui.html。
 * 运行中的任务由独立子进程（bin/hub.mjs run/revise）执行：刷新/关闭页面不会中断任务。
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  ROOT, VERSION, DISPLAY_NAME, loadConfig, listJobs, createJob, readStatus, writeStatus, jobDirOf,
  listJobs as _listJobs, resolveJobRef, readDocs, readSnapshotDoc, listHistory, listDeliverables, safeResolveUnder,
  appendDecision, snapshotHistory, nowIso, parseVerdict, readTextIfExists, isValidJobId, isActive, readLock,
  STATE_LABEL, FLOW_KEYS, jobDirOf as jobDir, readJsonSafe,
} from '../engine/protocol.mjs';
import { locateDsh, readApiKey } from '../engine/dsh.mjs';
import { killTree } from '../engine/dsh.mjs';

const args = process.argv.slice(2);
function flag(name) { return args.includes(`--${name}`); }
function opt(name, fallback = '') { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; }

const config = loadConfig();
const ROOT_UI = path.join(ROOT, 'bin', 'ui.html');
const ASSETS = { '/assets/alan-avatar.png': [path.join(ROOT, 'assets', 'alan-avatar.png'), 'image/png'] };
const STUDIO_FILE = path.join(ROOT, '.studio.json');
const TOKEN = crypto.randomBytes(24).toString('hex');
const PORT = Number(opt('port', process.env.ALAN_STUDIO_PORT || '0')) || 0;
const NO_OPEN = flag('no-open') || process.env.ALAN_NO_BROWSER === '1';
const REUSE = !flag('no-reuse') && !NO_OPEN;
const running = new Map(); // jobId -> { child, cancelling }

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.pdf': 'application/pdf', '.csv': 'text/csv; charset=utf-8', '.py': 'text/plain; charset=utf-8',
};

function json(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
function fail(res, code, message) { json(res, code, { ok: false, error: message }); }

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 1024 * 1024) { reject(new Error('请求体太大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { const s = Buffer.concat(chunks).toString('utf8'); resolve(s ? JSON.parse(s) : {}); } catch { reject(new Error('请求不是合法 JSON')); } });
    req.on('error', reject);
  });
}

function getJobIdOrThrow(id) {
  if (!isValidJobId(id)) throw new Error('非法任务 id');
  if (!fs.existsSync(jobDirOf(id))) throw new Error(`任务不存在：${id}`);
  return id;
}

function tokenOk(req, url) {
  const header = req.headers['x-alan-token'];
  const q = url.searchParams.get('token');
  const a = header || q || '';
  try { return a.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(TOKEN)); } catch { return false; }
}

// ---------------------------------------------------------------- 运行中的 hub 子进程

function startHub(id, mode, feedback = '') {
  if (running.has(id)) throw new Error('这个任务已经在跑了。');
  const hub = path.join(ROOT, 'bin', 'hub.mjs');
  const argv = mode === 'revise' ? [hub, 'revise', id, feedback, '--quiet'] : [hub, 'run', id, '--quiet'];
  const child = spawn(process.execPath, argv, { cwd: ROOT, env: { ...process.env }, stdio: 'ignore', windowsHide: true });
  const item = { child, cancelling: false };
  running.set(id, item);
  child.on('error', (err) => {
    running.delete(id);
    try { if (isActive(readStatus(id))) writeStatus(id, { state: 'failed', owner: '用户', error: `无法启动执行进程：${err.message}`, endedAt: nowIso() }); } catch { /* 忽略 */ }
  });
  child.on('close', (code) => {
    if (running.get(id) === item) running.delete(id);
    if (item.cancelling) return;
    try {
      const s = readStatus(id);
      if (isActive(s) && code !== 0) writeStatus(id, { state: 'failed', owner: '用户', error: `执行进程意外退出（退出码 ${code}）。可查看 jobs\\${id}\\logs 下的原始日志。`, endedAt: nowIso() });
    } catch { /* 任务可能已被归档 */ }
  });
  return item;
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') { spawn('cmd', ['/c', 'start', '', url], { windowsHide: true, detached: true, stdio: 'ignore' }).unref(); }
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* 打不开就让用户手动点链接 */ }
}

// 已有实例就直接复用，别开一堆后台
let server = null;
const existing = REUSE ? readJsonSafe(STUDIO_FILE) : null;
if (existing && existing.port && existing.token) {
  try {
    const r = await fetch(`http://127.0.0.1:${existing.port}/api/health?token=${existing.token}`, { signal: AbortSignal.timeout(1200) });
    if (r.ok) {
      const url = `http://127.0.0.1:${existing.port}/?token=${existing.token}`;
      console.log(`${DISPLAY_NAME} 已经在运行：${url}`);
      if (!NO_OPEN) openBrowser(url);
      process.exit(0);
    }
  } catch { /* 旧实例已失效，继续启动新的 */ }
}

// ---------------------------------------------------------------- API

async function handleApi(req, res, url, pathname) {
  if (!tokenOk(req, url)) return fail(res, 401, '访问令牌不对或已过期。请从工作台启动时打印的地址重新打开。');
  const method = req.method || 'GET';

  if (pathname === '/api/health' && method === 'GET') {
    const d = config.engine === 'mock' ? { ok: true, exe: '', reason: '' } : locateDsh(config);
    const key = config.engine === 'mock' ? { key: 'mock', source: 'mock 引擎' } : readApiKey(config);
    return json(res, 200, {
      ok: true, name: DISPLAY_NAME, version: VERSION, engine: config.engine, mock: config.engine === 'mock',
      dshOk: d.ok, dshReason: d.reason || '', apiKey: Boolean(key.key), apiKeySource: key.source,
      flows: config.flows, flowKeys: FLOW_KEYS(config), defaultFlow: config.flows.team ? 'team' : FLOW_KEYS(config)[0],
      root: ROOT, platform: process.platform,
    });
  }

  if (pathname === '/api/jobs' && method === 'GET') {
    const jobs = listJobs().map((j) => ({ ...j, active: isActive(j) || running.has(j.id) }));
    return json(res, 200, { ok: true, jobs });
  }

  if (pathname === '/api/jobs' && method === 'POST') {
    const body = await readBody(req);
    if (config.engine !== 'mock') {
      const key = readApiKey(config);
      if (!key.key) return fail(res, 400, '还没配置 DeepSeek API Key：请在 Windows 用户环境变量里设置 DEEPSEEK_API_KEY（或写到工作台目录的 .env 文件），然后重新打开工作台。');
      const d = locateDsh(config);
      if (!d.ok) return fail(res, 400, d.reason);
    }
    const flow = body.flow && config.flows[body.flow] ? body.flow : (config.flows.team ? 'team' : FLOW_KEYS(config)[0]);
    const status = createJob({ title: body.title || '', brief: body.brief || '', flow, project: body.project || '' });
    startHub(status.id, 'run');
    return json(res, 200, { ok: true, job: readStatus(status.id) });
  }

  const jobMatch = pathname.match(/^\/api\/job\/([^/]+)(?:\/([^/]+))?$/);
  if (jobMatch) {
    const id = jobMatch[1];
    const action = jobMatch[2] || '';
    try { getJobIdOrThrow(id); } catch (err) { return fail(res, 404, err.message); }

    if (!action && method === 'GET') {
      const snapshot = url.searchParams.get('snapshot');
      let docs;
      if (snapshot) {
        if (!isValidJobId(snapshot)) return fail(res, 400, '快照名不合法');
        const keys = ['brief', 'spec', 'impl', 'review', 'decision', 'final', 'feedback'];
        docs = Object.fromEntries(keys.map((k) => [k, readSnapshotDoc(id, snapshot, k)]));
      } else docs = readDocs(id);
      const s = readStatus(id);
      return json(res, 200, { ok: true, status: s, docs, files: listDeliverables(s.project), history: listHistory(id), lock: readLock(id) || null, runningLocally: running.has(id) });
    }

    if (action === 'events' && method === 'GET') {
      const after = Number(url.searchParams.get('after') || 0) || 0;
      const file = path.join(jobDirOf(id), 'events.jsonl');
      let events = [];
      if (fs.existsSync(file)) {
        for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
          if (!line.trim()) continue;
          try { const e = JSON.parse(line); if ((e.seq || 0) > after) events.push(e); } catch { /* 忽略半截行 */ }
        }
      }
      const s = readJsonSafe(path.join(jobDirOf(id), 'status.json'), {});
      return json(res, 200, { ok: true, events, runs: s.runs || 0, state: s.state || '' });
    }

    if (action === 'accept' && method === 'POST') {
      const body = await readBody(req);
      const s = readStatus(id);
      if (s.state !== 'reviewed') return fail(res, 400, `现在不是待验收状态（${STATE_LABEL[s.state] || s.state}），不能收下。`);
      if (running.has(id)) return fail(res, 400, '任务进程还在收尾，稍等一下再验收。');
      const verdict = parseVerdict(readTextIfExists(path.join(jobDirOf(id), '20-review.md')));
      const reason = String(body.reason || '').trim();
      if (verdict === 'FAIL' && !reason) return fail(res, 400, '审查判定是 FAIL。接受它必须写明理由，不能糊弄过去。');
      appendDecision(id, { action: 'accept', reason: reason || '用户验收通过', by: '用户' });
      writeStatus(id, { state: 'accepted', owner: '用户', endedAt: nowIso() });
      snapshotHistory(id, 'accepted');
      return json(res, 200, { ok: true, job: readStatus(id) });
    }

    if (action === 'revise' && method === 'POST') {
      const body = await readBody(req);
      const feedback = String(body.feedback || '').trim();
      if (!feedback) return fail(res, 400, '说一下想让它改什么吧。');
      const s = readStatus(id);
      if (isActive(s) || running.has(id)) return fail(res, 400, '任务还在执行中，等它停下来再提返修。');
      startHub(id, 'revise', feedback);
      return json(res, 200, { ok: true, job: readStatus(id) });
    }

    if (action === 'rerun' && method === 'POST') {
      const s = readStatus(id);
      if (isActive(s) || running.has(id)) return fail(res, 400, '任务正在执行中。');
      if (!['draft', 'ready', 'failed', 'cancelled'].includes(s.state)) return fail(res, 400, '这个状态不能从头重跑；要改内容请用「再改改」提返修意见。');
      startHub(id, 'run');
      return json(res, 200, { ok: true, job: readStatus(id) });
    }

    if (action === 'cancel' && method === 'POST') {
      const s = readStatus(id);
      if (!isActive(s) && !running.has(id)) return fail(res, 400, '任务已经不在运行了。');
      const item = running.get(id);
      if (item) { item.cancelling = true; try { killTree(item.child.pid); } catch { /* 忽略 */ } }
      const lock = readLock(id);
      if (lock?.pid && lock.pid !== item?.child.pid) { try { killTree(lock.pid); } catch { /* 忽略 */ } }
      // 等一小会儿让进程树退出，再落最终状态
      await new Promise((r) => setTimeout(r, 350));
      try {
        const cur = readStatus(id);
        if (isActive(cur)) {
          // 补一条事件，让界面知道是手动停止的
          const eventsFile = path.join(jobDirOf(id), 'events.jsonl');
          let lastSeq = 0;
          try { for (const l of fs.readFileSync(eventsFile, 'utf8').split(/\r?\n/)) { if (l.trim()) { try { lastSeq = Math.max(lastSeq, JSON.parse(l).seq || 0); } catch { /* 忽略 */ } } } } catch { /* 忽略 */ }
          try {
            fs.appendFileSync(eventsFile, JSON.stringify({ seq: lastSeq + 1, runId: cur.runs || 1, ts: nowIso(), type: 'job_error', state: 'cancelled', error: '已手动停止。' }) + '\n');
          } catch { /* 忽略 */ }
          writeStatus(id, { state: 'cancelled', owner: '用户', error: '已手动停止。', endedAt: nowIso() });
        }
      } catch { /* 忽略 */ }
      return json(res, 200, { ok: true, job: readStatus(id) });
    }

    if (action === 'archive' && method === 'POST') {
      const s = readStatus(id);
      if (isActive(s) || running.has(id)) return fail(res, 400, '任务还在跑，不能归档。先停止它。');
      const src = jobDirOf(id);
      const archRoot = path.join(ROOT, 'jobs', '_archive');
      fs.mkdirSync(archRoot, { recursive: true });
      const dest = path.join(archRoot, id);
      if (fs.existsSync(dest)) return fail(res, 400, '归档区已有同名任务，不覆盖。');
      fs.renameSync(src, dest);
      return json(res, 200, { ok: true });
    }

    if (action === 'reveal' && method === 'POST') {
      const s = readStatus(id);
      if (process.platform === 'win32') spawn('explorer.exe', [s.project], { detached: true, stdio: 'ignore' }).unref();
      return json(res, 200, { ok: true, project: s.project });
    }
    return fail(res, 404, '没有这个接口。');
  }

  return fail(res, 404, '没有这个接口。');
}

// ---------------------------------------------------------------- HTTP 入口

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = decodeURIComponent(url.pathname);
  try {
    if (pathname.startsWith('/api/')) return await handleApi(req, res, url, pathname);

    // 交付物原文件（iframe 预览 / 下载）；令牌放在路径里，相对资源才能一起加载
    const rawMatch = pathname.match(/^\/raw\/([^/]+)\/([^/]+)\/(.+)$/);
    if (rawMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const [, id, token, rel] = rawMatch;
      if (token !== TOKEN) return fail(res, 403, '令牌不对');
      if (!isValidJobId(id)) return fail(res, 400, '非法任务 id');
      let s; try { s = readStatus(id); } catch { return fail(res, 404, '任务不存在'); }
      const target = safeResolveUnder(s.project, rel);
      if (!target) return fail(res, 400, '路径越界');
      let st; try { st = fs.statSync(target); } catch { return fail(res, 404, '文件不存在'); }
      if (!st.isFile()) return fail(res, 404, '不是文件');
      const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(target).pipe(res);
      return;
    }

    if (pathname === '/' || pathname === '/index.html') {
      const html = fs.readFileSync(ROOT_UI);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length, 'Cache-Control': 'no-store' });
      return res.end(html);
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(302, { Location: '/assets/alan-avatar.png' });
      return res.end();
    }
    if (ASSETS[pathname]) {
      const [file, type] = ASSETS[pathname];
      if (!fs.existsSync(file)) return fail(res, 404, '资源不存在');
      const buf = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=3600' });
      return res.end(buf);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
  } catch (err) {
    try { fail(res, 500, err?.message || String(err)); } catch { /* 连接已断 */ }
  }
}

server = http.createServer((req, res) => { handle(req, res); });
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    // 指定端口被占：随机换一个
    console.error(`端口 ${PORT} 被占用，改用随机端口。`);
    server.listen(0, '127.0.0.1');
  } else {
    console.error(`工作台启动失败：${err.message}`);
    process.exit(1);
  }
});

server.on('listening', () => {
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}/?token=${TOKEN}`;
  try { fs.writeFileSync(STUDIO_FILE, JSON.stringify({ pid: process.pid, port: addr.port, token: TOKEN, started: nowIso() }, null, 2)); } catch { /* 忽略 */ }
  console.log('');
  console.log(`  ${DISPLAY_NAME} v${VERSION}  ${config.engine === 'mock' ? '（离线 Mock 演示模式）' : ''}`);
  console.log(`  已启动：${url}`);
  console.log('  把这个地址复制到浏览器也行；关掉这个窗口（或 Ctrl+C）会停止正在跑的任务。');
  console.log('');
  if (!NO_OPEN) openBrowser(url);
});

function shutdown() {
  try {
    for (const [id, item] of running) { item.cancelling = true; try { killTree(item.child.pid); } catch { /* 忽略 */ } }
    const cur = readJsonSafe(STUDIO_FILE);
    if (cur && cur.pid === process.pid) fs.unlinkSync(STUDIO_FILE);
  } catch { /* 忽略 */ }
  try { server.close(); } catch { /* 忽略 */ }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);

server.listen(PORT, '127.0.0.1');
