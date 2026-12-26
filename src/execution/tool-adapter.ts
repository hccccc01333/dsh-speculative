import { ReadOnlyToolRegistry } from './read-only-registry.ts';
import type { ToolAuthorizationDecision } from './read-only-registry.ts';
import { AsyncScheduler } from './scheduler.ts';
import type { JobPriority } from './scheduler.ts';
import { speculation } from '../prefetch.js';
import { SideEffectBoundary } from '../verification/rollback.ts';

export interface DshToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly requiredSlots: readonly string[];
}

export interface DshToolRequest {
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface DshToolExecuteOptions {
  readonly onStart?: () => void;
  readonly agent?: unknown;
  readonly log?: { readonly turn: number; readonly step: number };
  readonly toolStep?: unknown;
}

export interface DshToolAdapterOptions {
  readonly tools: {
    execute(batch: unknown): Promise<unknown>;
    get?(name: string, scope?: unknown): unknown;
    getAll?(scope?: unknown): unknown;
  };
  readonly registry: ReadOnlyToolRegistry;
  readonly defaultAgent?: unknown;
  readonly environmentVersion?: string | (() => string | Promise<string>);
  readonly scheduler?: AsyncScheduler;
  readonly priority?: JobPriority;
  readonly schedulerCost?: number;
  readonly schedulerTimeoutMs?: number;
}

/**
 * Version-isolation boundary around the public DSH tools service (SPEC-0401).
 * It lists descriptors, checks the explicit read-only allow-list and tool
 * availability, executes one guarded tool call and can report an environment
 * version. It does not grant permissions or write to tools.
 */
export class DshToolAdapter {
  #tools: DshToolAdapterOptions['tools'];
  #registry: ReadOnlyToolRegistry;
  #defaultAgent: unknown;
  #environmentVersion: string | (() => string | Promise<string>) | undefined;
  #scheduler: AsyncScheduler | undefined;
  #boundary = new SideEffectBoundary();
  #priority: JobPriority;
  #schedulerCost: number;
  #schedulerTimeoutMs: number | undefined;
  #sequence = 0;

  constructor(options: DshToolAdapterOptions) {
    if (!options?.tools || typeof options.tools.execute !== 'function') throw new TypeError('tools.execute is required');
    if (!(options.registry instanceof ReadOnlyToolRegistry)) throw new TypeError('ReadOnlyToolRegistry required');
    this.#tools = options.tools;
    this.#registry = options.registry;
    this.#defaultAgent = options.defaultAgent;
    this.#environmentVersion = options.environmentVersion;
    if (options.scheduler !== undefined && !(options.scheduler instanceof AsyncScheduler)) {
      throw new TypeError('scheduler must be an AsyncScheduler');
    }
    this.#scheduler = options.scheduler;
    this.#priority = options.priority === 'foreground' || options.priority === 'normal' || options.priority === 'background'
      ? options.priority
      : 'background';
    this.#schedulerCost = typeof options.schedulerCost === 'number' && Number.isFinite(options.schedulerCost) && options.schedulerCost >= 0
      ? options.schedulerCost
      : 0;
    this.#schedulerTimeoutMs = typeof options.schedulerTimeoutMs === 'number' && Number.isFinite(options.schedulerTimeoutMs) && options.schedulerTimeoutMs > 0
      ? options.schedulerTimeoutMs
      : undefined;
  }

  async listTools(scope?: unknown): Promise<readonly DshToolDescriptor[]> {
    if (typeof this.#tools.getAll !== 'function') return [];
    let definitions: unknown;
    try {
      definitions = this.#tools.getAll(scope);
    } catch {
      return [];
    }
    if (!Array.isArray(definitions)) return [];
    return definitions
      .filter((definition: any) => definition && typeof definition.name === 'string' && definition.name.length > 0)
      .map((definition: any) => ({
        name: definition.name,
        description: typeof definition.description === 'string' ? definition.description : '',
        requiredSlots: Array.isArray(definition.parameters?.required)
          ? definition.parameters.required.filter((slot: unknown): slot is string => typeof slot === 'string' && slot.length > 0)
          : [],
      }))
      .sort((a: DshToolDescriptor, b: DshToolDescriptor) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async authorize(request: DshToolRequest, scope?: unknown): Promise<ToolAuthorizationDecision> {
    const decision = this.#registry.authorize(request?.name, request?.arguments ?? {});
    if (!decision.allowed) return decision;
    if (typeof this.#tools.get === 'function') {
      try {
        const definition = this.#tools.get(request.name, scope);
        if (!definition) return { allowed: false, reason: 'tool-unavailable', riskLevel: decision.riskLevel, category: decision.category };
      } catch {
        return { allowed: false, reason: 'tool-unavailable', riskLevel: decision.riskLevel, category: decision.category };
      }
    }
    return decision;
  }

  async execute(
    request: DshToolRequest,
    signal: AbortSignal,
    options: DshToolExecuteOptions = {},
  ): Promise<any> {
    if (!signal || typeof signal.aborted !== 'boolean') throw new TypeError('AbortSignal required');
    if (signal.aborted) throw new Error('tool execution aborted');
    if (!request || typeof request.name !== 'string' || request.name.length === 0) throw new TypeError('tool request name required');
    if (!this.#boundary.isReadOnly(request.name)) {
      const error = new Error(`tool not authorized: ${request.name}: shell-or-write-tool-denied (WRITE_SIDE_EFFECT_BLOCKED)`);
      (error as Error & { code?: string }).code = 'WRITE_SIDE_EFFECT_BLOCKED';
      throw error;
    }
    const args = request.arguments && typeof request.arguments === 'object' && !Array.isArray(request.arguments)
      ? request.arguments
      : {};
    const agent = options.agent ?? this.#defaultAgent;
    const decision = await this.authorize({ name: request.name, arguments: args }, agent);
    signal.throwIfAborted();
    if (!decision.allowed) throw new Error(`tool not authorized: ${request.name}: ${decision.reason}`);

    const callId = `spec_${++this.#sequence}_${Date.now()}`;
    const activeSpeculation = speculation.getStore();
    const batch: Record<string, unknown> = {
      calls: [{
        type: 'tool-call',
        id: callId,
        name: request.name,
        arguments: JSON.stringify(args),
      }],
      signal,
      maxParallelToolCalls: 1,
    };
    if (agent !== undefined) batch.agent = agent;
    if (options.log !== undefined) batch.log = options.log;
    if (options.toolStep !== undefined) batch.toolStep = options.toolStep;
    if (!this.#scheduler) {
      options.onStart?.();
      return this.#tools.execute(batch);
    }
    return this.#scheduler.submit({
      signal,
      priority: this.#priority,
      cost: this.#schedulerCost,
      ...(this.#schedulerTimeoutMs !== undefined ? { timeoutMs: this.#schedulerTimeoutMs } : {}),
      run: (jobSignal) => {
        if (signal.aborted) throw new Error('tool execution aborted');
        const executionSignal = typeof AbortSignal.any === 'function'
          ? AbortSignal.any([signal, jobSignal])
          : signal;
        const executeBatch = () => {
          executionSignal.throwIfAborted();
          options.onStart?.();
          return this.#tools.execute({ ...batch, signal: executionSignal });
        };
        return activeSpeculation
          ? speculation.run(activeSpeculation, executeBatch)
          : executeBatch();
      },
    });
  }

  async getEnvironmentVersion(): Promise<string> {
    if (typeof this.#environmentVersion === 'string') return this.#environmentVersion;
    if (typeof this.#environmentVersion === 'function') {
      const value = await this.#environmentVersion();
      return typeof value === 'string' ? value : 'unknown';
    }
    return 'unknown';
  }
}
