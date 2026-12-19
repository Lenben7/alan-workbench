/**
 * 阿蓝工作台 · 离线测试
 * 全部使用 Mock 引擎（ALAN_ENGINE=mock），不调用任何模型；用 ALAN_WORKBENCH_ROOT 把任务隔离到临时目录。
 * 运行：node --test tests/
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { parseVerdict, slugify, deriveTitle, safeResolveUnder } from '../engine/protocol.mjs';
import { normalizeChildEvents, decodeZstdFrames } from '../engine/sessions.mjs';
import { describeTool } from '../engine/runner.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HUB = path.join(REPO, 'bin', 'hub.mjs');

function sandbox(t, extraEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alan-wb-test-'));
  const env = { ...process.env, ALAN_WORKBENCH_ROOT: root, ALAN_ENGINE: 'mock', ALAN_MOCK_DELAY: '1', ...extraEnv };
  delete env.DEEPSEEK_API_KEY;
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* Windows 偶发占用 */ } });
  const run = (args, opts = {}) => spawnSync(process.execPath, [HUB, ...args], { cwd: REPO, env: { ...env, ...(opts.env || {}) }, encoding: 'utf8', timeout: opts.timeout || 40000 });
  return { root, env, run };
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const statusOf = (root, id) => readJson(path.join(root, 'jobs', id, 'status.json'));
const lines = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));

// ---------------------------------------------------------------- 纯函数

test('parseVerdict：只认行首判定，正文顺嘴提不算', () => {
  assert.equal(parseVerdict('判定: PASS\n\n## 逐条验收'), 'PASS');
  assert.equal(parseVerdict('判定：FAIL\n- 问题'), 'FAIL');
  assert.equal(parseVerdict('**判定**: PASS'), 'PASS');
  assert.equal(parseVerdict('## 判定: FAIL'), 'FAIL');
  assert.equal(parseVerdict('审查员说正文里提到判定: PASS 不算数'), null);
  assert.equal(parseVerdict('Verdict: pass'), 'PASS');
  assert.equal(parseVerdict(''), null);
  assert.equal(parseVerdict(null), null);
});

test('slugify / deriveTitle / safeResolveUnder', () => {
  assert.equal(slugify('Hello World! 你好'), 'hello-world');
  assert.equal(slugify('纯中文标题'), 'task');
  assert.equal(deriveTitle('\n  ## 我的标题  \n第二行'), '我的标题');
  assert.equal(deriveTitle(''), '未命名任务');
  assert.equal(safeResolveUnder('C:/base', 'a/b.txt'), path.resolve('C:/base', 'a/b.txt'));
  assert.equal(safeResolveUnder('C:/base', '../escape.txt'), null);
  assert.equal(safeResolveUnder('C:/base', '/etc/passwd'), path.resolve('C:/base', 'etc/passwd'));
  assert.equal(safeResolveUnder('C:/base', 'a/../../escape'), null);
});

test('describeTool 给零基础用户看得懂的中文摘要', () => {
  assert.match(describeTool('write', { file_path: 'C:/x/index.html' }), /写入 C:\/x\/index\.html/);
  assert.match(describeTool('subagent', { name: 'builder-a', description: '实现页面' }), /委派子代理 builder-a：实现页面/);
  assert.match(describeTool('pwsh', { description: 'Run tests', command: 'npm test' }), /运行命令 Run tests/);
  assert.equal(describeTool('something-new', {}), 'something-new');
});

test('normalizeChildEvents：把 DSH 子会话日志折叠成界面事件', () => {
  const raw = [
    JSON.stringify({ type: 'subagent/descriptor', data: { label: '实现页面' } }),
    JSON.stringify({ type: 'turn/start', data: { turn: 1 } }),
    JSON.stringify({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '先写骨架' }, { type: 'tool-call', id: 'c1', name: 'write', arguments: '{"file_path":"a.html"}' }, { type: 'text', text: '写好了' }] }, usage: { totalTokens: 10 } } }),
    JSON.stringify({ type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }], isError: false } } }),
    JSON.stringify({ type: 'turn/end', data: { reason: { kind: 'completed' } } }),
    '不是 JSON',
  ];
  const ev = normalizeChildEvents(raw);
  assert.deepEqual(ev.map((e) => e.type), ['descriptor', 'turn_start', 'thinking', 'tool_call', 'text', 'usage', 'tool_result', 'turn_end']);
  assert.equal(ev.find((e) => e.type === 'tool_call').tool, 'write');
  assert.equal(ev.find((e) => e.type === 'descriptor').label, '实现页面');
  assert.equal(decodeZstdFrames(Buffer.alloc(0)), '');
});

// ---------------------------------------------------------------- CLI 流程

test('check / new / list / show：建任务与交接文件', (t) => {
  const { root, run } = sandbox(t);
  const chk = run(['check']);
  assert.equal(chk.status, 0, chk.stdout + chk.stderr);
  assert.match(chk.stdout, /mock/i);

  const created = run(['new', '做一个演示页面', '--title', '演示任务', '--flow', 'team', '--json']);
  assert.equal(created.status, 0, created.stdout + created.stderr);
  const job = JSON.parse(created.stdout);
  assert.equal(job.state, 'draft');
  assert.equal(job.title, '演示任务');
  assert.equal(job.flow, 'team');
  const dir = path.join(root, 'jobs', job.id);
  assert.ok(fs.existsSync(path.join(dir, 'brief.md')));
  assert.ok(fs.existsSync(path.join(dir, 'status.json')));
  assert.ok(fs.existsSync(job.project) && job.project.startsWith(path.join(root, 'workspace')));
  assert.match(fs.readFileSync(path.join(dir, 'brief.md'), 'utf8'), /做一个演示页面/);

  const listed = run(['list']);
  assert.equal(listed.status, 0);
  assert.match(listed.stdout, new RegExp(job.id));
  assert.match(listed.stdout, /演示任务/);

  const shown = run(['show', job.id, '--json']);
  assert.equal(shown.status, 0);
  const data = JSON.parse(shown.stdout);
  assert.equal(data.status.id, job.id);
  assert.match(data.docs.brief, /做一个演示页面/);

  // 非法输入
  assert.equal(run(['new', '   ']).status, 1);
  assert.equal(run(['new', 'x', '--flow', 'nope']).status, 1);
  assert.equal(run(['new', 'x', '--project', path.join(root, 'no-such-dir')]).status, 1);
  assert.equal(run(['run', 'no-such-job']).status, 1);
});

test('team 协作：子代理分工 → reviewer PASS → 验收 accepted', (t) => {
  const { root, run } = sandbox(t);
  const job = JSON.parse(run(['new', '做一个演示页面', '--title', '团队演示', '--flow', 'team', '--json']).stdout);
  const r = run(['run', job.id]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /子代理「builder-a」出发/);
  assert.match(r.stdout, /子代理「reviewer」交回结果/);

  const s = statusOf(root, job.id);
  assert.equal(s.state, 'reviewed');
  assert.equal(s.verdict, 'PASS');
  assert.equal(s.error, null);
  assert.ok(s.sessionId && s.sessionId.startsWith('mock-'));
  assert.deepEqual(s.team.map((x) => [x.name, x.status]), [['builder-a', 'done'], ['builder-b', 'done'], ['reviewer', 'done']]);
  assert.ok(!fs.existsSync(path.join(root, 'jobs', job.id, '.lock')), '执行结束应释放锁');

  const dir = path.join(root, 'jobs', job.id);
  assert.match(fs.readFileSync(path.join(dir, '00-spec.md'), 'utf8'), /分工/);
  assert.match(fs.readFileSync(path.join(dir, '10-impl.md'), 'utf8'), /index\.html/);
  assert.match(fs.readFileSync(path.join(dir, '20-review.md'), 'utf8'), /^判定: PASS/);
  assert.match(fs.readFileSync(path.join(dir, 'final.md'), 'utf8'), /Mock/);
  assert.ok(fs.existsSync(path.join(s.project, 'index.html')));
  assert.ok(fs.existsSync(path.join(s.project, 'README.md')));

  const ev = lines(path.join(dir, 'events.jsonl'));
  assert.ok(ev.length > 15);
  assert.ok(ev.some((e) => e.type === 'subagent' && e.event === 'spawned' && e.name === 'builder-a'));
  assert.ok(ev.some((e) => e.type === 'thinking' && e.actor === 'builder-a'));
  assert.ok(ev.some((e) => e.type === 'job_done' && e.verdict === 'PASS'));
  assert.equal(ev.at(-1).seq, ev.length, '事件序号连续');
  // 原始 NDJSON 留档
  const logs = fs.readdirSync(path.join(dir, 'logs')).filter((f) => f.endsWith('.ndjson'));
  assert.ok(logs.length >= 1);

  // 快照
  const hist = fs.readdirSync(path.join(dir, 'history'));
  assert.ok(hist.some((h) => h.endsWith('-lead')));
  assert.ok(hist.some((h) => h.endsWith('-delivered')));

  // 未验收前不能 archive 也能归档？先验收
  const acc = run(['accept', job.id]);
  assert.equal(acc.status, 0, acc.stdout + acc.stderr);
  const after = statusOf(root, job.id);
  assert.equal(after.state, 'accepted');
  assert.equal(after.decision, 'accept');
  assert.match(fs.readFileSync(path.join(dir, '90-decision.md'), 'utf8'), /用户验收通过/);
  assert.ok(fs.readdirSync(path.join(dir, 'history')).some((h) => h.endsWith('-accepted')));

  // 再验收一次应该报错
  assert.equal(run(['accept', job.id]).status, 1);
});

test('quick 闪电：单兵直做，不写规格、不派子代理', (t) => {
  const { root, run } = sandbox(t);
  const job = JSON.parse(run(['new', '写个演示小页面', '--title', '闪电演示', '--flow', 'quick', '--json']).stdout);
  const r = run(['run', job.id]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = statusOf(root, job.id);
  assert.equal(s.state, 'reviewed');
  assert.equal(s.verdict, null);
  assert.equal((s.team || []).length, 0);
  const dir = path.join(root, 'jobs', job.id);
  assert.equal(fs.existsSync(path.join(dir, '00-spec.md')), false);
  assert.ok(fs.existsSync(path.join(dir, '10-impl.md')));
  assert.ok(fs.existsSync(path.join(s.project, 'index.html')));
});

test('full 精工：独立复审 FAIL → 自动返修（同一会话）→ PASS', (t) => {
  const { root, run } = sandbox(t, { ALAN_MOCK_AUDIT_FAIL: '1' });
  const job = JSON.parse(run(['new', '精工演示', '--title', '精工演示', '--flow', 'full', '--json']).stdout);
  const r = run(['run', job.id]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /独立复审（第 1 轮）：FAIL/);
  assert.match(r.stdout, /自动返修/);
  assert.match(r.stdout, /独立复审（第 2 轮）：PASS/);
  const s = statusOf(root, job.id);
  assert.equal(s.state, 'reviewed');
  assert.equal(s.verdict, 'PASS');
  assert.equal(s.auditRounds, 2);
  const dir = path.join(root, 'jobs', job.id);
  assert.match(fs.readFileSync(path.join(dir, '20-review.md'), 'utf8'), /^判定: PASS/);
  const dec = fs.readFileSync(path.join(dir, '90-decision.md'), 'utf8');
  assert.match(dec, /自动返修/);
  const ev = lines(path.join(dir, 'events.jsonl'));
  const reviews = ev.filter((e) => e.type === 'review_result').map((e) => e.verdict);
  assert.deepEqual(reviews, ['FAIL', 'PASS']);
  assert.ok(ev.some((e) => e.type === 'stage' && e.stage === 'auto-revise'));
  assert.ok(ev.some((e) => e.actor === 'auditor' && e.type === 'tool_call'));
  assert.ok(fs.readdirSync(path.join(dir, 'history')).some((h) => h.includes('review-r1')));
});

test('full 精工：复审 FAIL 且达到上限 → 转人工；FAIL 交付无理由不能收下', (t) => {
  const { root, run } = sandbox(t, { ALAN_MOCK_AUDIT_FAIL: '1' });
  fs.writeFileSync(path.join(root, 'workbench.config.json'), JSON.stringify({ audit: { maxRounds: 0 } }));
  const job = JSON.parse(run(['new', '精工上限', '--title', '精工上限', '--flow', 'full', '--json']).stdout);
  const r = run(['run', job.id]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = statusOf(root, job.id);
  assert.equal(s.state, 'reviewed');
  assert.equal(s.verdict, 'FAIL');
  assert.match(s.error || '', /上限|转交|等你/);
  const noReason = run(['accept', job.id]);
  assert.equal(noReason.status, 1);
  assert.match(noReason.stdout, /理由/);
  const withReason = run(['accept', job.id, '--reason', '剩下的问题我自己来改，先收下']);
  assert.equal(withReason.status, 0, withReason.stdout + withReason.stderr);
  const dec = fs.readFileSync(path.join(root, 'jobs', job.id, '90-decision.md'), 'utf8');
  assert.match(dec, /剩下的问题我自己来改/);
});

test('revise 返修：带上反馈继续同一条会话，final 更新', (t) => {
  const { root, run } = sandbox(t);
  const job = JSON.parse(run(['new', '返修测试', '--title', '返修测试', '--flow', 'team', '--json']).stdout);
  assert.equal(run(['run', job.id]).status, 0);
  const before = fs.readFileSync(path.join(root, 'jobs', job.id, 'final.md'), 'utf8');
  assert.equal(run(['revise', job.id]).status, 1, '没写意见应报错');
  const r = run(['revise', job.id, '把标题改成蓝色，并加一句说明']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = statusOf(root, job.id);
  assert.equal(s.state, 'reviewed');
  assert.equal(s.runs, 2);
  const dir = path.join(root, 'jobs', job.id);
  assert.match(fs.readFileSync(path.join(dir, 'feedback.md'), 'utf8'), /把标题改成蓝色/);
  const ev = lines(path.join(dir, 'events.jsonl'));
  assert.equal(ev[0].type, 'run_start');
  assert.equal(ev[0].mode, 'revise');
  assert.equal(ev[0].runId, 2);
  assert.ok(ev.some((e) => e.type === 'stage' && e.stage === 'revise'));
  assert.ok(fs.readFileSync(path.join(dir, 'final.md'), 'utf8').length > 0 && fs.existsSync(path.join(dir, '10-impl.md')));
  assert.ok(before.length > 10);
});

test('并发保护：同一任务第二个进程拿不到锁；归档只移动不删除', async (t) => {
  const { root, env, run } = sandbox(t, { ALAN_MOCK_DELAY: '90' });
  const job = JSON.parse(run(['new', '并发演示', '--flow', 'team', '--json']).stdout);
  const first = spawn(process.execPath, [HUB, 'run', job.id], { cwd: REPO, env, stdio: 'ignore' });
  const lockFile = path.join(root, 'jobs', job.id, '.lock');
  const t0 = Date.now();
  while (!fs.existsSync(lockFile) && Date.now() - t0 < 5000) { await new Promise((r) => setTimeout(r, 30)); }
  assert.ok(fs.existsSync(lockFile), '第一个进程应建立锁');
  const second = run(['run', job.id]);
  assert.equal(second.status, 1);
  assert.match(second.stdout, /正在被另一个进程执行/);
  const code = await new Promise((resolve) => first.on('close', resolve));
  assert.equal(code, 0);
  const s = statusOf(root, job.id);
  assert.equal(s.state, 'reviewed');
  assert.ok(!fs.existsSync(lockFile));

  assert.equal(run(['accept', job.id]).status, 0);
  const arch = run(['archive', job.id]);
  assert.equal(arch.status, 0, arch.stdout + arch.stderr);
  assert.ok(!fs.existsSync(path.join(root, 'jobs', job.id)));
  assert.ok(fs.existsSync(path.join(root, 'jobs', '_archive', job.id, 'status.json')));
  assert.ok(fs.existsSync(path.join(s.project, 'index.html')), '归档不动工作目录里的产物');
  assert.doesNotMatch(run(['list']).stdout, new RegExp(job.id));
});
