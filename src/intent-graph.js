import { intentSignals } from './intent-rules.js';
import { canonicalArgs } from './derive.js';

const FIXED_PROBABILITY = { file: 0.7, followup: 0.55, project: 0.5, search: 0.4 };

function branchesFor(candidate, flags) {
  switch (candidate.capability) {
    case 'workspace.resolve': {
      const branches = [];
      if (flags.project) branches.push('project');
      if (flags.git) branches.push('git');
      return branches.length > 0 ? branches : ['rule'];
    }
    case 'files.list':
      return ['project'];
    case 'git.log':
      return ['git'];
    case 'file.read':
      return candidate.source === 'history' ? ['followup'] : ['file'];
    case 'files.search':
      return ['search'];
    default:
      return ['rule'];
  }
}

function probabilityOf(branchId, flags, fallback) {
  if (branchId === 'git') return flags.recent ? 0.65 : 0.55;
  if (branchId === 'rule') return fallback;
  return FIXED_PROBABILITY[branchId] ?? fallback;
}

export function buildIntentGraph({ text, candidates }) {
  const { flags } = intentSignals(text);
  const branches = new Map();
  const tasks = new Map();

  for (const candidate of candidates ?? []) {
    if (!candidate || typeof candidate.capability !== 'string') continue;
    const taskId = `${candidate.capability}|${canonicalArgs(candidate.arguments ?? {})}`;
    let task = tasks.get(taskId);
    if (!task) {
      task = {
        id: taskId,
        capability: candidate.capability,
        title: candidate.title,
        arguments: candidate.arguments ?? {},
        branches: [],
        branchProbabilities: new Map(),
        dependencies: [],
      };
      tasks.set(taskId, task);
    }

    for (const branchId of branchesFor(candidate, flags)) {
      const probability = probabilityOf(branchId, flags, candidate.confidence ?? 0.5);
      const previous = task.branchProbabilities.get(branchId) ?? 0;
      if (probability > previous) task.branchProbabilities.set(branchId, probability);
      if (!branches.has(branchId)) {
        branches.set(branchId, { id: branchId, probability, tasks: [] });
      }
      const branch = branches.get(branchId);
      branch.probability = Math.max(branch.probability, probability);
      if (!branch.tasks.includes(taskId)) branch.tasks.push(taskId);
    }
  }

  for (const task of tasks.values()) {
    const probabilities = [...task.branchProbabilities.values()];
    task.branches = [...task.branchProbabilities.keys()];
    task.probability =
      Math.round(
        (1 - probabilities.reduce((miss, probability) => miss * (1 - probability), 1)) * 1000,
      ) / 1000;
    delete task.branchProbabilities;
  }

  const workspace = [...tasks.values()].find((task) => task.capability === 'workspace.resolve');
  if (workspace) {
    for (const task of tasks.values()) {
      if (task.capability === 'files.list' || task.capability === 'git.log') {
        task.dependencies = [workspace.id];
      }
    }
  }

  const sortedTasks = [...tasks.values()].sort((a, b) => b.probability - a.probability);
  return {
    branches: [...branches.values()],
    tasks: sortedTasks.map((task) => ({
      id: task.id,
      capability: task.capability,
      title: task.title,
      arguments: task.arguments,
      branches: task.branches,
      probability: task.probability,
      dependencies: task.dependencies,
      status: 'planned',
    })),
  };
}
