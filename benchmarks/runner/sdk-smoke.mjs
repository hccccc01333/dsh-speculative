import { spawn } from 'node:child_process';
import path from 'node:path';
const DSH_BIN = process.env.DSH_CLI_BIN || 'D:/deepseekharness/resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const patch = path.resolve(process.env.SDK_PATCH || 'benchmarks/live/specsdk.patch.yml');
const child = spawn(process.execPath, [DSH_BIN, '--profile', 'specsdk', '--patch', patch], { cwd: process.cwd(), windowsHide: true });
let buffer = '', nextId = 1, stderr = '';
const pending = new Map();
const notifications = [];
let sawRunning = false;
const timeout = setTimeout(() => { console.error('timeout'); child.kill(); process.exitCode = 1; }, 150000);
function send(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}
child.stderr.on('data', (d) => { stderr += d.toString(); });
child.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
    if (!line.trim()) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
    } else if (msg.method) {
      notifications.push(msg);
      const ev = msg.method === 'session.event' ? msg.params?.event : null;
      if (ev?.type === 'assistant/message') {
        for (const block of ev.data?.message?.content ?? []) if (block?.type === 'text' && typeof block.text === 'string') assistantTexts.push(block.text);
        const u = ev.data?.usage;
        if (u) for (const key of Object.keys(usage)) usage[key] += Number(u[key]) || 0;
      }
      if (ev?.type === 'tool/call') toolNames.push(ev.data?.name ?? null);
      if (msg.method === 'session.query.completed') smoke.resolveCompleted?.(msg.params);
      if (msg.method === 'session.status') {
        smoke.statuses.push(msg.params);
        if (msg.params?.status === 'running') sawRunning = true;
        if (sawRunning && msg.params?.status === 'idle') smoke.resolveCompleted?.({ finishReason: { kind: 'idle-observed' }, source: 'session.status' });
      }
    }
  }
});
const smoke = { statuses: [], notifications: () => notifications };
const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
const assistantTexts = [], toolNames = [];
let resolveCompleted;
smoke.completed = new Promise((resolve) => { resolveCompleted = resolve; smoke.resolveCompleted = resolve; });
const started = Date.now();
try {
  const init = await send('initialize', { cwd: process.cwd(), provider: 'opendesign-go', model: 'deepseek-v4.1-flash-eco-1214', reasoningEffort: 'low' });
  console.log('init', JSON.stringify(init), 'ms', Date.now() - started);
  const sessionId = `sdk-smoke-${Date.now()}`;
  const receipt = await send('session/query', { sessionId, contentBlocks: [{ type: 'text', text: process.argv[2] || 'Reply with exactly: hello' }] });
  console.log('query-receipt', JSON.stringify(receipt), 'ms', Date.now() - started);
  const completed = await Promise.race([smoke.completed, new Promise((_, reject) => setTimeout(() => reject(new Error('query timeout')), 90000))]);
  console.log('completed', JSON.stringify(completed), 'ms', Date.now() - started);
  const types = notifications.map((n) => n.method);
  console.log('notifications', JSON.stringify(types));
  console.log('assistant', JSON.stringify(assistantTexts.join('')), 'usage', JSON.stringify(usage), 'tools', JSON.stringify(toolNames));
  if (process.env.SDK_DEBUG) console.log('debug', notifications.filter((n) => n.method === 'session.event').slice(-6).map((n) => JSON.stringify(n.params).slice(0, 700)).join('\n'));
  await send('shutdown', {});
  clearTimeout(timeout);
  child.stdin.end();
  child.kill();
  process.exitCode = ['completed', 'idle-observed'].includes(completed?.finishReason?.kind) ? 0 : 1;
} catch (error) {
  clearTimeout(timeout);
  console.error('error', String(error.message).slice(0, 500), stderr.slice(-500), JSON.stringify(notifications.map((n) => n.method).slice(-20)), JSON.stringify(smoke.statuses.slice(-4)));
  child.kill();
  process.exitCode = 1;
}
