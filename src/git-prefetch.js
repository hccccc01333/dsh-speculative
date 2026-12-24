import { speculation } from './prefetch.js';
import { gitHead, planPwshGitLog } from './git-log.js';
import { sha256Text } from './hash.js';

export function createGitPrefetcher({
  tools,
  scheduler = null,
  getAgent,
  workingDirectory,
  audit = () => {},
  onStored = () => {},
  onFailure = null,
  timeoutMs = 3000,
  now = () => Date.now(),
  gitHeadFn = gitHead,
}) {
  const active = new Map();
  let sequence = 0;
  const counters = { scheduled: 0, ok: 0, failed: 0, skipped: 0, cancelled: 0, stale: 0, error: 0 };

  function cancel(sessionId) {
    const current = active.get(sessionId);
    if (!current) return;
    active.delete(sessionId);
    current.controller.abort();
  }

  function report(event) {
    if (event?.outcome && Object.hasOwn(counters, event.outcome)) counters[event.outcome] += 1;
    audit(event);
  }

  function schedule(snapshot, candidates) {
    const sessionId = snapshot?.sessionId;
    if (typeof sessionId !== 'string' || sessionId.length === 0) return;
    cancel(sessionId);
    const target = (candidates ?? []).find((candidate) => candidate?.capability === 'git.log');
    if (!target) return;
    const requestedLimit =
      Number.isInteger(target.arguments?.limit) && target.arguments.limit >= 1 && target.arguments.limit <= 50
        ? target.arguments.limit
        : 20;
    const agent = getAgent?.(sessionId);
    if (!agent || !tools || !workingDirectory) return;

    const controller = new AbortController();
    active.set(sessionId, { controller });
    counters.scheduled += 1;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
    signal.addEventListener(
      'abort',
      () => {
        const current = active.get(sessionId);
        if (current && current.controller === controller) active.delete(sessionId);
      },
      { once: true },
    );
    void run(sessionId, agent, signal, controller, requestedLimit, snapshot).catch(() => {
      const current = active.get(sessionId);
      if (current && current.controller === controller) active.delete(sessionId);
    });
  }

  async function run(sessionId, agent, signal, controller, limit, snapshot) {
    const startedAt = now();
    let cwd = null;
    const finish = () => {
      const current = active.get(sessionId);
      if (current && current.controller === controller) active.delete(sessionId);
    };
    const target = () => sha256Text(cwd ?? '').slice(0, 12);

    try {
      cwd = await workingDirectory.ensure(agent, signal);
    } catch {
      cwd = null;
    }
    if (signal.aborted) {
      report({ event: 'git-prefetch', outcome: 'cancelled', ms: now() - startedAt });
      finish();
      return;
    }
    if (typeof cwd !== 'string' || cwd.length === 0) {
      report({ event: 'git-prefetch', outcome: 'skipped', reason: 'no-cwd' });
      finish();
      return;
    }

    const head = await gitHeadFn(cwd, signal);
    if (signal.aborted) {
      report({ event: 'git-prefetch', outcome: 'cancelled', target: target(), ms: now() - startedAt });
      finish();
      return;
    }
    if (!head) {
      report({ event: 'git-prefetch', outcome: 'skipped', reason: 'not-a-git-worktree', target: target() });
      finish();
      return;
    }

    const definition = tools.get?.('pwsh', agent);
    if (!definition || definition.name !== 'pwsh') {
      report({ event: 'git-prefetch', outcome: 'skipped', reason: 'no-pwsh-tool', target: target() });
      finish();
      return;
    }

    const args = {
      description: 'Show recent git commits',
      command: `git log -${limit} --oneline`,
    };
    const allowedPlan = planPwshGitLog(args, cwd);
    if (!allowedPlan) {
      report({ event: 'git-prefetch', outcome: 'skipped', reason: 'plan-rejected', target: target() });
      finish();
      return;
    }

    const call = {
      type: 'tool-call',
      id: `spec_git_${++sequence}_${Date.now()}`,
      name: 'pwsh',
      arguments: JSON.stringify(args),
    };
    let batch;
    try {
      const scope = {
        agentId: agent.id,
        allows: (exec) =>
          exec.name === 'pwsh' &&
          planPwshGitLog(exec.arguments, cwd)?.plan.key === allowedPlan.plan.key,
      };
      const run = (runSignal) =>
        speculation.run(scope, () => tools.execute({ calls: [call], signal: runSignal, agent }));
      batch = scheduler
        ? await scheduler.submit({
            priority: 'background',
            run: (jobSignal) => {
              if (signal.aborted) throw new Error('tool execution aborted');
              const combined = typeof AbortSignal.any === 'function'
                ? AbortSignal.any([signal, jobSignal])
                : signal;
              return run(combined);
            },
          })
        : await run(signal);
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || /timed out|timeout/i.test(String(error?.message ?? ''));
      if (timedOut && typeof onFailure === 'function') {
        try { onFailure({ failure: 'tool-timeout', sessionId }); } catch { /* best-effort */ }
      }
      const interrupted = signal.aborted
        || (typeof error?.message === 'string' && /preempted|cancelled|aborted/i.test(error.message));
      report({
        event: 'git-prefetch',
        outcome: interrupted ? 'cancelled' : 'error',
        reason: error?.name ?? 'error',
        target: target(),
        ms: now() - startedAt,
      });
      finish();
      return;
    }

    if (controller.signal.aborted || signal.aborted) {
      report({ event: 'git-prefetch', outcome: 'stale', target: target(), ms: now() - startedAt });
      finish();
      return;
    }
    const result = batch?.results?.[0]?.result;
    if (result && result.isError === false && typeof onStored === 'function') {
      try {
        let head = null;
        try {
          head = await gitHeadFn(cwd, signal);
        } catch {
          head = null;
        }
        await onStored({ agent, snapshot, limit, result, cwd, head, planKey: allowedPlan?.plan?.key });
      } catch {
        // Staging a git prefetch result is best-effort and never changes tool output.
      }
    }
    report({
      event: 'git-prefetch',
      outcome: result && result.isError === false ? 'ok' : 'failed',
      target: target(),
      ms: now() - startedAt,
    });
    finish();
  }

  return { schedule, cancel, size: () => active.size, stats: () => ({ ...counters, active: active.size }) };
}
