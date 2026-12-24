export type ToolCategory = 'filesystem' | 'git' | 'search' | 'project' | 'knowledge' | 'mcp';

export interface ReadOnlyToolPolicy {
  readonly name: string;
  readonly category: ToolCategory;
  readonly riskLevel: number;
  readonly requiredSlots?: readonly string[];
  readonly validate?: (args: Readonly<Record<string, unknown>>) => boolean;
}

export interface ToolAuthorizationDecision {
  readonly allowed: boolean;
  readonly reason: string;
  readonly riskLevel: number;
  readonly category?: ToolCategory;
  readonly requiredSlots?: readonly string[];
}

const DENIED_NAMES = new Set([
  'pwsh', 'bash', 'shell', 'terminal', 'exec', 'run_code',
  'write', 'edit', 'delete', 'remove', 'create', 'move', 'rename',
  'write_file', 'edit_file', 'delete_file',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringPresent(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function onlyKeys(args: Readonly<Record<string, unknown>>, allowed: readonly string[]): boolean {
  return Object.keys(args).every((key) => allowed.includes(key));
}

function defaultPolicies(): ReadOnlyToolPolicy[] {
  return [
    {
      name: 'read',
      category: 'filesystem',
      riskLevel: 0.05,
      requiredSlots: ['file_path'],
      validate: (args) => stringPresent(args.file_path) && onlyKeys(args, ['file_path', 'offset', 'limit']),
    },
    {
      name: 'grep',
      category: 'search',
      riskLevel: 0.1,
      requiredSlots: ['pattern'],
      validate: (args) => stringPresent(args.pattern),
    },
    {
      name: 'glob',
      category: 'filesystem',
      riskLevel: 0.05,
      requiredSlots: ['pattern'],
      validate: (args) => stringPresent(args.pattern),
    },
    {
      name: 'files.list',
      category: 'filesystem',
      riskLevel: 0.05,
      requiredSlots: [],
      validate: (args) => isPlainObject(args),
    },
    {
      name: 'git.log',
      category: 'git',
      riskLevel: 0.1,
      requiredSlots: [],
      validate: (args) => isPlainObject(args),
    },
    {
      name: 'git.status',
      category: 'git',
      riskLevel: 0.1,
      requiredSlots: [],
      validate: (args) => isPlainObject(args),
    },
    {
      name: 'git.diff',
      category: 'git',
      riskLevel: 0.1,
      requiredSlots: [],
      validate: (args) => isPlainObject(args),
    },
    {
      name: 'git.show',
      category: 'git',
      riskLevel: 0.1,
      requiredSlots: [],
      validate: (args) => isPlainObject(args),
    },
    {
      name: 'workspace.resolve',
      category: 'project',
      riskLevel: 0.02,
      requiredSlots: [],
      validate: (args) => isPlainObject(args),
    },
  ];
}

/**
 * Explicit allow-list for speculative read-only tool execution. Unknown
 * tools, generic shell, and write/edit/delete tools are denied by default.
 * MCP tools must be registered explicitly with their own category.
 */
export class ReadOnlyToolRegistry {
  #policies = new Map<string, ReadOnlyToolPolicy>();

  constructor(entries: readonly ReadOnlyToolPolicy[] = []) {
    for (const policy of defaultPolicies()) this.register(policy);
    for (const policy of entries) this.register(policy);
  }

  register(policy: ReadOnlyToolPolicy): void {
    if (!policy || typeof policy.name !== 'string' || policy.name.length === 0) throw new TypeError('tool name required');
    if (DENIED_NAMES.has(policy.name)) throw new Error(`tool is not read-only eligible: ${policy.name}`);
    if (typeof policy.riskLevel !== 'number' || !Number.isFinite(policy.riskLevel) || policy.riskLevel < 0 || policy.riskLevel > 1) {
      throw new TypeError('riskLevel must be within [0, 1]');
    }
    if (!['filesystem', 'git', 'search', 'project', 'knowledge', 'mcp'].includes(policy.category)) {
      throw new TypeError(`unknown tool category: ${String(policy.category)}`);
    }
    if (this.#policies.has(policy.name)) throw new Error(`tool already registered: ${policy.name}`);
    this.#policies.set(policy.name, { ...policy, requiredSlots: [...(policy.requiredSlots ?? [])] });
  }

  unregister(name: string): boolean {
    return this.#policies.delete(name);
  }

  get(name: string): ReadOnlyToolPolicy | null {
    const policy = this.#policies.get(name);
    return policy ? { ...policy, requiredSlots: [...(policy.requiredSlots ?? [])] } : null;
  }

  list(): ReadonlyArray<Pick<ReadOnlyToolPolicy, 'name' | 'category' | 'riskLevel' | 'requiredSlots'>> {
    return [...this.#policies.values()]
      .map((policy) => ({ ...policy, requiredSlots: [...(policy.requiredSlots ?? [])] }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  authorize(name: string, args: unknown): ToolAuthorizationDecision {
    if (typeof name !== 'string' || name.length === 0) return { allowed: false, reason: 'missing-tool-name', riskLevel: 1 };
    if (DENIED_NAMES.has(name)) return { allowed: false, reason: 'shell-or-write-tool-denied', riskLevel: 1 };
    const policy = this.#policies.get(name);
    if (!policy) return { allowed: false, reason: 'tool-not-in-read-only-allowlist', riskLevel: 1 };
    if (!isPlainObject(args)) return { allowed: false, reason: 'invalid-arguments', riskLevel: policy.riskLevel };
    for (const slot of policy.requiredSlots ?? []) {
      if (!stringPresent(args[slot])) {
        return {
          allowed: false,
          reason: `missing-required-slot:${slot}`,
          riskLevel: policy.riskLevel,
          category: policy.category,
          requiredSlots: [...(policy.requiredSlots ?? [])],
        };
      }
    }
    if (typeof policy.validate === 'function') {
      let ok = false;
      try {
        ok = policy.validate(args) === true;
      } catch {
        ok = false;
      }
      if (!ok) {
        return {
          allowed: false,
          reason: 'argument-validation-failed',
          riskLevel: policy.riskLevel,
          category: policy.category,
          requiredSlots: [...(policy.requiredSlots ?? [])],
        };
      }
    }
    return {
      allowed: true,
      reason: 'read-only-allowlist',
      riskLevel: policy.riskLevel,
      category: policy.category,
      requiredSlots: [...(policy.requiredSlots ?? [])],
    };
  }
}
