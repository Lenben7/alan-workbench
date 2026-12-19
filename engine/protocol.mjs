/**
 * alan-workbench · 共享协议层
 *
 * 这里只放「人和 AI 都认」的东西：目录约定、状态机、交接文件、历史快照、文件锁。
 * hub（命令行/引擎）与 studio（界面服务）都从这里取，避免两边各写一套。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const VERSION = '0.1.0';
export const NAME = 'alan-workbench';
export const DISPLAY_NAME = '阿蓝工作台';
// ALAN_WORKBENCH_ROOT 只给测试/临时实例用：把 jobs/workspace 隔离到临时目录，不污染真实任务
export const ROOT = process.env.ALAN_WORKBENCH_ROOT ? path.resolve(process.env.ALAN_WORKBENCH_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const JOBS_DIR = path.join(ROOT, 'jobs');
export const WORKSPACE_DIR = path.join(ROOT, 'workspace');
export const CONFIG_FILE = path.join(ROOT, 'workbench.config.json');

/** 状态机：保持 collab-workbench 的骨架，加上失败/取消两个现实里一定会出现的状态。 */
export const STATES = ['draft', 'ready', 'impl', 'review', 'reviewed', 'accepted', 'failed', 'cancelled'];

export const STATE_LABEL = {
  draft: '草稿',
  ready: '已就绪',
  impl: '阿蓝和小队工作中',
  review: '独立复审中',
  reviewed: '待你验收',
  accepted: '已交付',
  failed: '出错了',
  cancelled: '已停止',
};

export const ACTIVE_STATES = ['ready', 'impl', 'review'];

/** 流转表：正常路径 + 返修回环；failed/cancelled 允许重新开跑。 */
export const TRANSITIONS = {
  draft: ['ready', 'impl', 'cancelled'],
  ready: ['impl', 'impl', 'cancelled', 'failed'],
  impl: ['review', 'reviewed', 'accepted', 'failed', 'cancelled', 'impl'],
  review: ['impl', 'reviewed', 'failed', 'cancelled'],
  reviewed: ['accepted', 'impl', 'ready', 'cancelled'],
  accepted: ['impl', 'ready'],
  failed: ['ready', 'impl', 'cancelled', 'accepted'],
  cancelled: ['ready', 'impl'],
};

/** 三种模式。步骤只用于界面画进度条，真正的编排由提示词 + 引擎完成。 */
export const DEFAULT_FLOWS = {
  quick: {
    label: '闪电',
    icon: '⚡',
    desc: '阿蓝一个人直接做，小任务最快',
    steps: ['接单', '阿蓝直做', '交付验收'],
    hint: '不拆解、不派子代理，适合一句话的小东西：小脚本、单文件页面、改段文字。',
  },
  team: {
    label: '协作',
    icon: '👥',
    desc: '阿蓝当队长，下发子代理分工协作',
    steps: ['接单', '阿蓝拆解', '子代理协作', '交付验收'],
    hint: '默认推荐。阿蓝拆解任务、给每个子代理划清边界，团队内部互审后交付。',
  },
  full: {
    label: '精工',
    icon: '🛡',
    desc: '协作 + 工作台独立复审，不通过自动返修',
    steps: ['接单', '阿蓝拆解', '子代理协作', '独立复审', '交付验收'],
    hint: '重要任务用它。团队交卷后，工作台再派一位只读复审员独立核对，FAIL 会自动让小队返修。',
  },
};

export const DEFAULT_CONFIG = {
  engine: 'dsh',
  dshRoot: '',
  dshExe: '',
  dshCliJs: '',
  profile: 'headless',
  timeoutMs: { lead: 20 * 60 * 1000, audit: 10 * 60 * 1000 },
  audit: { maxRounds: 2 },
  flows: DEFAULT_FLOWS,
};

export function loadConfig() {
  let user = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (err) {
    throw new Error(`workbench.config.json 不是合法 JSON：${err.message}`);
  }
  const flows = { ...DEFAULT_FLOWS };
  if (user.flows && typeof user.flows === 'object') {
    for (const [k, v] of Object.entries(user.flows)) {
      if (!v || typeof v !== 'object') continue;
      flows[k] = { ...(DEFAULT_FLOWS[k] || { label: k, icon: '🧩', steps: ['接单', '执行', '交付验收'] }), ...v };
    }
  }
  const envEngine = process.env.ALAN_ENGINE;
  return {
    ...DEFAULT_CONFIG,
    ...user,
    engine: envEngine || user.engine || 'dsh',
    flows,
    timeoutMs: { ...DEFAULT_CONFIG.timeoutMs, ...(user.timeoutMs || {}) },
    audit: { ...DEFAULT_CONFIG.audit, ...(user.audit || {}) },
  };
}

export function dshHome(config = loadConfig()) {
  return process.env.DSH_HOME || config.dshHome || path.join(os.homedir(), '.dsh');
}

// ---------------------------------------------------------------- 小工具

export function nowIso() { return new Date().toISOString(); }

export function stampForFile(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
}

export function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }

export function readTextIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

export function readJsonSafe(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** 原子写 JSON：先写临时文件再 rename，界面轮询时不会读到半截。 */
export function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

export function slugify(text) {
  const ascii = String(text || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .filter(Boolean)
    .slice(0, 4)
    .join('-');
  return (ascii || 'task').slice(0, 28);
}

export function deriveTitle(brief) {
  const first = String(brief || '').trim().split(/\r?\n/).find((l) => l.trim()) || '未命名任务';
  const clean = first.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  return clean.length > 34 ? clean.slice(0, 34) + '…' : clean;
}

// ---------------------------------------------------------------- job 定位

export function isValidJobId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id);
}

export function jobDirOf(id) {
  if (!isValidJobId(id)) throw new Error(`非法任务 id：${id}`);
  return path.join(JOBS_DIR, id);
}

export function allJobIds({ includeArchive = false } = {}) {
  const ids = [];
  if (fs.existsSync(JOBS_DIR)) {
    for (const name of fs.readdirSync(JOBS_DIR)) {
      if (name === '_archive' || name.startsWith('.')) continue;
      if (fs.existsSync(path.join(JOBS_DIR, name, 'status.json'))) ids.push(name);
    }
  }
  if (includeArchive) {
    const arch = path.join(JOBS_DIR, '_archive');
    if (fs.existsSync(arch)) {
      for (const name of fs.readdirSync(arch)) {
        if (fs.existsSync(path.join(arch, name, 'status.json'))) ids.push(name);
      }
    }
  }
  return ids.sort();
}

export function statusPath(id) { return path.join(jobDirOf(id), 'status.json'); }

export function readStatus(id) {
  const s = readJsonSafe(statusPath(id));
  if (!s) throw new Error(`找不到任务或 status.json 损坏：${id}`);
  return s;
}

export function writeStatus(id, patch, { touch = true } = {}) {
  const cur = readStatus(id);
  const next = { ...cur, ...patch, ...(touch ? { updated: nowIso() } : {}) };
  writeJsonAtomic(statusPath(id), next);
  return next;
}

export function listJobs({ includeArchive = false } = {}) {
  const out = [];
  for (const id of allJobIds({ includeArchive })) {
    const dir = fs.existsSync(jobDirOf(id)) ? jobDirOf(id) : path.join(JOBS_DIR, '_archive', id);
    const s = readJsonSafe(path.join(dir, 'status.json'));
    if (s) out.push({ ...s, archived: dir.includes(`${path.sep}_archive${path.sep}`) });
  }
  return out.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')));
}

export function resolveJobRef(ref) {
  if (!ref) throw new Error('缺少任务 id。用 `node bin/hub.mjs list` 查看。');
  const ids = allJobIds({ includeArchive: true });
  if (ids.includes(ref)) return ref;
  const hits = ids.filter((id) => id.includes(ref) || id.startsWith(ref));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new Error(`"${ref}" 匹配到多个任务：\n  ${hits.join('\n  ')}`);
  throw new Error(`找不到任务：${ref}`);
}

// ---------------------------------------------------------------- 建任务

export function createJob({ title, brief, flow = 'team', project = '', id = '' }) {
  const config = loadConfig();
  if (!FLOW_KEYS(config).includes(flow)) throw new Error(`未知模式 "${flow}"，可选：${FLOW_KEYS(config).join(' / ')}`);
  const text = String(brief || '').trim();
  if (!text) throw new Error('任务内容不能为空：用一句话告诉阿蓝你想做什么。');
  if (text.length > 20000) throw new Error('任务描述太长了（上限 20000 字）。');

  let projectPath = '';
  if (project && String(project).trim()) {
    projectPath = path.resolve(String(project).trim());
    if (!fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) {
      throw new Error(`指定的项目目录不存在：${projectPath}`);
    }
    if (projectPath === ROOT || projectPath === path.parse(projectPath).root) {
      throw new Error('不能把工作台自身或磁盘根目录当成项目目录。');
    }
  }

  const createdAt = nowIso();
  const d = new Date();
  const datePart = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const timePart = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  let jobId = id && isValidJobId(id) ? id : '';
  if (!jobId || fs.existsSync(jobDirOf(jobId))) {
    let n = 1;
    const base = `${datePart}-${timePart}-${slugify(title || text)}`;
    jobId = base;
    while (fs.existsSync(jobDirOf(jobId))) jobId = `${base}-${++n}`;
  }
  const dir = jobDirOf(jobId);
  ensureDir(dir);
  ensureDir(path.join(dir, 'history'));
  ensureDir(path.join(dir, 'logs'));

  if (!projectPath) {
    projectPath = path.join(WORKSPACE_DIR, jobId);
    ensureDir(projectPath);
  }

  const jobTitle = String(title || '').trim() || deriveTitle(text);
  const status = {
    version: 1,
    id: jobId,
    title: jobTitle,
    state: 'draft',
    flow,
    mock: config.engine === 'mock',
    owner: '阿蓝',
    project: projectPath,
    created: createdAt,
    updated: createdAt,
    runs: 0,
    round: 0,
    sessionId: null,
    verdict: null,
    error: null,
    team: [],
    usage: null,
    files: [],
  };
  fs.writeFileSync(path.join(dir, 'brief.md'), `# ${jobTitle}\n\n- 任务 id：${jobId}\n- 创建时间：${createdAt}\n- 模式：${config.flows[flow]?.label || flow}（${flow}）\n- 工作目录：${projectPath}\n\n---\n\n${text}\n`);
  writeJsonAtomic(path.join(dir, 'status.json'), status);
  return status;
}

export function FLOW_KEYS(config = loadConfig()) { return Object.keys(config.flows || DEFAULT_FLOWS); }

// ---------------------------------------------------------------- 判定 / 裁决

/** 判定只认行首（可带 markdown 标记）的「判定: PASS/FAIL」，正文里顺嘴提一句不算。 */
export function parseVerdict(text) {
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*(?:#{1,6}\s*)?(?:[-*>]\s*)?(?:\*\*)?\s*(?:判定|结论|verdict)\s*(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(PASS|FAIL)\b/i);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

export function appendDecision(id, { action, reason = '', by = '用户', extra = '' }) {
  if (!['accept', 'revise', 'reject'].includes(action)) throw new Error('裁决动作必须是 accept / revise / reject');
  const file = path.join(jobDirOf(id), '90-decision.md');
  let head = readTextIfExists(file);
  if (!head.trim()) head = '# 裁决记录\n\n> 谁在什么时候、为什么接受或打回。由工作台或人写入。\n';
  const line = [
    '',
    `## ${nowIso()} · ${action} · by ${by}`,
    `REASON: ${reason || '（未填写理由）'}`,
    ...(extra ? [extra] : []),
    '',
  ].join('\n');
  fs.writeFileSync(file, head.trimEnd() + '\n' + line);
  writeStatus(id, { decision: action });
}

// ---------------------------------------------------------------- 文件锁

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

export function acquireLock(id, { stage = 'run', pid = process.pid } = {}) {
  const file = path.join(jobDirOf(id), '.lock');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(file, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid, stage, started: nowIso() }));
      fs.closeSync(fd);
      return () => { try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch { /* 已被清理 */ } };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const lock = readJsonSafe(file, {});
      let stale = false;
      if (lock.pid) { if (!pidAlive(lock.pid)) stale = true; }
      const age = lock.started ? Date.now() - Date.parse(lock.started) : Infinity;
      if (Number.isFinite(age) && age > 6 * 3600 * 1000) stale = true;
      if (stale) { try { fs.unlinkSync(file); } catch { /* 竞争 */ } continue; }
      throw new Error(`任务 ${id} 正在被另一个进程执行（pid ${lock.pid ?? '?'}，阶段 ${lock.stage ?? '?'}）。等它结束，或先停止它。`);
    }
  }
  throw new Error(`拿不到任务锁：${file}`);
}

export function readLock(id) { return readJsonSafe(path.join(jobDirOf(id), '.lock')); }

export function isActive(status) { return ACTIVE_STATES.includes(status?.state); }

// ---------------------------------------------------------------- 历史快照

export function snapshotHistory(id, stage) {
  const dir = jobDirOf(id);
  const hroot = path.join(dir, 'history');
  ensureDir(hroot);
  const stamp = stampForFile();
  let name = `${stamp}-${stage}`;
  let full = path.join(hroot, name);
  let n = 2;
  while (fs.existsSync(full)) full = path.join(hroot, `${name}-${n++}`);
  ensureDir(full);
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.md') && f !== 'status.json') continue;
    const p = path.join(dir, f);
    if (fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(full, f));
  }
  return path.basename(full);
}

export function listHistory(id) {
  const hroot = path.join(jobDirOf(id), 'history');
  if (!fs.existsSync(hroot)) return [];
  return fs.readdirSync(hroot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ name: e.name, at: fs.statSync(path.join(hroot, e.name)).mtime.toISOString() }))
    .sort((a, b) => b.name.localeCompare(a.name));
}

export const DOC_FILES = {
  brief: 'brief.md',
  spec: '00-spec.md',
  impl: '10-impl.md',
  review: '20-review.md',
  decision: '90-decision.md',
  final: 'final.md',
  feedback: 'feedback.md',
};

export function readDocs(id) {
  const dir = jobDirOf(id);
  const out = {};
  for (const [key, file] of Object.entries(DOC_FILES)) out[key] = readTextIfExists(path.join(dir, file));
  return out;
}

export function readSnapshotDoc(id, snapshot, key) {
  if (!isValidJobId(id) || !isValidJobId(snapshot) || !DOC_FILES[key]) return '';
  return readTextIfExists(path.join(jobDirOf(id), 'history', snapshot, DOC_FILES[key]));
}

export function readFinal(id) { return readTextIfExists(path.join(jobDirOf(id), 'final.md')); }

// ---------------------------------------------------------------- 交付物枚举

const SKIP_DIRS = new Set(['.git', 'node_modules', '.alan-workbench', '.cache', '__pycache__', '.venv', 'venv']);
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.htm', '.svg', '.py', '.ps1', '.cmd', '.bat', '.sh', '.yml', '.yaml', '.xml', '.csv', '.toml', '.ini', '.log', '.java', '.c', '.cpp', '.h', '.cs', '.go', '.rs', '.sql']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif']);

export function fileKind(ext) {
  if (IMAGE_EXT.has(ext)) return 'image';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (ext === '.svg') return 'image';
  if (ext === '.mp3' || ext === '.wav' || ext === '.ogg') return 'audio';
  if (ext === '.mp4' || ext === '.webm') return 'video';
  if (ext === '.pdf') return 'pdf';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'other';
}

/** 枚举项目目录里的交付物（跳过 .git / node_modules 等），最多 maxFiles 个。 */
export function listDeliverables(projectDir, { maxFiles = 300 } = {}) {
  const out = [];
  if (!projectDir || !fs.existsSync(projectDir)) return out;
  const root = path.resolve(projectDir);
  const walk = (dir, depth) => {
    if (out.length >= maxFiles || depth > 5) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= maxFiles) break;
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      if (!e.isFile()) continue;
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (st.size > 50 * 1024 * 1024) continue;
      const ext = path.extname(e.name).toLowerCase();
      out.push({ rel: path.relative(root, full).split(path.sep).join('/'), size: st.size, mtime: st.mtime.toISOString(), ext, kind: fileKind(ext) });
    }
  };
  walk(root, 0);
  // index.html 排最前，其余按目录/文件名
  out.sort((a, b) => {
    const ai = /(^|\/)index\.html?$/i.test(a.rel) ? 0 : 1;
    const bi = /(^|\/)index\.html?$/i.test(b.rel) ? 0 : 1;
    return ai - bi || a.rel.localeCompare(b.rel);
  });
  return out;
}

/** 把相对路径安全地拼到 base 下；越界返回 null。 */
export function safeResolveUnder(base, rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const baseAbs = path.resolve(base);
  const target = path.resolve(baseAbs, rel.replace(/^[/\\]+/, ''));
  const withSep = baseAbs.endsWith(path.sep) ? baseAbs : baseAbs + path.sep;
  if (target !== baseAbs && !target.startsWith(withSep)) return null;
  return target;
}

export function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
