import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { HANDOFF_JSON_SCHEMA, HandoffSubmissionSchema } from '../schemas.js';
import type { WorkstreamStore } from '../storage.js';
import type {
  HandoffRecord,
  ReasoningEffort,
  WorkerProvider,
  WorkerRole,
  WorkerRunMeta,
} from '../types.js';
import { buildWorkerBrief, detectAllClis, invalidateCliCache, pickBestAvailableProfile, WORKER_ADAPTERS } from './adapters.js';

export interface SpawnWorkerOptions {
  taskId: string;
  title: string;
  prompt: string;
  role?: WorkerRole;
  provider?: WorkerProvider;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  /** Inline the task's plan.md into the worker brief (default true). */
  includePlan?: boolean;
  onStatusChange?: (meta: WorkerRunMeta, handoff?: HandoffRecord) => void | Promise<void>;
}

const PLAN_HEADING = '## Task Plan (plan.md)';

export function mergePromptWithPlan(
  prompt: string,
  planContent: string | null | undefined,
  maxChars = 12000
): string {
  const plan = planContent?.trim();
  if (!plan || prompt.includes(PLAN_HEADING)) return prompt;
  // Never cut a surrogate pair in half.
  const body =
    plan.length > maxChars
      ? `${plan.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/, '')}\n...(plan.md truncated)`
      : plan;
  return `${prompt}\n\n${PLAN_HEADING}\n\n${body}`;
}

export function selectWorkersForListing(
  workers: WorkerRunMeta[],
  opts?: { workerId?: string; includeArchived?: boolean }
): WorkerRunMeta[] {
  if (opts?.workerId) return workers.filter((w) => w.workerId === opts.workerId);
  if (opts?.includeArchived === true) return [...workers];
  return workers.filter(
    (w) =>
      w.archived !== true ||
      w.status === 'running' ||
      w.status === 'pending' ||
      w.status === 'waiting' ||
      !w.orchestratorNotified
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

function isInsideDir(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Truncate oversized string fields inside a parsed JSON event so the JSONL line
// stays valid JSON even when a single field (e.g. a giant brief or tool output)
// exceeds the readline buffer. Falls back to a raw slice only for non-JSON lines.
function compactEventLine(line: string): string {
  if (line.length <= 65536) return line;

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return line.slice(0, 16000);
  }
  if (!isPlainObject(parsed)) return line.slice(0, 16000);

  const MAX_STRING = 4000;
  const truncateValue = (value: unknown): unknown => {
    if (typeof value === 'string') return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
    if (Array.isArray(value)) return value.map(truncateValue);
    if (isPlainObject(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = truncateValue(v);
      return out;
    }
    return value;
  };

  try {
    return JSON.stringify(truncateValue(parsed));
  } catch {
    return line.slice(0, 16000);
  }
}

function extractJsonObject(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try fenced code block
    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fence) {
      try {
        return JSON.parse(fence[1].trim());
      } catch {
        // Fall through
      }
    }
    // Try outer braces
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export class WorkerRunner {
  private readonly processes = new Map<string, ChildProcess>();
  private readonly steeringWorkers = new Set<string>();

  constructor(private readonly store: WorkstreamStore) {}

  private prepareWorktree(workerId: string): { worktreePath: string; branchName: string | null } {
    const root = this.store.workspaceRoot;
    try {
      const isRepo = execFileSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (isRepo !== 'true') {
        return { worktreePath: root, branchName: null };
      }
      const hasHead = execFileSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (!hasHead) {
        return { worktreePath: root, branchName: null };
      }
      const wtPath = path.join(this.store.worktreesDir, workerId);
      const branch = `ws/${workerId}`;
      execFileSync('git', ['-C', root, 'worktree', 'add', '-b', branch, wtPath, 'HEAD'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { worktreePath: wtPath, branchName: branch };
    } catch {
      return { worktreePath: root, branchName: null };
    }
  }

  private readTaskPlan(taskId: string): string | null {
    try {
      return fs.readFileSync(this.store.taskPlanPath(taskId), 'utf8');
    } catch {
      return null;
    }
  }

  cleanupWorktreesForTask(taskId: string): { removedWorktrees: string[]; deletedBranches: string[] } {
    const root = this.store.workspaceRoot;
    const removedWorktrees: string[] = [];
    const deletedBranches: string[] = [];
    const git = (args: string[]): boolean => {
      try {
        execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
        return true;
      } catch {
        return false;
      }
    };

    for (const meta of this.store.listWorkers()) {
      if (meta.taskId !== taskId) continue;
      if (meta.status === 'running' || meta.status === 'pending') continue;
      if (this.processes.has(meta.workerId)) continue;

      const wtPath = meta.worktreePath;
      // Workers without their own worktree record the main workspace here.
      if (wtPath && isInsideDir(this.store.worktreesDir, path.resolve(wtPath)) && fs.existsSync(wtPath)) {
        if (git(['worktree', 'remove', '--force', wtPath])) removedWorktrees.push(wtPath);
      }
      const branch = meta.branchName;
      if (branch && /^ws\//.test(branch) && git(['branch', '-D', branch])) {
        deletedBranches.push(branch);
      }
    }
    git(['worktree', 'prune']);
    return { removedWorktrees, deletedBranches };
  }

  private getStartPaths(workerId: string) {
    const runDir = this.store.workerRunDir(workerId);
    fs.mkdirSync(runDir, { recursive: true });
    const handoffSchemaPath = path.join(runDir, 'handoff-schema.json');
    const lastMessagePath = path.join(runDir, 'last-message.txt');
    const handoffOutputPath = path.join(this.store.handoffsDir, `${workerId}.json`);
    if (!fs.existsSync(handoffSchemaPath)) {
      fs.writeFileSync(handoffSchemaPath, JSON.stringify(HANDOFF_JSON_SCHEMA, null, 2) + '\n', 'utf8');
    }
    return { runDir, handoffSchemaPath, lastMessagePath, handoffOutputPath };
  }

  async spawnWorker(opts: SpawnWorkerOptions): Promise<WorkerRunMeta> {
    const task = this.store.readTask(opts.taskId);
    if (!task) {
      throw new Error(`Task ${opts.taskId} not found. Create the task with create_task before spawning a worker.`);
    }

    const role: WorkerRole = opts.role || 'default';
    const storedProfile = this.store.resolveProfileForRole(role);
    const detectedClis = detectAllClis();
    const profile = pickBestAvailableProfile(detectedClis, storedProfile);
    const provider = opts.provider || profile.provider;
    const model = opts.model || profile.model;
    const reasoningEffort = opts.reasoningEffort || profile.reasoningEffort;
    const adapter = WORKER_ADAPTERS[provider];

    const prompt =
      opts.includePlan === false
        ? opts.prompt
        : mergePromptWithPlan(opts.prompt, this.readTaskPlan(opts.taskId));

    const workerId = `wrk_${crypto.randomBytes(4).toString('hex')}`;
    const { worktreePath, branchName } = this.prepareWorktree(workerId);
    const paths = this.getStartPaths(workerId);

    const meta: WorkerRunMeta = {
      workerId,
      taskId: opts.taskId,
      title: opts.title,
      role,
      provider,
      model,
      reasoningEffort,
      sessionId: null,
      status: 'pending',
      failureReason: null,
      pid: null,
      worktreePath,
      branchName,
      latestActivity: 'Initializing worker...',
      exitCode: null,
      handoffPath: null,
      orchestratorNotified: false,
      nativeSubagentBrief: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      finishedAt: null,
    };

    // Link worker to task and mark task in_progress if currently todo
    this.store.updateTask(opts.taskId, {
      status: task.status === 'todo' ? 'in_progress' : task.status,
      addLinks: [{ session_id: workerId }],
    });

    if (provider === 'antigravity') {
      meta.status = 'running';
      meta.latestActivity = 'Prepared native Antigravity subagent brief (call invoke_subagent).';
      meta.nativeSubagentBrief = buildWorkerBrief({
        workerId,
        taskId: opts.taskId,
        prompt,
        sharedDir: this.store.sharedDir,
        handoffOutputPath: paths.handoffOutputPath,
      });
      this.store.saveWorkerMeta(meta);
      this.store.appendWorkerEvent(workerId, { type: 'native_brief_ready', provider, model });
      await opts.onStatusChange?.(meta);
      return meta;
    }

    const detected = adapter.detect();
    if (!detected.available) {
      invalidateCliCache();
      meta.status = 'failed';
      meta.failureReason = 'cli_not_found';
      meta.latestActivity = `CLI "${adapter.binary}" not found on this machine. Switch CLI in Settings or install it.`;
      meta.finishedAt = nowIso();
      this.store.saveWorkerMeta(meta);
      this.store.appendWorkerEvent(workerId, { type: 'error', message: meta.latestActivity });
      await opts.onStatusChange?.(meta);
      return meta;
    }

    const spec = adapter.buildStartCommand({
      workerId,
      taskId: opts.taskId,
      prompt,
      model,
      reasoningEffort,
      worktreePath,
      sharedDir: this.store.sharedDir,
      handoffSchemaPath: paths.handoffSchemaPath,
      lastMessagePath: paths.lastMessagePath,
      handoffOutputPath: paths.handoffOutputPath,
    });

    meta.status = 'running';
    meta.latestActivity = `Starting ${adapter.label} (${model} · ${reasoningEffort})...`;
    this.store.saveWorkerMeta(meta);
    await opts.onStatusChange?.(meta);

    this.store.appendWorkerEvent(workerId, { type: 'orchestrator_brief', text: prompt });
    this.launchChildProcess(meta, spec, adapter.provider, paths.lastMessagePath, paths.handoffOutputPath, opts.onStatusChange);
    return meta;
  }

  async resumeWorker(
    workerId: string,
    message: string,
    opts?:
      | ((meta: WorkerRunMeta, handoff?: HandoffRecord) => void | Promise<void>)
      | {
          model?: string;
          reasoningEffort?: ReasoningEffort;
          directUserTurn?: boolean;
          onStatusChange?: (meta: WorkerRunMeta, handoff?: HandoffRecord) => void | Promise<void>;
        }
  ): Promise<WorkerRunMeta> {
    const onStatusChange = typeof opts === 'function' ? opts : opts?.onStatusChange;
    const overrideModel = typeof opts === 'object' && opts?.model ? opts.model : undefined;
    const overrideEffort =
      typeof opts === 'object' && opts?.reasoningEffort ? opts.reasoningEffort : undefined;
    const directUserTurn = typeof opts === 'object' ? Boolean(opts?.directUserTurn) : false;

    let meta = this.store.readWorkerMeta(workerId);
    if (!meta) throw new Error(`Worker ${workerId} not found`);
    const wasRunning = this.processes.has(workerId) || meta.status === 'running';

    if (meta.provider === 'antigravity') {
      if (overrideModel) meta.model = overrideModel;
      if (overrideEffort) meta.reasoningEffort = overrideEffort;
      meta.directUserTurn = directUserTurn;

      const eventType: 'orchestrator_steer' | 'user_steer' | 'orchestrator_rework' | 'user_followup' =
        wasRunning
          ? directUserTurn
            ? 'user_steer'
            : 'orchestrator_steer'
          : directUserTurn
            ? 'user_followup'
            : 'orchestrator_rework';
      this.store.appendWorkerEvent(workerId, { type: eventType, text: message });

      meta.latestActivity =
        wasRunning
          ? 'Steering agent with updated direction...'
          : 'Use send_message to continue the native Antigravity subagent conversation.';
      meta.status = 'running';
      meta.archived = false;
      this.store.saveWorkerMeta(meta);
      await onStatusChange?.(meta);
      return meta;
    }

    const adapter = WORKER_ADAPTERS[meta.provider];
    const detected = adapter.detect();
    if (!detected.available) {
      invalidateCliCache();
      meta.failureReason = 'cli_not_found';
      meta.latestActivity = `CLI "${adapter.binary}" is not installed on this machine. Install it or switch CLI in Settings.`;
      this.store.saveWorkerMeta(meta);
      this.store.appendWorkerEvent(workerId, { type: 'error', message: meta.latestActivity });
      throw new Error(meta.latestActivity);
    }

    // Stop the live child first so its `close`/`error` events cannot clobber
    // the replacement process or emit stale failure states, then re-read meta
    // from disk so any sessionId captured just before the steer is preserved.
    if (this.processes.has(workerId)) {
      await this.stopRunningChildForSteer(workerId);
      const fresh = this.store.readWorkerMeta(workerId);
      if (fresh) meta = fresh;
    }

    if (overrideModel) meta.model = overrideModel;
    if (overrideEffort) meta.reasoningEffort = overrideEffort;
    meta.directUserTurn = directUserTurn;

    const eventType: 'orchestrator_steer' | 'user_steer' | 'orchestrator_rework' | 'user_followup' =
      wasRunning
        ? directUserTurn
          ? 'user_steer'
          : 'orchestrator_steer'
        : directUserTurn
          ? 'user_followup'
          : 'orchestrator_rework';
    this.store.appendWorkerEvent(workerId, { type: eventType, text: message });

    const paths = this.getStartPaths(workerId);
    const params = {
      workerId,
      taskId: meta.taskId,
      prompt: message,
      model: meta.model,
      reasoningEffort: meta.reasoningEffort,
      worktreePath: meta.worktreePath || this.store.workspaceRoot,
      sharedDir: this.store.sharedDir,
      handoffSchemaPath: paths.handoffSchemaPath,
      lastMessagePath: paths.lastMessagePath,
      handoffOutputPath: paths.handoffOutputPath,
    };

    const spec = meta.sessionId
      ? adapter.buildResumeCommand(params, meta.sessionId, message)
      : adapter.buildStartCommand(params);

    meta.status = 'running';
    meta.failureReason = null;
    meta.orchestratorNotified = false;
    meta.archived = false;
    meta.finishedAt = null;
    meta.latestActivity = wasRunning
      ? 'Steering agent with updated direction...'
      : meta.sessionId
        ? `Resuming session ${meta.sessionId}...`
        : 'Restarting worker with follow-up instructions...';
    this.store.saveWorkerMeta(meta);
    await onStatusChange?.(meta);

    this.launchChildProcess(meta, spec, adapter.provider, paths.lastMessagePath, paths.handoffOutputPath, onStatusChange);
    return meta;
  }

  private async stopRunningChildForSteer(workerId: string, timeoutMs = 2500): Promise<void> {
    const child = this.processes.get(workerId);
    if (!child) return;

    // Detach the dying child from the live map before signalling so its
    // `close`/`error` events cannot delete or overwrite the replacement.
    this.steeringWorkers.add(workerId);
    this.processes.delete(workerId);

    try {
      if (child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      const closed = new Promise<void>((resolve) => {
        child.once('close', () => resolve());
      });
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const termTimeout = new Promise<'timeout'>((resolve) => {
        const t = setTimeout(() => resolve('timeout'), timeoutMs);
        t.unref?.();
      });
      if ((await Promise.race([closed.then(() => 'closed' as const), termTimeout])) === 'timeout') {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
        const killTimeout = new Promise<'timeout'>((resolve) => {
          const t = setTimeout(() => resolve('timeout'), 500);
          t.unref?.();
        });
        await Promise.race([closed, killTimeout]);
      }
    } catch {
      // Best-effort termination; the steer proceeds regardless.
    } finally {
      this.steeringWorkers.delete(workerId);
    }
  }

  private launchChildProcess(
    meta: WorkerRunMeta,
    spec: { command: string; args: string[]; cwd: string; env?: Record<string, string>; stdinPrompt?: string },
    provider: WorkerProvider,
    lastMessagePath: string,
    handoffOutputPath: string,
    onStatusChange?: (meta: WorkerRunMeta, handoff?: HandoffRecord) => void | Promise<void>
  ): void {
    const adapter = WORKER_ADAPTERS[provider];
    let candidateHandoffText = '';

    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: { ...process.env, ...(spec.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.processes.set(meta.workerId, child);
    meta.pid = child.pid ?? null;
    this.store.saveWorkerMeta(meta);

    if (spec.stdinPrompt) {
      child.stdin.write(spec.stdinPrompt);
    }
    child.stdin.end();

    const handleLine = (stream: 'stdout' | 'stderr', line: string) => {
      if (!line.trim()) return;
      const parsed = adapter.parseEventLine(line);
      this.store.appendWorkerEvent(meta.workerId, { stream, raw: compactEventLine(line) });

      let changed = false;
      if (parsed.sessionId && parsed.sessionId !== meta.sessionId) {
        meta.sessionId = parsed.sessionId;
        changed = true;
      }
      if (parsed.activity) {
        meta.latestActivity = parsed.activity;
        changed = true;
      }
      if (parsed.candidateHandoffJson) {
        candidateHandoffText = parsed.candidateHandoffJson;
      }
      if (changed) {
        this.store.saveWorkerMeta(meta);
      }
    };

    const rlOut = readline.createInterface({ input: child.stdout });
    rlOut.on('line', (line) => handleLine('stdout', line));

    const rlErr = readline.createInterface({ input: child.stderr });
    rlErr.on('line', (line) => handleLine('stderr', line));

    child.on('error', (err) => {
      if (this.processes.get(meta.workerId) !== child || this.steeringWorkers.has(meta.workerId)) {
        return;
      }
      this.processes.delete(meta.workerId);
      meta.status = 'failed';
      meta.failureReason = 'process_error';
      meta.latestActivity = `Process error: ${err.message}`;
      meta.finishedAt = nowIso();
      this.store.saveWorkerMeta(meta);
      this.store.appendWorkerEvent(meta.workerId, { type: 'error', message: err.message });
      void onStatusChange?.(meta);
    });

    child.on('close', (code) => {
      if (this.processes.get(meta.workerId) !== child || this.steeringWorkers.has(meta.workerId)) {
        return;
      }
      this.processes.delete(meta.workerId);
      meta.exitCode = code;
      meta.finishedAt = nowIso();

      if (meta.status === 'interrupted') {
        this.store.saveWorkerMeta(meta);
        void onStatusChange?.(meta);
        return;
      }

      const handoff = this.tryCollectHandoff(meta, handoffOutputPath, lastMessagePath, candidateHandoffText);
      if (handoff) {
        const savedPath = this.store.saveHandoff(handoff);
        meta.handoffPath = savedPath;
        meta.status = handoff.successState === 'failure' ? 'failed' : 'completed';
        meta.failureReason = handoff.successState === 'failure' ? 'process_error' : null;
        meta.latestActivity = handoff.handoff.salientSummary.slice(0, 180);
        this.store.saveWorkerMeta(meta);

        // Move task to in_review when returning control to orchestrator/human
        const task = this.store.readTask(meta.taskId);
        if (task && (handoff.returnToOrchestrator || handoff.successState !== 'success')) {
          this.store.updateTask(meta.taskId, { status: 'in_review' });
        }
        void onStatusChange?.(meta, handoff);
      } else if (code === 0 && meta.directUserTurn) {
        meta.status = 'completed';
        meta.failureReason = null;
        meta.orchestratorNotified = true;
        this.store.saveWorkerMeta(meta);
        void onStatusChange?.(meta);
      } else {
        meta.status = 'failed';
        meta.failureReason = code === 0 ? 'worker_exited_without_handoff' : 'process_error';
        meta.latestActivity =
          code === 0
            ? 'Worker exited without a valid structured Handoff. Resume the worker to collect it.'
            : `Worker exited with code ${code}. Inspect logs or resume.`;
        this.store.saveWorkerMeta(meta);
        void onStatusChange?.(meta);
      }
    });
  }

  private tryCollectHandoff(
    meta: WorkerRunMeta,
    handoffOutputPath: string,
    lastMessagePath: string,
    candidateText: string
  ): HandoffRecord | null {
    const sources: string[] = [];
    if (fs.existsSync(handoffOutputPath)) {
      sources.push(fs.readFileSync(handoffOutputPath, 'utf8'));
    }
    if (fs.existsSync(lastMessagePath)) {
      sources.push(fs.readFileSync(lastMessagePath, 'utf8'));
    }
    if (candidateText) sources.push(candidateText);

    for (const raw of sources) {
      const parsed = extractJsonObject(raw);
      if (!parsed || typeof parsed !== 'object') continue;
      const obj = { ...(parsed as Record<string, unknown>) };
      if (obj.handoff && typeof obj.handoff === 'object') {
        const h = { ...(obj.handoff as Record<string, unknown>) };
        if (Array.isArray(h.verification)) {
          h.verification = { commandsRun: h.verification };
        }
        obj.handoff = h;
      }
      const candidate = {
        workerId: meta.workerId,
        taskId: meta.taskId,
        ...obj,
      };
      const checked = HandoffSubmissionSchema.safeParse(candidate);
      if (checked.success) {
        return {
          ...checked.data,
          timestamp: nowIso(),
        };
      }
    }
    return null;
  }

  interruptWorker(workerId: string): WorkerRunMeta {
    const meta = this.store.readWorkerMeta(workerId);
    if (!meta) throw new Error(`Worker ${workerId} not found`);
    const child = this.processes.get(workerId);
    if (child) {
      meta.status = 'interrupted';
      meta.failureReason = 'interrupted';
      meta.latestActivity = 'Interrupted by orchestrator/user.';
      meta.finishedAt = nowIso();
      this.store.saveWorkerMeta(meta);
      child.kill('SIGTERM');
      this.processes.delete(workerId);
    } else if (meta.status === 'running' || meta.status === 'pending') {
      meta.status = 'interrupted';
      meta.failureReason = 'interrupted';
      meta.finishedAt = nowIso();
      this.store.saveWorkerMeta(meta);
    }
    return meta;
  }
}
