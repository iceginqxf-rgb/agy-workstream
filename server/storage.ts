import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AttentionItem,
  AskQuestionItem,
  HandoffRecord,
  LedgerRecord,
  PendingQuestionSet,
  RailProjectConfig,
  SharedFileEntry,
  TaskLink,
  TaskPriority,
  TaskRecord,
  TaskStatus,
  ThreadPost,
  WorkerProfileSelection,
  WorkerProfilesConfig,
  WorkerRole,
  WorkerRunMeta,
  WorkstreamState,
} from './types.js';

function nowIso(): string {
  return new Date().toISOString();
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function linkKey(link: TaskLink): string {
  if ('session_id' in link) return `session:${link.session_id}`;
  if ('pr_url' in link) return `pr:${link.pr_url}`;
  if ('document' in link) return `doc:${link.document.path}`;
  if ('url' in link) return `url:${link.url.url}`;
  return `exp:${link.experiment.path}`;
}

export function defaultWorkerProfiles(): WorkerProfilesConfig {
  return {
    defaultProfile: {
      provider: 'droid',
      model: 'custom:magpie/devin/swe-2-flash',
      reasoningEffort: 'high',
    },
    roleOverrides: {},
    autoNotifyOrchestrator: true,
    updatedAt: nowIso(),
  };
}

export function defaultRailConfig(): RailProjectConfig {
  return {
    enabled: false,
    autoSyncOnTaskUpdate: true,
    lastSyncedAt: null,
    lastError: null,
  };
}

export function defaultLedger(): LedgerRecord {
  return {
    progressEstimate: 0,
    current: 'Workstream initialized. Waiting for first deliverable.',
    history: [],
    updatedAt: nowIso(),
  };
}

export interface CreateTaskInput {
  id?: string;
  title: string;
  notes?: string;
  status?: TaskStatus;
  stage?: string | null;
  priority?: TaskPriority;
  parentTaskId?: string | null;
  fields?: Record<string, string | number | boolean | string[]>;
  links?: TaskLink[];
  createdBySessionId?: string | null;
}

export interface UpdateTaskInput {
  title?: string;
  notes?: string;
  status?: TaskStatus;
  stage?: string | null;
  priority?: TaskPriority;
  parentTaskId?: string | null;
  fields?: Record<string, string | number | boolean | string[] | null>;
  addLinks?: TaskLink[];
  removeLinks?: TaskLink[];
  githubIssue?: TaskRecord['githubIssue'];
}

export class WorkstreamStore {
  readonly workspaceRoot: string;
  readonly workstreamDir: string;
  readonly pluginDataDir: string;

  constructor(options: { workspaceRoot?: string; pluginDataDir?: string }) {
    this.pluginDataDir =
      options.pluginDataDir ||
      process.env.WORKSTREAM_DATA_DIR ||
      process.env.PLUGIN_DATA ||
      path.join(process.env.HOME || '/tmp', '.gemini', 'config', 'plugin-data', 'agy-workstream');

    if (options.workspaceRoot) {
      this.workspaceRoot = path.resolve(options.workspaceRoot);
      this.workstreamDir = path.join(this.workspaceRoot, '.workstream');
    } else {
      const cwd = process.cwd();
      const cwdState = path.join(cwd, '.workstream', 'state.json');
      const lastWsPath = path.join(this.pluginDataDir, 'last-workspace.json');
      const lastWs = readJsonSafe<{ workspaceRoot?: string } | null>(lastWsPath, null);
      const lastWsRoot =
        lastWs?.workspaceRoot && typeof lastWs.workspaceRoot === 'string'
          ? path.resolve(lastWs.workspaceRoot)
          : null;
      const lastWsState = lastWsRoot
        ? path.join(lastWsRoot, '.workstream', 'state.json')
        : null;

      if (fs.existsSync(cwdState)) {
        this.workspaceRoot = cwd;
        this.workstreamDir = path.join(cwd, '.workstream');
      } else if (lastWsRoot && lastWsState && fs.existsSync(lastWsState)) {
        this.workspaceRoot = lastWsRoot;
        this.workstreamDir = path.join(lastWsRoot, '.workstream');
      } else {
        this.workspaceRoot = cwd;
        const hash = crypto.createHash('sha1').update(this.workspaceRoot).digest('hex').slice(0, 12);
        this.workstreamDir = path.join(this.pluginDataDir, 'workstreams', hash);
      }
    }
    this.ensureLayout();
  }

  ensureLayout(): void {
    ensureDir(this.workstreamDir);
    ensureDir(this.tasksDir);
    ensureDir(this.ledgerDir);
    ensureDir(this.sharedDir);
    ensureDir(this.handoffsDir);
    ensureDir(this.runsDir);
    ensureDir(this.worktreesDir);
  }

  get statePath(): string { return path.join(this.workstreamDir, 'state.json'); }
  get tasksDir(): string { return path.join(this.workstreamDir, 'tasks'); }
  get ledgerDir(): string { return path.join(this.workstreamDir, 'ledger'); }
  get ledgerPath(): string { return path.join(this.ledgerDir, 'progress.json'); }
  get sharedDir(): string { return path.join(this.workstreamDir, 'shared'); }
  get handoffsDir(): string { return path.join(this.workstreamDir, 'handoffs'); }
  get runsDir(): string { return path.join(this.workstreamDir, 'runs'); }
  get worktreesDir(): string { return path.join(this.workstreamDir, 'worktrees'); }
  get threadsPath(): string { return path.join(this.workstreamDir, 'threads.jsonl'); }
  get questionsPath(): string { return path.join(this.workstreamDir, 'pending-questions.json'); }
  get attentionPath(): string { return path.join(this.workstreamDir, 'attention-requests.json'); }
  get profilesPath(): string { return path.join(this.workstreamDir, 'worker-profiles.json'); }

  getState(): WorkstreamState {
    const existing = readJsonSafe<WorkstreamState | null>(this.statePath, null);
    if (existing) return existing;
    return {
      active: false,
      title: path.basename(this.workspaceRoot) || 'Workstream',
      workspaceRoot: this.workspaceRoot,
      workstreamDir: this.workstreamDir,
      orchestratorConversationId: null,
      rail: defaultRailConfig(),
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
  }

  saveState(partial: Partial<WorkstreamState>): WorkstreamState {
    const current = this.getState();
    const next: WorkstreamState = {
      ...current,
      ...partial,
      rail: partial.rail ? { ...current.rail, ...partial.rail } : current.rail,
      workspaceRoot: this.workspaceRoot,
      workstreamDir: this.workstreamDir,
      updatedAt: nowIso(),
    };
    writeJsonAtomic(this.statePath, next);
    try {
      const lastWsPath = path.join(this.pluginDataDir, 'last-workspace.json');
      writeJsonAtomic(lastWsPath, {
        workspaceRoot: this.workspaceRoot,
        workstreamDir: this.workstreamDir,
      });
    } catch {
      // Non-fatal last workspace pointer update
    }
    if (next.orchestratorConversationId) {
      this.registerOrchestratorConversation(next.orchestratorConversationId);
    }
    return next;
  }

  private registerOrchestratorConversation(conversationId: string): void {
    try {
      const regPath = path.join(this.pluginDataDir, 'active-orchestrators.json');
      const reg = readJsonSafe<Record<string, string>>(regPath, {});
      reg[conversationId] = this.workstreamDir;
      writeJsonAtomic(regPath, reg);
    } catch {
      // Non-fatal registry update
    }
  }

  taskDir(taskId: string): string {
    return path.join(this.tasksDir, taskId);
  }

  taskJsonPath(taskId: string): string {
    return path.join(this.taskDir(taskId), 'task.json');
  }

  taskPlanPath(taskId: string): string {
    return path.join(this.taskDir(taskId), 'plan.md');
  }

  private nextTaskId(): string {
    let maxNum = 0;
    if (fs.existsSync(this.tasksDir)) {
      for (const entry of fs.readdirSync(this.tasksDir)) {
        const match = /^TASK-(\d+)$/.exec(entry);
        if (match) maxNum = Math.max(maxNum, Number(match[1]));
      }
    }
    return `TASK-${maxNum + 1}`;
  }

  createTask(input: CreateTaskInput): TaskRecord {
    const id = input.id || this.nextTaskId();
    const tDir = this.taskDir(id);
    if (fs.existsSync(this.taskJsonPath(id))) {
      throw new Error(`Task ${id} already exists`);
    }
    ensureDir(tDir);
    const planFile = this.taskPlanPath(id);
    if (!fs.existsSync(planFile)) {
      const planContent = [
        `# ${id}: ${input.title}`,
        '',
        '## Goal',
        input.notes || '_Describe the deliverable and user outcome here._',
        '',
        '## Approach',
        '_Outline the implementation strategy before spawning a worker._',
        '',
        '## Choices I made',
        '- _Record autonomous decisions made for the user._',
        '',
        '## Verification',
        '- _Exact tests/commands required to accept this deliverable._',
        '',
        '## Links & Results',
        '- _Attach PRs, handoffs, or shared docs here._',
        '',
      ].join('\n');
      fs.writeFileSync(planFile, planContent, 'utf8');
    }
    const planRel = path.relative(this.workstreamDir, planFile);
    const initialLinks = [...(input.links || [])];
    const hasPlanLink = initialLinks.some((l) => 'document' in l && l.document.path === planRel);
    if (!hasPlanLink) {
      initialLinks.push({ document: { path: planRel, label: 'plan.md' } });
    }
    const timestamp = nowIso();
    const task: TaskRecord = {
      id,
      title: input.title,
      notes: input.notes || '',
      status: input.status || 'todo',
      stage: input.stage ?? null,
      priority: input.priority || 'Medium',
      parentTaskId: input.parentTaskId ?? null,
      fields: input.fields ? { ...input.fields } : {},
      links: this.dedupeLinks(initialLinks),
      githubIssue: null,
      createdBySessionId: input.createdBySessionId ?? null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    writeJsonAtomic(this.taskJsonPath(id), task);
    return task;
  }

  readTask(taskId: string): TaskRecord | null {
    const file = this.taskJsonPath(taskId);
    if (!fs.existsSync(file)) return null;
    return readJsonSafe<TaskRecord | null>(file, null);
  }

  listTasks(statuses?: TaskStatus[]): { tasks: TaskRecord[]; unreadable: Array<{ id: string; reason: string }> } {
    const tasks: TaskRecord[] = [];
    const unreadable: Array<{ id: string; reason: string }> = [];
    if (!fs.existsSync(this.tasksDir)) return { tasks, unreadable };
    for (const entry of fs.readdirSync(this.tasksDir)) {
      const fullDir = path.join(this.tasksDir, entry);
      if (!fs.statSync(fullDir).isDirectory()) continue;
      const jsonFile = path.join(fullDir, 'task.json');
      if (!fs.existsSync(jsonFile)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(jsonFile, 'utf8')) as TaskRecord;
        if (!statuses || statuses.length === 0 || statuses.includes(parsed.status)) {
          tasks.push(parsed);
        }
      } catch (err) {
        unreadable.push({
          id: entry,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return { tasks, unreadable };
  }

  updateTask(taskId: string, input: UpdateTaskInput): TaskRecord {
    const existing = this.readTask(taskId);
    if (!existing) throw new Error(`Task ${taskId} not found`);

    const fields = { ...existing.fields };
    if (input.fields) {
      for (const [k, v] of Object.entries(input.fields)) {
        if (v === null) {
          delete fields[k];
        } else {
          fields[k] = v;
        }
      }
      if (Object.keys(fields).length > 24) {
        throw new Error('Task fields map cannot exceed 24 keys');
      }
    }

    let links = [...existing.links];
    if (input.removeLinks && input.removeLinks.length > 0) {
      const removeKeys = new Set(input.removeLinks.map(linkKey));
      links = links.filter((l) => !removeKeys.has(linkKey(l)));
    }
    if (input.addLinks && input.addLinks.length > 0) {
      links = this.dedupeLinks([...links, ...input.addLinks]);
    }

    const updated: TaskRecord = {
      ...existing,
      title: input.title !== undefined ? input.title : existing.title,
      notes: input.notes !== undefined ? input.notes : existing.notes,
      status: input.status !== undefined ? input.status : existing.status,
      stage: input.stage !== undefined ? input.stage : existing.stage,
      priority: input.priority !== undefined ? input.priority : existing.priority,
      parentTaskId: input.parentTaskId !== undefined ? input.parentTaskId : existing.parentTaskId,
      githubIssue: input.githubIssue !== undefined ? input.githubIssue : existing.githubIssue,
      fields,
      links,
      updatedAt: nowIso(),
    };
    writeJsonAtomic(this.taskJsonPath(taskId), updated);
    return updated;
  }

  deleteTask(taskId: string): { deleted: boolean; files: string[] } {
    const tDir = this.taskDir(taskId);
    if (!fs.existsSync(tDir)) return { deleted: false, files: [] };
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isDirectory()) walk(full);
        else files.push(path.relative(this.workstreamDir, full));
      }
    };
    walk(tDir);
    fs.rmSync(tDir, { recursive: true, force: true });
    return { deleted: true, files };
  }

  private dedupeLinks(links: TaskLink[]): TaskLink[] {
    const seen = new Set<string>();
    const out: TaskLink[] = [];
    for (const link of links) {
      const k = linkKey(link);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(link);
      }
    }
    return out;
  }

  getLedger(): LedgerRecord {
    return readJsonSafe<LedgerRecord>(this.ledgerPath, defaultLedger());
  }

  updateLedger(input: {
    progressEstimate?: number;
    current?: string;
    historyEntry?: string;
  }): LedgerRecord {
    const ledger = this.getLedger();
    const next: LedgerRecord = {
      progressEstimate:
        input.progressEstimate !== undefined
          ? Math.max(0, Math.min(100, Math.round(input.progressEstimate)))
          : ledger.progressEstimate,
      current: input.current !== undefined ? input.current : ledger.current,
      history: input.historyEntry
        ? [...ledger.history, { ts: nowIso(), text: input.historyEntry }].slice(-100)
        : ledger.history,
      updatedAt: nowIso(),
    };
    writeJsonAtomic(this.ledgerPath, next);
    return next;
  }

  saveHandoff(record: HandoffRecord): string {
    const file = path.join(this.handoffsDir, `${record.workerId}.json`);
    writeJsonAtomic(file, record);
    return file;
  }

  readHandoff(workerId: string): HandoffRecord | null {
    const file = path.join(this.handoffsDir, `${workerId}.json`);
    return readJsonSafe<HandoffRecord | null>(file, null);
  }

  listHandoffs(): Record<string, HandoffRecord> {
    const result: Record<string, HandoffRecord> = {};
    if (!fs.existsSync(this.handoffsDir)) return result;
    for (const entry of fs.readdirSync(this.handoffsDir)) {
      if (!entry.endsWith('.json')) continue;
      const rec = readJsonSafe<HandoffRecord | null>(path.join(this.handoffsDir, entry), null);
      if (rec) result[rec.workerId] = rec;
    }
    return result;
  }

  workerRunDir(workerId: string): string {
    return path.join(this.runsDir, workerId);
  }

  saveWorkerMeta(meta: WorkerRunMeta): void {
    const next = { ...meta, updatedAt: nowIso() };
    writeJsonAtomic(path.join(this.workerRunDir(meta.workerId), 'meta.json'), next);
  }

  readWorkerMeta(workerId: string): WorkerRunMeta | null {
    return readJsonSafe<WorkerRunMeta | null>(
      path.join(this.workerRunDir(workerId), 'meta.json'),
      null
    );
  }

  listWorkers(): WorkerRunMeta[] {
    const workers: WorkerRunMeta[] = [];
    if (!fs.existsSync(this.runsDir)) return workers;
    for (const entry of fs.readdirSync(this.runsDir)) {
      const meta = readJsonSafe<WorkerRunMeta | null>(
        path.join(this.runsDir, entry, 'meta.json'),
        null
      );
      if (meta) workers.push(meta);
    }
    workers.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return workers;
  }

  appendWorkerEvent(workerId: string, event: Record<string, unknown>): void {
    const file = path.join(this.workerRunDir(workerId), 'events.jsonl');
    ensureDir(path.dirname(file));
    fs.appendFileSync(file, JSON.stringify({ ts: nowIso(), ...event }) + '\n', 'utf8');
  }

  readWorkerLogs(workerId: string, tail = 80): string[] {
    const file = path.join(this.workerRunDir(workerId), 'events.jsonl');
    if (!fs.existsSync(file)) return [];
    const lines = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => l.trim().length > 0);
    return lines.slice(-Math.max(1, Math.min(500, tail)));
  }

  getProfiles(): WorkerProfilesConfig {
    return readJsonSafe<WorkerProfilesConfig>(this.profilesPath, defaultWorkerProfiles());
  }

  updateProfiles(patch: {
    defaultProfile?: WorkerProfileSelection;
    roleOverrides?: Partial<Record<Exclude<WorkerRole, 'default'>, WorkerProfileSelection | null>>;
    autoNotifyOrchestrator?: boolean;
  }): WorkerProfilesConfig {
    const current = this.getProfiles();
    const roleOverrides = { ...current.roleOverrides };
    if (patch.roleOverrides) {
      for (const [role, selection] of Object.entries(patch.roleOverrides)) {
        const key = role as Exclude<WorkerRole, 'default'>;
        if (selection === null) delete roleOverrides[key];
        else if (selection) roleOverrides[key] = selection;
      }
    }
    const next: WorkerProfilesConfig = {
      defaultProfile: patch.defaultProfile || current.defaultProfile,
      roleOverrides,
      autoNotifyOrchestrator:
        patch.autoNotifyOrchestrator !== undefined
          ? patch.autoNotifyOrchestrator
          : current.autoNotifyOrchestrator,
      updatedAt: nowIso(),
    };
    writeJsonAtomic(this.profilesPath, next);
    return next;
  }

  resolveProfileForRole(role: WorkerRole): WorkerProfileSelection {
    const profiles = this.getProfiles();
    if (role !== 'default' && profiles.roleOverrides[role]) {
      return profiles.roleOverrides[role]!;
    }
    return profiles.defaultProfile;
  }

  listQuestionSets(): PendingQuestionSet[] {
    return readJsonSafe<PendingQuestionSet[]>(this.questionsPath, []);
  }

  queueQuestions(input: {
    owner?: string;
    threadId?: string | null;
    taskId?: string | null;
    questions: AskQuestionItem[];
  }): PendingQuestionSet {
    const sets = this.listQuestionSets();
    const created: PendingQuestionSet = {
      id: `q_${crypto.randomBytes(4).toString('hex')}`,
      owner: input.owner || 'orchestrator',
      threadId: input.threadId ?? null,
      taskId: input.taskId ?? null,
      status: 'pending',
      questions: input.questions,
      createdAt: nowIso(),
      resolvedAt: null,
    };
    sets.push(created);
    writeJsonAtomic(this.questionsPath, sets);
    return created;
  }

  answerQuestionSet(
    questionSetId: string,
    answers: Array<{ header: string; question: string; answer: string | string[] }>
  ): PendingQuestionSet {
    const sets = this.listQuestionSets();
    const target = sets.find((s) => s.id === questionSetId);
    if (!target) throw new Error(`Question set ${questionSetId} not found`);
    target.status = 'answered';
    target.answers = answers;
    target.resolvedAt = nowIso();
    writeJsonAtomic(this.questionsPath, sets);
    return target;
  }

  withdrawQuestionSet(questionSetId: string): PendingQuestionSet {
    const sets = this.listQuestionSets();
    const target = sets.find((s) => s.id === questionSetId);
    if (!target) throw new Error(`Question set ${questionSetId} not found`);
    target.status = 'withdrawn';
    target.resolvedAt = nowIso();
    writeJsonAtomic(this.questionsPath, sets);
    return target;
  }

  listAttentionItems(): AttentionItem[] {
    return readJsonSafe<AttentionItem[]>(this.attentionPath, []);
  }

  addAttentionItem(input: {
    note: string;
    target: string;
    threadId?: string | null;
    taskId?: string | null;
  }): AttentionItem {
    const relTarget = input.target.replace(/^document:\/\//, '').split('#')[0];
    const candidates = [
      path.join(this.workstreamDir, relTarget),
      path.join(this.sharedDir, relTarget),
      path.join(this.workspaceRoot, relTarget),
    ];
    const resolvedPath = candidates.find((p) => fs.existsSync(p)) || candidates[0];
    const items = this.listAttentionItems();
    const item: AttentionItem = {
      id: `att_${crypto.randomBytes(4).toString('hex')}`,
      note: input.note,
      target: input.target,
      resolvedPath,
      threadId: input.threadId ?? null,
      taskId: input.taskId ?? null,
      dismissed: false,
      createdAt: nowIso(),
    };
    items.unshift(item);
    writeJsonAtomic(this.attentionPath, items);
    return item;
  }

  dismissAttentionItem(id: string): AttentionItem {
    const items = this.listAttentionItems();
    const item = items.find((i) => i.id === id);
    if (!item) throw new Error(`Attention item ${id} not found`);
    item.dismissed = true;
    writeJsonAtomic(this.attentionPath, items);
    return item;
  }

  postThreadUpdate(input: {
    text: string;
    threadId?: string | null;
    author?: ThreadPost['author'];
    attachments?: string[];
  }): ThreadPost {
    const id = `msg_${crypto.randomBytes(4).toString('hex')}`;
    const matches = [...input.text.matchAll(/`(TASK-[1-9][0-9]*)`/g)].map((m) => m[1]);
    const post: ThreadPost = {
      id,
      threadId: input.threadId || id,
      author: input.author || 'orchestrator',
      text: input.text,
      taskIds: [...new Set(matches)],
      attachments: input.attachments,
      createdAt: nowIso(),
    };
    ensureDir(path.dirname(this.threadsPath));
    fs.appendFileSync(this.threadsPath, JSON.stringify(post) + '\n', 'utf8');
    return post;
  }

  listThreadPosts(limit = 200): ThreadPost[] {
    if (!fs.existsSync(this.threadsPath)) return [];
    const lines = fs
      .readFileSync(this.threadsPath, 'utf8')
      .split('\n')
      .filter((l) => l.trim().length > 0);
    const out: ThreadPost[] = [];
    for (const line of lines.slice(-limit)) {
      try {
        out.push(JSON.parse(line) as ThreadPost);
      } catch {
        // Ignore malformed line
      }
    }
    return out;
  }

  listSharedFiles(): SharedFileEntry[] {
    const files: SharedFileEntry[] = [];
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        const st = fs.statSync(full);
        if (st.isDirectory()) walk(full);
        else {
          files.push({
            relativePath: path.relative(this.sharedDir, full),
            absolutePath: full,
            sizeBytes: st.size,
            updatedAt: st.mtime.toISOString(),
          });
        }
      }
    };
    walk(this.sharedDir);
    files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return files;
  }

  computeWaitingTaskIds(workers: WorkerRunMeta[], questions: PendingQuestionSet[]): string[] {
    const ids = new Set<string>();
    for (const w of workers) {
      if (w.status === 'waiting') ids.add(w.taskId);
    }
    for (const q of questions) {
      if (q.status === 'pending' && q.taskId) ids.add(q.taskId);
    }
    return [...ids];
  }
}
