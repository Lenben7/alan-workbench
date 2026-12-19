/**
 * 任务运行器：编排「阿蓝主代理 →（原生子代理小队）→ 独立复审 → 自动返修」，
 * 把 DSH 的事件流翻译成工作台自己的事件流（jobs/<id>/events.jsonl）与 status.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, loadConfig, jobDirOf, readStatus, writeStatus, nowIso, stampForFile, ensureDir,
  acquireLock, snapshotHistory, parseVerdict, appendDecision, readTextIfExists, readJsonSafe, dshHome,
} from './protocol.mjs';
import { startHeadless, locateDsh, readApiKey } from './dsh.mjs';
import { buildLeadPrompt, buildAuditPrompt } from './prompts.mjs';
import { createSessionWatcher } from './sessions.mjs';
import { startMock } from './mock.mjs';

export { locateDsh, readApiKey };

function excerpt(text, n = 80) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function describeTool(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  const arg = i.file_path || i.path || i.pattern || i.url || i.description || i.name || '';
  switch (tool) {
    case 'read': return `读取 ${excerpt(arg, 48)}`;
    case 'write': return `写入 ${excerpt(arg, 48)}`;
    case 'edit': case 'str_replace_editor': case 'apply_patch': return `修改 ${excerpt(arg || '文件', 48)}`;
    case 'bash': case 'pwsh': case 'powershell': return `运行命令 ${excerpt(i.description || i.command || '', 48)}`;
    case 'glob': case 'grep': case 'find': case 'search': return `搜索 ${excerpt(arg, 48)}`;
    case 'subagent': case 'subagent_fork': return `委派子代理 ${i.name || ''}：${excerpt(i.description || '', 40)}`;
    case 'send_message': return `给 ${i.agent || '队员'} 发消息`;
    case 'list_agents': return '查看队员状态';
    case 'wait_agent': return '等待子代理';
    case 'todo_write': return '更新任务计划';
    case 'web_search': return `搜索网页 ${excerpt(i.query || '', 40)}`;
    case 'skill': return `加载技能 ${excerpt(i.name || '', 30)}`;
    case 'present': return '展示交付物';
    default: return arg ? `${tool} ${excerpt(arg, 40)}` : String(tool || '工具');
  }
}

export async function runJob(id, opts = {}) {
  const config = opts.config || loadConfig();
  const mode = opts.mode === 'revise' || opts.feedback ? 'revise' : 'run';
  const feedback = String(opts.feedback || '').trim();
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const jobDir = jobDirOf(id);
  const release = acquireLock(id, { stage: mode });
  let seq = 0;
  let runId = 0;
  let eventsFile = '';
  let lastState = null;

  const emit = (ev) => {
    const e = { seq: ++seq, runId, ts: nowIso(), ...ev };
    try { fs.appendFileSync(eventsFile, JSON.stringify(e) + '\n'); } catch { /* 磁盘问题不打断执行 */ }
    try { log(e); } catch { /* 忽略 */ }
    return e;
  };

  let cleanup = () => {};

  try {
    let status = readStatus(id);
    if (mode === 'revise' && !feedback) throw new Error('返修需要先写清楚要改什么（feedback 不能为空）。');
    if (mode === 'run') {
      const allowed = ['draft', 'ready', 'failed', 'cancelled'];
      if (!allowed.includes(status.state)) {
        throw new Error(`当前状态是「${status.state}」，不能从头开跑。待验收的任务请用 revise 提意见，或直接 accept 收下。`);
      }
      if (opts.flow && opts.flow !== status.flow) {
        if (!config.flows[opts.flow]) throw new Error(`未知模式：${opts.flow}`);
        status = writeStatus(id, { flow: opts.flow });
      }
      if (status.state === 'failed' || status.state === 'cancelled') {
        status = writeStatus(id, { sessionId: null, verdict: null, error: null, team: [], auditRounds: 0, decision: null });
      }
    } else {
      if (!['reviewed', 'accepted', 'failed', 'cancelled'].includes(status.state)) {
        throw new Error(`任务正在执行中（${status.state}），等它停下来再提返修。`);
      }
    }
    if (!fs.existsSync(status.project)) ensureDir(status.project);

    runId = (Number(status.runs) || 0) + 1;
    eventsFile = path.join(jobDir, 'events.jsonl');
    fs.writeFileSync(eventsFile, '');
    const logsDir = path.join(jobDir, 'logs');
    ensureDir(logsDir);

    const flow = status.flow;
    const isMock = config.engine === 'mock';
    const engineStart = isMock ? startMock : startHeadless;
    const startedAt = Date.now();
    let finalText = '';

    if (mode === 'revise') {
      fs.writeFileSync(path.join(jobDir, 'feedback.md'), `# 返修意见\n\n- 时间：${nowIso()}\n- 针对任务：${status.title}\n\n---\n\n${feedback}\n`);
      status = writeStatus(id, { state: 'impl', owner: '阿蓝', runs: runId, error: null, startedAt: nowIso(), endedAt: null, team: [] });
      emit({ type: 'run_start', mode: 'revise', flow, title: status.title });
      emit({ type: 'stage', stage: 'revise', label: '收到返修意见，阿蓝回来改' });
    } else {
      status = writeStatus(id, { state: 'impl', owner: '阿蓝', runs: runId, error: null, startedAt: nowIso(), endedAt: null, mock: isMock, team: [] });
      emit({ type: 'run_start', mode: 'run', flow, title: status.title });
    }

    // ------------------------------------------------------------ 团队花名册
    // 花名册只反映「这一轮」实际出场的成员；上一轮/上一次中断的成员记录仍留在 events/logs/history 里
    let team = [];
    let teamDirty = false;
    let teamFlushTimer = null;
    const flushTeam = () => {
      teamDirty = false;
      if (teamFlushTimer) { clearTimeout(teamFlushTimer); teamFlushTimer = null; }
      try { writeStatus(id, { team }); } catch { /* 忽略 */ }
    };
    const queueTeamFlush = () => {
      teamDirty = true;
      if (!teamFlushTimer) teamFlushTimer = setTimeout(flushTeam, 350);
    };
    const findTeam = (pred) => team.find(pred);
    const upsertTeam = (entry) => {
      const existing = entry.key ? findTeam((t) => t.key === entry.key) : null;
      if (existing) { Object.assign(existing, entry); queueTeamFlush(); return existing; }
      const t = { key: entry.key || entry.name || `agent-${team.length + 1}`, startedAt: nowIso(), endedAt: null, activity: '', summary: '', ...entry };
      team.push(t); queueTeamFlush(); return t;
    };
    const pendingSubagents = [];
    let leadSessionId = status.sessionId || null;

    // ------------------------------------------------------------ 主代理事件处理
    const handleParentEvent = (stage, ev) => {
      if (!ev || typeof ev !== 'object') return;
      const actor = stage === 'audit' ? 'auditor' : 'lead';
      if (ev.type === 'status') {
        if (ev.phase === 'step_end' && ev.usage) {
          const u = status.usage || { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 };
          for (const k of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens']) u[k] = (u[k] || 0) + (ev.usage[k] || 0);
          status.usage = u;
        }
        return;
      }
      if (ev.type === 'thinking') { emit({ type: 'thinking', actor, actorType: actor === 'lead' ? 'lead' : 'auditor', text: ev.text || '' }); return; }
      if (ev.type === 'text') { emit({ type: 'text', actor, actorType: actor === 'lead' ? 'lead' : 'auditor', text: ev.text || '' }); return; }
      if (ev.type === 'tool_call') {
        const input = ev.input;
        emit({ type: 'tool_call', actor, actorType: actor === 'lead' ? 'lead' : 'auditor', callId: ev.callId, tool: ev.tool, input, summary: describeTool(ev.tool, input) });
        if (actor === 'lead' && (ev.tool === 'subagent' || ev.tool === 'subagent_fork')) {
          const i = input && typeof input === 'object' ? input : {};
          const rawName = String(i.name || '').trim() || `agent-${team.filter((t) => t.name !== 'auditor').length + 1}`;
          let name = rawName;
          let n = 2;
          while (team.some((t) => t.name === name && t.callId !== ev.callId && !t.sessionId)) name = `${rawName}-${n++}`;
          const desc = String(i.description || i.label || '').trim();
          pendingSubagents.push({ callId: ev.callId, name, description: desc, prompt: typeof i.prompt === 'string' ? i.prompt : '', startedAt: Date.now() });
          upsertTeam({ key: name, name, description: desc, callId: ev.callId, status: 'starting', activity: '已接令，准备出发…', summary: '', endedAt: null, startedAt: nowIso() });
        }
        return;
      }
      if (ev.type === 'tool_result') {
        emit({ type: 'tool_result', actor, actorType: actor === 'lead' ? 'lead' : 'auditor', callId: ev.callId, status: ev.status, result: ev.result || '', error: ev.error || null });
        return;
      }
      if (ev.type === 'mock_event' && ev.payload) {
        emit(ev.payload);
        const p = ev.payload;
        if (p.actorType === 'subagent' && p.actor) {
          const e = findTeam((t) => t.name === p.actor);
          if (e) {
            if (p.type === 'tool_call') e.activity = `正在${p.summary || describeTool(p.tool, p.input)}`;
            else if (p.type === 'thinking') e.activity = `思考中：${excerpt(p.text, 46)}`;
            else if (p.type === 'text') e.activity = `说：${excerpt(p.text, 44)}`;
            queueTeamFlush();
          }
        }
        return;
      }
      if (ev.type === 'mock_child') {
        const name = ev.name || `agent-${team.length + 1}`;
        const existing = findTeam((t) => t.name === name || t.key === name);
        const started = ev.phase === 'started';
        if (existing) Object.assign(existing, { status: started ? 'running' : 'done', label: ev.label, description: existing.description || ev.label || '', activity: started ? '开始干活…' : '完成，已交回结果', endedAt: started ? null : nowIso() });
        else upsertTeam({ key: name, name, description: ev.label || '', status: started ? 'running' : 'done', activity: started ? '开始干活…' : '完成，已交回结果', endedAt: started ? null : nowIso() });
        flushTeam();
        emit({ type: 'subagent', event: started ? 'spawned' : 'done', name, description: ev.label || '', status: started ? 'running' : 'done' });
        return;
      }
    };

    // ------------------------------------------------------------ 子代理日志观测（真实 DSH）
    let watcher = null;
    const childStatusNotified = new Set();
    const childDoneNotified = new Set();
    const nameForChild = (sessionId, label) => {
      let entry = findTeam((t) => t.sessionId === sessionId);
      if (entry) return entry;
      let pending = null;
      if (label) pending = pendingSubagents.find((p) => !p.consumed && p.description === label);
      if (!pending && label) pending = pendingSubagents.find((p) => !p.consumed && excerpt(p.description, 200) === excerpt(label, 200));
      if (!pending) pending = pendingSubagents.find((p) => !p.consumed);
      if (pending) {
        pending.consumed = true;
        entry = upsertTeam({ key: pending.name, name: pending.name, description: pending.description || label || '', sessionId, status: 'running', activity: '开始干活…', startedAt: nowIso(), endedAt: null });
        return entry;
      }
      const name = `agent-${sessionId.slice(0, 6)}`;
      return upsertTeam({ key: name, name, description: label || '', sessionId, status: 'running', activity: '开始干活…', startedAt: nowIso(), endedAt: null });
    };

    const onChildUpdate = (child) => {
      const entry = findTeam((t) => t.sessionId === child.sessionId) || nameForChild(child.sessionId, child.label);
      if (!entry) return;
      if (child.label && !entry.description) entry.description = child.label;
      if (child.label) entry.label = child.label;
      const newStatus = child.status === 'done' ? 'done' : child.status === 'failed' ? 'failed' : 'running';
      const changed = entry.status !== newStatus;
      entry.status = newStatus;
      if (newStatus === 'done' || newStatus === 'failed') {
        if (!entry.endedAt) entry.endedAt = nowIso();
        entry.activity = newStatus === 'done' ? '完成，已交回结果' : '中途出错，已交回状态';
        if (changed) {
          emit({ type: 'subagent', event: newStatus === 'done' ? 'done' : 'failed', name: entry.name, description: entry.description, sessionId: child.sessionId, status: newStatus });
        }
      }
      if (!childStatusNotified.has(child.sessionId)) {
        childStatusNotified.add(child.sessionId);
        emit({ type: 'subagent', event: 'spawned', name: entry.name, description: entry.description, sessionId: child.sessionId, status: entry.status });
        entry.activity = '开始干活…';
      }
      queueTeamFlush();
    };

    const onChildEvent = (ev) => {
      const entry = nameForChild(ev.sessionId, '');
      const name = entry?.name || ev.sessionId;
      const actorType = 'subagent';
      if (ev.type === 'thinking') {
        emit({ type: 'thinking', actor: name, actorType, text: ev.text || '' });
        if (entry) { entry.activity = `思考中：${excerpt(ev.text, 46)}`; queueTeamFlush(); }
      } else if (ev.type === 'text') {
        emit({ type: 'text', actor: name, actorType, text: ev.text || '' });
        if (entry) { entry.summary = excerpt(ev.text, 400); entry.activity = `说：${excerpt(ev.text, 44)}`; queueTeamFlush(); }
      } else if (ev.type === 'tool_call') {
        emit({ type: 'tool_call', actor: name, actorType, callId: ev.callId, tool: ev.tool, input: ev.input, summary: describeTool(ev.tool, ev.input) });
        if (entry) { entry.activity = `正在${describeTool(ev.tool, ev.input)}`; queueTeamFlush(); }
      } else if (ev.type === 'tool_result') {
        emit({ type: 'tool_result', actor: name, actorType, callId: ev.callId, status: ev.status, result: ev.result || '', error: ev.error || null });
      }
    };

    // ------------------------------------------------------------ 调一次 DSH 代理
    const callAgent = async ({ stage, prompt, writeMode, resumeSessionId, timeoutMs, auditRound = 0 }) => {
      const stamp = stampForFile();
      const rawLog = path.join(logsDir, `${stamp}-${stage}${auditRound ? '-r' + auditRound : ''}.ndjson`);
      fs.writeFileSync(rawLog, '');
      const label = stage === 'audit' ? '独立复审员开始只读核对' : stage === 'revise' ? '阿蓝按意见返修中' : (flow === 'quick' ? '阿蓝直接开工' : '阿蓝拆解任务、指挥小队');
      if (stage === 'audit') {
        upsertTeam({ key: 'auditor', name: 'auditor', description: '独立复审员 · 只读核对、只认证据', status: 'running', activity: auditRound > 1 ? `第 ${auditRound} 轮独立复审…` : '开始只读核对交付物…', summary: '', startedAt: nowIso(), endedAt: null, callId: `audit-${auditRound}` });
        flushTeam();
      }
      emit({ type: 'stage', stage, label });
      const started = Date.now();
      let localLeadSession = resumeSessionId || null;

      const handle = engineStart({
        config, prompt, cwd: stage === 'audit' ? status.project : status.project,
        addDirs: [jobDir], mode: writeMode ? 'workspace-write' : 'read-only',
        resumeSessionId: resumeSessionId || null, timeoutMs,
        mock: { jobDir, project: status.project, flow, stage, auditRound, title: status.title, mode },
        onEvent: (ev, rawLine) => {
          if (rawLine) { try { fs.appendFileSync(rawLog, rawLine + '\n'); } catch { /* 忽略 */ } }
          if (ev.type === 'session' && ev.sessionId) {
            if (stage !== 'audit') {
              leadSessionId = ev.sessionId;
              if (status.sessionId !== ev.sessionId) { status.sessionId = ev.sessionId; try { writeStatus(id, { sessionId: ev.sessionId }); } catch { /* 忽略 */ } }
              if (!isMock && !watcher) {
                watcher = createSessionWatcher({ dshHome: dshHome(config), getLeadSessionId: () => leadSessionId, startedAt, onChildEvent, onChildUpdate });
              }
            }
          }
          handleParentEvent(stage, ev);
        },
      });
      cleanup = () => { try { handle.kill(); } catch { /* 忽略 */ } try { watcher?.stop(); } catch { /* 忽略 */ } };
      const result = await handle.promise;
      try { watcher?.stop(); } catch { /* 忽略 */ }
      watcher = null;
      cleanup = () => {};
      if (teamDirty) flushTeam();
      result.durationMs = Date.now() - started;

      if (stage === 'audit') {
        const entry = findTeam((t) => t.key === 'auditor');
        if (entry) {
          const verdict = parseVerdict(result.text || '');
          entry.status = result.ok ? 'done' : 'failed';
          entry.endedAt = nowIso();
          entry.activity = result.ok ? (verdict === 'PASS' ? '复审通过：判定 PASS' : verdict === 'FAIL' ? '复审未通过：判定 FAIL' : '复审完成，但没给出明确判定') : '复审过程出错';
          entry.summary = excerpt(result.text || result.error || '', 400);
          flushTeam();
        }
      }
      // 主代理结束后，把还没收到结束信号的队员状态归置一下（避免界面一直转圈）
      if (stage !== 'audit') {
        for (const p of pendingSubagents) {
          const entry = findTeam((t) => t.callId === p.callId);
          if (entry && (entry.status === 'running' || entry.status === 'starting')) {
            entry.status = result.ok ? 'done' : 'failed';
            if (!entry.endedAt) entry.endedAt = nowIso();
            entry.activity = result.ok ? '已结束（由主代理收尾）' : '主代理异常结束';
            queueTeamFlush();
          }
        }
        flushTeam();
      }
      return result;
    };

    // ------------------------------------------------------------ 失败处理
    const failJob = (message) => {
      try { flushTeam(); } catch { /* 忽略 */ }
      const s = writeStatus(id, { state: 'failed', owner: '用户', error: message, endedAt: nowIso(), usage: status.usage || null });
      lastState = s.state;
      emit({ type: 'job_error', state: 'failed', error: message });
      return { ok: false, state: 'failed', error: message };
    };

    const writeFinal = (text) => {
      finalText = text || '';
      fs.writeFileSync(path.join(jobDir, 'final.md'), finalText + '\n');
    };

    const finishReviewed = (stageName, extra = {}) => {
      const reviewText = readTextIfExists(path.join(jobDir, '20-review.md'));
      const verdict = parseVerdict(reviewText);
      try { flushTeam(); } catch { /* 忽略 */ }
      const s = writeStatus(id, { state: 'reviewed', owner: '用户', verdict, endedAt: nowIso(), usage: status.usage || null, ...extra });
      lastState = s.state;
      let snap = null;
      try { snap = snapshotHistory(id, extra.snapshotStage || 'delivered'); } catch { /* 忽略 */ }
      emit({ type: 'job_done', state: 'reviewed', verdict, snapshot: snap, text: finalText });
      return { ok: true, state: 'reviewed', verdict };
    };

    // ------------------------------------------------------------ 独立复审 + 自动返修（仅 full）
    const auditLoop = async (sessionId) => {
      const maxRounds = Math.max(0, Number(config.audit?.maxRounds ?? 2));
      let attempt = 0;
      let currentSession = sessionId;
      while (true) {
        attempt++;
        const sReview = writeStatus(id, { state: 'review', owner: '阿蓝 · 独立复审' });
        void sReview;
        emit({ type: 'review_start', round: attempt });
        const prompt = buildAuditPrompt({ jobDir, project: status.project, title: status.title });
        const r = await callAgent({ stage: 'audit', prompt, writeMode: false, resumeSessionId: null, timeoutMs: config.timeoutMs.audit, auditRound: attempt });
        if (!r.ok) {
          emit({ type: 'job_warn', message: `独立复审没跑成：${r.error || '未知错误'}` });
          return finishReviewed('review-error', { verdict: null, error: `独立复审没跑成：${excerpt(r.error || '未知错误', 300)}`, snapshotStage: 'review-error' });
        }
        const reviewText = (r.text || '').trim();
        fs.writeFileSync(path.join(jobDir, '20-review.md'), reviewText + '\n');
        const verdict = parseVerdict(reviewText);
        emit({ type: 'review_result', round: attempt, verdict, text: reviewText });
        try { snapshotHistory(id, `review-r${attempt}`); } catch { /* 忽略 */ }
        if (verdict === 'PASS') {
          writeStatus(id, { verdict: 'PASS', auditRounds: attempt });
          return finishReviewed('delivered', { verdict: 'PASS' });
        }
        if (verdict !== 'FAIL') {
          emit({ type: 'job_warn', message: '独立复审员没有给出明确的「判定: PASS/FAIL」，不自动返修，交给你判断。' });
          return finishReviewed('review-unknown', { verdict: null, error: '独立复审员没有给出明确的 PASS/FAIL 判定，已把复审原文放进过程档案。' });
        }
        writeStatus(id, { verdict: 'FAIL', auditRounds: attempt });
        if (attempt > maxRounds) {
          appendDecision(id, { action: 'revise', reason: `独立复审连续 ${attempt} 轮未通过，已达自动返修上限 ${maxRounds} 轮，转交用户决定`, by: '阿蓝工作台' });
          emit({ type: 'job_warn', message: `独立复审 ${attempt} 轮仍是 FAIL，已达上限，转交你决定。` });
          return finishReviewed('needs-decision', { verdict: 'FAIL', snapshotStage: 'needs-decision', error: `独立复审连续 ${attempt} 轮未通过，已达自动返修上限 ${maxRounds} 轮，转交你决定：可以写意见让阿蓝返修，或写明理由后接受。` });
        }
        appendDecision(id, { action: 'revise', reason: `独立复审第 ${attempt} 轮未通过，自动返修（第 ${attempt}/${maxRounds} 轮）`, by: '阿蓝工作台' });
        emit({ type: 'stage', stage: 'auto-revise', label: `独立复审未通过，自动返修（第 ${attempt}/${maxRounds} 轮）` });
        writeStatus(id, { state: 'impl', owner: '阿蓝', error: null });
        const prompt2 = buildLeadPrompt({ flow, jobDir, project: status.project, title: status.title, mode: 'revise-audit' });
        const r2 = await callAgent({ stage: 'revise', prompt: prompt2, writeMode: true, resumeSessionId: currentSession || undefined, timeoutMs: config.timeoutMs.lead, auditRound: attempt });
        if (!r2.ok) return failJob(r2.error || '阿蓝返修时出错');
        if (r2.sessionId) currentSession = r2.sessionId;
        writeFinal(r2.text);
        try { snapshotHistory(id, `impl-revise-r${attempt}`); } catch { /* 忽略 */ }
      }
    };

    // ------------------------------------------------------------ 主流程
    if (mode === 'revise') {
      const prompt = buildLeadPrompt({ flow, jobDir, project: status.project, title: status.title, mode: 'revise-feedback', feedback });
      const r = await callAgent({ stage: 'revise', prompt, writeMode: true, resumeSessionId: status.sessionId || undefined, timeoutMs: config.timeoutMs.lead });
      if (!r.ok) return failJob(r.error || '返修失败');
      writeFinal(r.text);
      if (flow === 'full') return await auditLoop(r.sessionId || status.sessionId);
      return finishReviewed('revised', { error: null });
    }

    emit({ type: 'stage', stage: 'lead', label: flow === 'quick' ? '阿蓝直接开工' : '阿蓝接手任务' });
    const prompt = buildLeadPrompt({ flow, jobDir, project: status.project, title: status.title });
    const lead = await callAgent({ stage: 'lead', prompt, writeMode: true, timeoutMs: config.timeoutMs.lead });
    if (!lead.ok) return failJob(lead.error || '阿蓝执行失败');
    if (lead.sessionId) { status.sessionId = lead.sessionId; try { writeStatus(id, { sessionId: lead.sessionId }); } catch { /* 忽略 */ } }
    writeFinal(lead.text);
    try { snapshotHistory(id, 'lead'); } catch { /* 忽略 */ }
    if (flow === 'full') return await auditLoop(lead.sessionId);
    return finishReviewed('delivered', { error: null });
  } catch (err) {
    // 意外错误也先把任务落到 failed，别让界面一直转圈
    try {
      const msg = err?.message || String(err);
      writeStatus(id, { state: 'failed', owner: '用户', error: msg, endedAt: nowIso() });
      if (eventsFile) emit({ type: 'job_error', state: 'failed', error: msg });
    } catch { /* 忽略 */ }
    return { ok: false, state: lastState || 'failed', error: err?.message || String(err) };
  } finally {
    try { cleanup(); } catch { /* 忽略 */ }
    try { release(); } catch { /* 忽略 */ }
  }
}

export { excerpt, describeTool };
