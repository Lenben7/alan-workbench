/**
 * Mock 引擎：不调用任何模型，只用来跑通测试、离线演示界面。
 * 它模拟的是「事件流 + 落盘文件」的外形：真实任务默认走 dsh.mjs。
 * 任何时候界面/状态里都会带 mock 标记（status.mock = true），不会冒充真实 AI 产出。
 */
import fs from 'node:fs';
import path from 'node:path';

function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

const DEMO_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>阿蓝工作台 · Mock 演示页</title>
<style>
  html,body{margin:0;height:100%;background:#070b18;color:#e8eefc;font-family:"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden}
  canvas{position:fixed;inset:0;width:100%;height:100%}
  .card{position:relative;z-index:1;max-width:560px;margin:12vh auto 0;padding:36px 38px;border:1px solid rgba(124,196,255,.25);border-radius:24px;background:rgba(14,22,44,.72);backdrop-filter:blur(12px);text-align:center;box-shadow:0 24px 80px rgba(0,0,0,.45)}
  h1{margin:0 0 10px;font-size:28px;background:linear-gradient(90deg,#8fd0ff,#b9a7ff);-webkit-background-clip:text;color:transparent}
  p{color:#9fb3d9;line-height:1.8;margin:8px 0}
  .tag{display:inline-block;margin-bottom:14px;padding:4px 12px;border-radius:999px;font-size:12px;background:rgba(251,191,36,.14);color:#fbbf24;border:1px solid rgba(251,191,36,.3)}
  button{margin-top:18px;padding:10px 22px;border-radius:999px;border:0;cursor:pointer;font-size:14px;color:#06122a;background:linear-gradient(135deg,#8fd0ff,#b9a7ff);font-weight:700}
  small{display:block;margin-top:14px;color:#62749b}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div class="card">
  <span class="tag">MOCK 演示产物 · 不是真实 AI 生成</span>
  <h1>阿蓝工作台 · 界面演示页</h1>
  <p>这张页面由 Mock 引擎写出，用来离线验证交付物预览、文件列表与验收流程。</p>
  <p>真实任务请把模式切回 DSH 引擎，阿蓝会真的派子代理动手。</p>
  <button id="b">点我看星星 ✨</button>
  <small id="s">已经点了 0 次</small>
</div>
<script>
  const cv = document.getElementById('c'), ctx = cv.getContext('2d');
  let W, H, stars = [];
  function resize() { W = cv.width = innerWidth; H = cv.height = innerHeight; stars = Array.from({length: 140}, () => ({x: Math.random()*W, y: Math.random()*H, r: Math.random()*1.6+0.3, p: Math.random()*6.28, s: Math.random()*0.02+0.005})); }
  addEventListener('resize', resize); resize();
  function loop() { ctx.clearRect(0,0,W,H); const g = ctx.createRadialGradient(W*0.7,H*0.2,0,W*0.7,H*0.2,W*0.8); g.addColorStop(0,'rgba(60,90,180,.22)'); g.addColorStop(1,'rgba(7,11,24,0)'); ctx.fillStyle = g; ctx.fillRect(0,0,W,H); for (const st of stars) { st.p += st.s; const a = 0.35 + 0.45 * Math.sin(st.p); ctx.beginPath(); ctx.arc(st.x, st.y, st.r, 0, 6.283); ctx.fillStyle = 'rgba(160,205,255,' + a.toFixed(2) + ')'; ctx.fill(); } requestAnimationFrame(loop); }
  loop();
  let n = 0; document.getElementById('b').onclick = () => { n++; document.getElementById('s').textContent = '已经点了 ' + n + ' 次 ✨'; };
</script>
</body>
</html>
`;

function writeFile(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }

export function startMock(opts) {
  const ctx = opts.mock || {};
  const gap = Math.max(0, Number(process.env.ALAN_MOCK_DELAY ?? 220));
  const killed = { v: false };
  const sessionId = opts.resumeSessionId || `mock-${ctx.stage || 'lead'}-${Math.random().toString(36).slice(2, 10)}`;
  const started = Date.now();
  const emit = (ev) => { if (!killed.v) { try { opts.onEvent?.(ev); } catch { /* 忽略 */ } } };
  const actorEvent = (payload) => emit({ type: 'mock_event', payload });

  const promise = (async () => {
    await delay(gap);
    if (killed.v) return { ok: false, cancelled: true, error: '已手动停止。', code: -1, sessionId, text: '', final: null, stderr: '', durationMs: Date.now() - started };
    emit({ type: 'session', sessionId, cwd: ctx.project || opts.cwd });
    const finish = (text) => {
      emit({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } });
      emit({ type: 'final', sessionId, reason: { kind: 'completed' }, text });
      return { ok: true, code: 0, sessionId, final: { type: 'final', sessionId, reason: { kind: 'completed' }, text }, text, reason: { kind: 'completed' }, error: '', stderr: '', cancelled: false, durationMs: Date.now() - started };
    };

    const jobDir = ctx.jobDir;
    const project = ctx.project;
    const stage = ctx.stage || 'lead';
    const flow = ctx.flow || 'team';
    const title = ctx.title || '演示任务';

    if (opts.mode === 'read-only' || stage === 'audit') {
      emit({ type: 'status', phase: 'turn_start', turn: 1 });
      emit({ type: 'thinking', text: '（Mock 复审）先看规格和交付说明，再打开产物核对。' });
      emit({ type: 'tool_call', callId: 'm-a1', tool: 'read', input: { file_path: path.join(jobDir, '00-spec.md') } });
      emit({ type: 'tool_result', callId: 'm-a1', status: 'completed', result: '（Mock）已读规格' });
      await delay(gap);
      if (killed.v) return { ok: false, cancelled: true, error: '已手动停止。', code: -1, sessionId, text: '', final: null, stderr: '', durationMs: Date.now() - started };
      const fail = process.env.ALAN_MOCK_AUDIT_FAIL === '1' && (ctx.auditRound || 1) === 1;
      const text = fail
        ? '判定: FAIL\n\n## 逐条验收\n- [不过] 演示页面可打开：Mock 首轮模拟「还差一点」\n\n## 问题清单\n- [阻断] index.html：Mock 首轮复审要求的示例改进还没做 → 按意见补上\n\n## 未验证项\n- 无（这是 Mock 引擎的模拟复审）'
        : '判定: PASS\n\n## 逐条验收\n- [过] 交付物存在且可打开：已核对 index.html（Mock 演示产物）\n\n## 问题清单\n- 无\n\n## 未验证项\n- 这是 Mock 引擎的模拟复审，未做真实逐项核对';
      emit({ type: 'text', text });
      return finish(text);
    }

    emit({ type: 'status', phase: 'turn_start', turn: 1 });
    emit({ type: 'thinking', text: '（Mock）先读需求，想想要交付什么，再动手。' });

    if (flow === 'quick') {
      emit({ type: 'tool_call', callId: 'm-w1', tool: 'write', input: { file_path: path.join(project, 'index.html'), content: '（Mock 演示页面）' } });
      writeFile(path.join(project, 'index.html'), DEMO_HTML);
      emit({ type: 'tool_result', callId: 'm-w1', status: 'completed', result: '<path>index.html</path>\nCreated file' });
      await delay(gap);
      writeFile(path.join(jobDir, '10-impl.md'), `# 交付说明（Mock）\n\n- 交付文件：${path.join(project, 'index.html')}\n- 验证方式：Mock 引擎写入成功（非真实 AI 验证）\n- 已知限制：这是离线演示产物\n`);
      const text = '这是 **Mock 引擎** 的演示交付：\n\n- 已写入 `index.html`（一个能点的星空小页面）\n- ⚠️ 这不是真实 AI 生成的内容，只用于离线验证工作台流程\n\n想跑真实任务，请把引擎切回 DSH。';
      emit({ type: 'text', text });
      return finish(text);
    }

    // team / full
    const isRevise = stage === 'revise';
    emit({ type: 'thinking', text: '（Mock）拆成几块：页面实现、文案与审查。并行派给子代理。' });
    emit({ type: 'tool_call', callId: 'm-spec', tool: 'write', input: { file_path: path.join(jobDir, '00-spec.md'), content: '（Mock 规格）' } });
    writeFile(path.join(jobDir, '00-spec.md'), `# ${title} · 规格（Mock）\n\n> ⚠️ 这份规格由 Mock 引擎生成，仅用于离线演示工作台流程。\n\n## 目标\n用一个能交互的单页演示阿蓝工作台的交付与预览流程。\n\n## 交付物\n- ${path.join(project, 'index.html')}\n\n## 验收标准\n1. index.html 能用浏览器打开且无报错\n2. 页面有可见标题、说明和一个可点击的按钮\n3. 页面明确标注这是 Mock 演示产物\n\n## 明确不做的事\n- 不调用真实模型、不做真实业务功能\n\n## 假设\n- 这是 Mock 引擎下的演示任务\n\n## 分工\n| 子代理 | 职责 | 可写范围 |\n|---|---|---|\n| builder-a | 实现页面结构与交互 | index.html |\n| builder-b | 写使用说明 | README.md |\n| reviewer | 只读核对并写审查报告 | 20-review.md |\n`);
    emit({ type: 'tool_result', callId: 'm-spec', status: 'completed', result: 'Created 00-spec.md' });
    emit({ type: 'tool_call', callId: 'm-sub-1', tool: 'subagent', input: { name: 'builder-a', description: '实现演示页面', prompt: '（Mock）写 index.html' } });
    emit({ type: 'tool_result', callId: 'm-sub-1', status: 'completed', result: 'started subagent builder-a' });
    emit({ type: 'mock_child', name: 'builder-a', label: '实现演示页面', phase: 'started' });
    emit({ type: 'tool_call', callId: 'm-sub-2', tool: 'subagent', input: { name: 'builder-b', description: '编写使用说明', prompt: '（Mock）写 README.md' } });
    emit({ type: 'tool_result', callId: 'm-sub-2', status: 'completed', result: 'started subagent builder-b' });
    emit({ type: 'mock_child', name: 'builder-b', label: '编写使用说明', phase: 'started' });
    await delay(gap);
    actorEvent({ type: 'thinking', actor: 'builder-a', actorType: 'subagent', text: '（Mock 子代理）先写一个能跑的页面骨架，再补星空和按钮。' });
    actorEvent({ type: 'tool_call', actor: 'builder-a', actorType: 'subagent', callId: 'm-a-w1', tool: 'write', input: { file_path: path.join(project, 'index.html') }, summary: `写入 ${path.join(project, 'index.html')}` });
    writeFile(path.join(project, 'index.html'), DEMO_HTML);
    actorEvent({ type: 'tool_result', actor: 'builder-a', actorType: 'subagent', callId: 'm-a-w1', status: 'completed', result: 'Created file' });
    actorEvent({ type: 'text', actor: 'builder-a', actorType: 'subagent', text: '演示页面写好了，标题、说明、按钮和星空都在。' });
    emit({ type: 'mock_child', name: 'builder-a', label: '实现演示页面', phase: 'done' });
    await delay(gap);
    actorEvent({ type: 'thinking', actor: 'builder-b', actorType: 'subagent', text: '（Mock 子代理）说明要短，告诉用户怎么打开、这是演示产物。' });
    actorEvent({ type: 'tool_call', actor: 'builder-b', actorType: 'subagent', callId: 'm-b-w1', tool: 'write', input: { file_path: path.join(project, 'README.md') }, summary: `写入 ${path.join(project, 'README.md')}` });
    writeFile(path.join(project, 'README.md'), `# ${title}\n\n> 这是 Mock 引擎生成的演示交付物，不是真实 AI 作品。\n\n## 怎么打开\n双击 index.html，或在阿蓝工作台里点「预览」。\n`);
    actorEvent({ type: 'tool_result', actor: 'builder-b', actorType: 'subagent', callId: 'm-b-w1', status: 'completed', result: 'Created file' });
    actorEvent({ type: 'text', actor: 'builder-b', actorType: 'subagent', text: '使用说明 README.md 已写好。' });
    emit({ type: 'mock_child', name: 'builder-b', label: '编写使用说明', phase: 'done' });
    await delay(gap);
    emit({ type: 'tool_call', callId: 'm-sub-3', tool: 'subagent', input: { name: 'reviewer', description: '独立审查交付物', prompt: '（Mock）只读核对' } });
    emit({ type: 'mock_child', name: 'reviewer', label: '独立审查交付物', phase: 'started' });
    emit({ type: 'mock_child', name: 'reviewer', label: '独立审查交付物', phase: 'done' });
    emit({ type: 'tool_result', callId: 'm-sub-3', status: 'completed', result: '（Mock）审查完成：判定 PASS' });
    const review = '判定: PASS\n\n## 逐条验收\n- [过] index.html 存在且可打开：已写入页面骨架与交互（Mock）\n- [过] 页面有标题、说明、按钮：都有\n- [过] 明确标注 Mock 演示产物：页面顶部有标注\n\n## 问题清单\n- [建议] 这是 Mock 引擎的模拟审查，不是真实逐项核对\n\n## 未验证项\n- 无';
    writeFile(path.join(jobDir, '20-review.md'), review + '\n');
    writeFile(path.join(jobDir, '10-impl.md'), `# 交付说明（Mock${isRevise ? ' · 返修' : ''}）\n\n> ⚠️ Mock 引擎生成，仅用于离线演示。\n\n## 交付文件\n- ${path.join(project, 'index.html')}\n- ${path.join(project, 'README.md')}\n\n## 怎么验证\n- Mock 引擎写入成功\n\n## 分工完成情况\n| 子代理 | 结果 |\n|---|---|\n| builder-a | 完成演示页面 |\n| builder-b | 完成使用说明 |\n| reviewer | 审查通过（Mock） |\n\n## 已知限制\n- 这不是真实 AI 产出，页面内容与用户的具体需求无关\n`);
    const text = `## 交付完成（Mock 演示）\n\n我们的小队做出了一个演示页面：\n\n- \`index.html\`：深蓝星空背景的小卡片，有一个「点我看星星 ✨」按钮\n- \`README.md\`：一句话说明怎么打开\n\n### 怎么用\n在右侧「产出文件」里点 **预览**，或直接双击工作目录里的 index.html。\n\n### 验证了什么\n- builder-a 写入了页面，builder-b 写了说明，reviewer 对照验收标准检查后给出 **判定: PASS**（以上均为 Mock 模拟）\n\n> ⚠️ 这是 **Mock 引擎** 的离线演示产物，不是真实 AI 生成的内容。真实任务请让阿蓝开工。`;
    emit({ type: 'text', text });
    return finish(text);
  })();

  return {
    promise,
    kill() { killed.v = true; },
    pid: undefined,
  };
}
