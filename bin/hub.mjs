#!/usr/bin/env node
/**
 * 阿蓝工作台 · hub 命令行
 *   node bin/hub.mjs check | list | new | run | revise | accept | status | show | history | archive
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, VERSION, DISPLAY_NAME, loadConfig, listJobs, resolveJobRef, readStatus, writeStatus, createJob,
  appendDecision, readDocs, listHistory, readSnapshotDoc, jobDirOf, isActive, snapshotHistory, nowIso,
  STATE_LABEL, readTextIfExists, parseVerdict, FLOW_KEYS,
} from '../engine/protocol.mjs';
import { runJob, locateDsh, readApiKey } from '../engine/runner.mjs';

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (key === 'json' || key === 'quiet' || key === 'run' || key === 'help') { flags[key] = true; continue; }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; } else flags[key] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

function out(s = '') { process.stdout.write(s + '\n'); }

function progressPrinter() {
  return (e) => {
    switch (e.type) {
      case 'run_start': out(`\n▶ ${e.mode === 'revise' ? '返修' : '开工'}：${e.title}（${e.flow}）`); break;
      case 'stage': out(`\n◆ ${e.label}`); break;
      case 'subagent':
        if (e.event === 'spawned') out(`   👥 子代理「${e.name}」出发：${e.description || ''}`);
        else if (e.event === 'done') out(`   ✓ 子代理「${e.name}」交回结果`);
        else if (e.event === 'failed') out(`   ✗ 子代理「${e.name}」出错`);
        break;
      case 'tool_call': out(`   🔧 ${e.actor === 'auditor' ? '复审员' : e.actor === 'lead' ? '阿蓝' : e.actor}：${e.summary || e.tool}`); break;
      case 'review_result': out(`   📋 独立复审（第 ${e.round} 轮）：${e.verdict || '未给出明确判定'}`); break;
      case 'job_warn': out(`   ⚠ ${e.message}`); break;
      case 'job_error': out(`   ✗ ${e.error}`); break;
      case 'job_done': out('\n✓ 阿蓝提交交付了，等你验收。'); break;
      default: break;
    }
  };
}

async function cmdRun(args, { revise = false } = {}) {
  const { pos, flags } = parseArgs(args);
  const id = resolveJobRef(pos[0]);
  const feedback = revise ? pos.slice(1).join(' ') : (typeof flags.feedback === 'string' ? flags.feedback : '');
  if (revise && !feedback.trim()) throw new Error('返修要说清楚改什么：node bin/hub.mjs revise <id> "把按钮改成蓝色"');
  const config = loadConfig();
  if (flags.engine && flags.engine !== config.engine) config.engine = flags.engine;
  const quiet = Boolean(flags.quiet);
  const result = await runJob(id, {
    config, mode: revise ? 'revise' : 'run', feedback, flow: typeof flags.flow === 'string' ? flags.flow : undefined,
    log: quiet ? undefined : progressPrinter(),
  });
  const s = readStatus(id);
  if (!quiet) {
    out(`\n状态：${STATE_LABEL[s.state] || s.state}${s.verdict ? ` · 审查判定 ${s.verdict}` : ''}`);
    out(`工作目录：${s.project}`);
    if (s.error) out(`提示：${s.error}`);
    if (s.state === 'reviewed') out(`下一步：满意就 \`node bin/hub.mjs accept ${id}\`，要改就 \`node bin/hub.mjs revise ${id} "意见"\`。`);
  }
  return result.ok ? 0 : 1;
}

function cmdCheck(args) {
  const { flags } = parseArgs(args);
  const config = loadConfig();
  const d = locateDsh(config);
  const key = readApiKey(config);
  const info = {
    name: DISPLAY_NAME, version: VERSION, root: ROOT, node: process.version,
    engine: config.engine, dshOk: d.ok, dshExe: d.exe, apiKey: Boolean(key.key), apiKeySource: key.source,
    flows: FLOW_KEYS(config),
  };
  if (flags.json) { out(JSON.stringify(info, null, 2)); return info.dshOk && (config.engine === 'mock' || info.apiKey) ? 0 : 1; }
  out(`${DISPLAY_NAME} v${VERSION} · ${ROOT}`);
  out(`  Node        ${process.version}`);
  out(`  引擎        ${config.engine}${config.engine === 'mock' ? '（离线演示，不调用模型）' : ''}`);
  if (config.engine === 'mock') out('  DSH         （mock 引擎跳过）');
  else {
    out(`  DSH         ${d.ok ? '✓ ' + d.exe : '✗ ' + d.reason}`);
    out(`  API Key     ${key.key ? '✓ 已找到（来源：' + key.source + '）' : '✗ 没找到 DEEPSEEK_API_KEY（设置用户环境变量，或写到工作台目录 .env）'}`);
  }
  const jobs = listJobs();
  out(`  任务        ${jobs.length} 个`);
  return (config.engine === 'mock' || (d.ok && info.apiKey)) ? 0 : 1;
}

function cmdList(args) {
  const { flags } = parseArgs(args);
  const jobs = listJobs();
  if (flags.json) { out(JSON.stringify(jobs, null, 2)); return 0; }
  if (!jobs.length) { out('还没有任务。用 `node bin/hub.mjs new "你想做什么"` 新建一个。'); return 0; }
  for (const j of jobs) {
    const flow = j.flow || '';
    out(`${j.id}  [${STATE_LABEL[j.state] || j.state}]  ${flow.padEnd(5)}  ${j.title}${j.verdict ? `  (${j.verdict})` : ''}`);
  }
  return 0;
}

async function cmdNew(args) {
  const { pos, flags } = parseArgs(args);
  const brief = typeof flags.brief === 'string' ? flags.brief : pos.join(' ');
  const status = createJob({
    title: typeof flags.title === 'string' ? flags.title : '',
    brief, flow: typeof flags.flow === 'string' ? flags.flow : 'team',
    project: typeof flags.project === 'string' ? flags.project : '',
    id: typeof flags.id === 'string' ? flags.id : '',
  });
  if (flags.json) { out(JSON.stringify(status, null, 2)); }
  else {
    out(`已建任务：${status.id}`);
    out(`  标题：${status.title}`);
    out(`  模式：${status.flow}`);
    out(`  工作目录：${status.project}`);
    out(`  任务档案：${jobDirOf(status.id)}`);
    if (!flags.run) out(`开跑：node bin/hub.mjs run ${status.id}`);
  }
  if (flags.run) return await cmdRun([status.id, ...(flags.flow ? ['--flow', String(flags.flow)] : [])]);
  return 0;
}

function cmdAccept(args) {
  const { pos, flags } = parseArgs(args);
  const id = resolveJobRef(pos[0]);
  const s = readStatus(id);
  if (!['reviewed'].includes(s.state)) throw new Error(`只有「待验收」的任务才能收下，当前是：${STATE_LABEL[s.state] || s.state}`);
  const review = readTextIfExists(path.join(jobDirOf(id), '20-review.md'));
  const verdict = parseVerdict(review);
  const reason = typeof flags.reason === 'string' ? flags.reason.trim() : '';
  if (verdict === 'FAIL' && !reason) throw new Error('审查判定是 FAIL：接受它必须写明理由（--reason "..."），不能糊弄过去。');
  appendDecision(id, { action: 'accept', reason: reason || '用户验收通过', by: typeof flags.by === 'string' ? flags.by : '用户' });
  const next = writeStatus(id, { state: 'accepted', owner: '用户', endedAt: nowIso() });
  snapshotHistory(id, 'accepted');
  out(`✓ 已收下交付：${next.id}（${next.title}）`);
  out(`  工作目录：${next.project}`);
  return 0;
}

function cmdShow(args) {
  const { pos, flags } = parseArgs(args);
  const id = resolveJobRef(pos[0]);
  const s = readStatus(id);
  if (flags.json) { out(JSON.stringify({ status: s, docs: readDocs(id), history: listHistory(id) }, null, 2)); return 0; }
  out(`# ${s.title}`);
  out(`id: ${s.id}  state: ${s.state}（${STATE_LABEL[s.state] || s.state}）  flow: ${s.flow}  verdict: ${s.verdict || '—'}`);
  out(`project: ${s.project}`);
  if (s.error) out(`error: ${s.error}`);
  if (s.team?.length) {
    out('\n## 小队');
    for (const t of s.team) out(`- ${t.name}${t.description ? ` · ${t.description}` : ''} [${t.status}] ${t.activity || ''}`);
  }
  const docs = readDocs(id);
  const names = { spec: '00-spec.md', impl: '10-impl.md', review: '20-review.md', decision: '90-decision.md', final: 'final.md' };
  for (const [key, label] of Object.entries(names)) {
    if (!docs[key] || !docs[key].trim()) continue;
    out(`\n--- ${label} ---\n${docs[key].trim()}`);
  }
  return 0;
}

function cmdHistory(args) {
  const { pos, flags } = parseArgs(args);
  const id = resolveJobRef(pos[0]);
  const list = listHistory(id);
  if (flags.json) { out(JSON.stringify(list, null, 2)); return 0; }
  if (!list.length) { out('还没有历史快照。'); return 0; }
  for (const h of list) out(`${h.name}  ${h.at}`);
  if (typeof flags.snapshot === 'string') {
    const docs = readDocs(id);
    out(`\n--- 快照 ${flags.snapshot} 的状态 ---`);
    out(readSnapshotDoc(id, flags.snapshot, typeof flags.doc === 'string' ? flags.doc : 'status') || readSnapshotDoc(id, flags.snapshot, 'impl') || '（快照里没有这份文档）');
    void docs;
  }
  return 0;
}

function cmdArchive(args) {
  const { pos } = parseArgs(args);
  const id = resolveJobRef(pos[0]);
  const s = readStatus(id);
  if (isActive(s)) throw new Error('任务还在跑，不能归档。先停止它。');
  const src = jobDirOf(id);
  if (src.includes(`${path.sep}_archive${path.sep}`)) throw new Error('这个任务已经在归档里了。');
  const archRoot = path.join(ROOT, 'jobs', '_archive');
  fs.mkdirSync(archRoot, { recursive: true });
  const dest = path.join(archRoot, id);
  if (fs.existsSync(dest)) throw new Error(`归档区已存在同名任务：${dest}`);
  fs.renameSync(src, dest);
  out(`已归档（没有删除）：${dest}`);
  return 0;
}

function usage() {
  out(`${DISPLAY_NAME} v${VERSION} · hub
用法：
  node bin/hub.mjs check                                   环境自检
  node bin/hub.mjs list [--json]                           所有任务
  node bin/hub.mjs new "想法" [--title "标题"] [--flow quick|team|full] [--project 目录] [--run]
  node bin/hub.mjs run <id> [--flow ...] [--quiet]         开跑 / 重试
  node bin/hub.mjs revise <id> "想让它改什么"               验收后返修
  node bin/hub.mjs accept <id> [--reason "理由"]            收下交付（FAIL 时必须写理由）
  node bin/hub.mjs status <id> [--json]                    看状态
  node bin/hub.mjs show <id> [--json]                      看状态 + 全部交接文档
  node bin/hub.mjs history <id>                            看历史快照
  node bin/hub.mjs archive <id>                            归档到 jobs/_archive（不删除）
图形界面：双击 bin\\studio.cmd（或 node bin/studio.mjs）`);
}

const [, , cmd, ...rest] = process.argv;
let code = 0;
try {
  switch (cmd) {
    case 'check': case 'doctor': code = cmdCheck(rest); break;
    case 'list': code = cmdList(rest); break;
    case 'new': code = await cmdNew(rest); break;
    case 'run': code = await cmdRun(rest); break;
    case 'revise': code = await cmdRun(rest, { revise: true }); break;
    case 'accept': code = cmdAccept(rest); break;
    case 'show': code = cmdShow(rest); break;
    case 'status': {
      const { pos, flags } = parseArgs(rest);
      const s = readStatus(resolveJobRef(pos[0]));
      out(flags.json ? JSON.stringify(s, null, 2) : `${s.id}  ${STATE_LABEL[s.state] || s.state}  ${s.title}  ${s.error ? '\n  ' + s.error : ''}`);
      break;
    }
    case 'history': code = cmdHistory(rest); break;
    case 'archive': code = cmdArchive(rest); break;
    case undefined: case 'help': case '--help': case '-h': usage(); break;
    default: out(`未知命令：${cmd}\n`); usage(); code = 1;
  }
} catch (err) {
  out(`✗ ${err?.message || err}`);
  code = 1;
}
process.exit(code);
