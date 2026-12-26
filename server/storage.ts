import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AttentionItem,
  AskQuestionItem,
  DiscoveredProjectItem,
  HandoffRecord,
  KnownProjectSummary,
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

function writeJsonAtomicIfChanged(filePath: string, data: unknown): void {
  const serialized = JSON.stringify(data, null, 2) + '\n';
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === serialized) {
      return;
    }
  } catch {
    // Fall through to write
  }
  writeJsonAtomic(filePath, data);
}

// === Known Projects Registry (machine-global, under pluginDataDir) ===

interface KnownProjectRecord {
  workspaceRoot: string;
  title: string;
  lastOpenedAt: string;
  initializedAt?: string;
}

function projectsRegistryPath(pluginDataDir: string): string {
  return path.join(pluginDataDir, 'projects.json');
}

function activeContextPath(pluginDataDir: string): string {
  return path.join(pluginDataDir, 'active-context.json');
}

function conversationWorkspacesPath(pluginDataDir: string): string {
  return path.join(pluginDataDir, 'conversation-workspaces.json');
}

function globalProfilesPath(pluginDataDir: string): string {
  return path.join(pluginDataDir, 'profiles.json');
}

function readProjectsRegistry(pluginDataDir: string): KnownProjectRecord[] {
  const raw = readJsonSafe<KnownProjectRecord[] | null>(projectsRegistryPath(pluginDataDir), null);
  return Array.isArray(raw) ? raw : [];
}

function writeProjectsRegistry(pluginDataDir: string, records: KnownProjectRecord[]): void {
  writeJsonAtomicIfChanged(projectsRegistryPath(pluginDataDir), records);
}

function projectTitleFor(workspaceRoot: string): string {
  return path.basename(workspaceRoot) || 'Workstream';
}

function countTaskDirs(workspaceRoot: string): number {
  try {
    const tasksDir = path.join(workspaceRoot, '.workstream', 'tasks');
    if (!fs.existsSync(tasksDir)) return 0;
    return fs.readdirSync(tasksDir).filter((entry) => {
      const p = path.join(tasksDir, entry);
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    }).length;
  } catch {
    return 0;
  }
}

function countRunningWorkers(workspaceRoot: string): number {
  try {
    const runsDir = path.join(workspaceRoot, '.workstream', 'runs');
    if (!fs.existsSync(runsDir)) return 0;
    let count = 0;
    for (const entry of fs.readdirSync(runsDir)) {
      try {
        const meta = readJsonSafe<WorkerRunMeta | null>(path.join(runsDir, entry, 'meta.json'), null);
        if (meta && meta.status === 'running') count += 1;
      } catch {
        // Ignore malformed meta
      }
    }
    return count;
  } catch {
    return 0;
  }
}

export function registerKnownProject(
  pluginDataDir: string,
  input: { workspaceRoot: string; title?: string }
): void {
  try {
    const workspaceRoot = path.resolve(input.workspaceRoot);
    const records = readProjectsRegistry(pluginDataDir);
    const timestamp = nowIso();
    const existing = records.find((r) => r.workspaceRoot === workspaceRoot);
    if (existing) {
      existing.title = input.title || existing.title || projectTitleFor(workspaceRoot);
      existing.lastOpenedAt = timestamp;
    } else {
      records.push({
        workspaceRoot,
        title: input.title || projectTitleFor(workspaceRoot),
        lastOpenedAt: timestamp,
        initializedAt: timestamp,
      });
    }
    writeProjectsRegistry(pluginDataDir, records);
  } catch {
    // Non-fatal registry update
  }
}

export function listKnownProjects(pluginDataDir: string): KnownProjectSummary[] {
  const records = readProjectsRegistry(pluginDataDir);
  const out: KnownProjectSummary[] = [];
  for (const rec of records) {
    if (!rec || typeof rec.workspaceRoot !== 'string' || !rec.workspaceRoot) continue;
    const workspaceRoot = path.resolve(rec.workspaceRoot);
    const stateFile = path.join(workspaceRoot, '.workstream', 'state.json');
    if (!fs.existsSync(workspaceRoot) || !fs.existsSync(stateFile)) continue;
    out.push({
      workspaceRoot,
      title: rec.title || projectTitleFor(workspaceRoot),
      lastOpenedAt: rec.lastOpenedAt || '',
      taskCount: countTaskDirs(workspaceRoot),
      runningWorkerCount: countRunningWorkers(workspaceRoot),
    });
  }
  out.sort((a, b) => (b.lastOpenedAt || '').localeCompare(a.lastOpenedAt || ''));
  return out;
}

export interface ActiveWorkspaceContext {
  workspaceRoot: string | null;
  conversationId?: string | null;
  updatedAt?: string;
}

export function readActiveWorkspaceContext(pluginDataDir: string): ActiveWorkspaceContext | null {
  const ctx = readJsonSafe<ActiveWorkspaceContext | null>(activeContextPath(pluginDataDir), null);
  if (!ctx || typeof ctx !== 'object') return null;
  return {
    workspaceRoot: typeof ctx.workspaceRoot === 'string' && ctx.workspaceRoot ? ctx.workspaceRoot : null,
    conversationId: typeof ctx.conversationId === 'string' ? ctx.conversationId : null,
    updatedAt: typeof ctx.updatedAt === 'string' ? ctx.updatedAt : undefined,
  };
}

export function writeActiveWorkspaceContext(
  pluginDataDir: string,
  input: { workspaceRoot: string | null; conversationId?: string | null }
): void {
  try {
    writeJsonAtomic(activeContextPath(pluginDataDir), {
      workspaceRoot: input.workspaceRoot ? path.resolve(input.workspaceRoot) : null,
      conversationId: input.conversationId ?? null,
      updatedAt: nowIso(),
    });
  } catch {
    // Non-fatal
  }
}

// === Workspace Resolution Helpers ===

/**
 * Compare two paths by their real filesystem identity (symlinks resolved).
 * Falls back to path.resolve when realpathSync fails.
 */
export function isSameRealPath(a: string, b: string): boolean {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

/**
 * Returns true when `dir` is (or is inside) one of the given plugin install roots.
 * Used to avoid treating the plugin's own directory as a user workspace.
 */
export function isPluginInstallDir(dir: string, pluginRootCandidates: string[]): boolean {
  let realDir: string;
  try {
    realDir = fs.realpathSync(dir);
  } catch {
    realDir = path.resolve(dir);
  }
  for (const candidate of pluginRootCandidates) {
    if (!candidate) continue;
    let realCandidate: string;
    try {
      realCandidate = fs.realpathSync(candidate);
    } catch {
      realCandidate = path.resolve(candidate);
    }
    if (realDir === realCandidate) return true;
    const rel = path.relative(realCandidate, realDir);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true;
  }
  return false;
}

const ACTIVE_CONTEXT_MAX_AGE_MS = 15_000;

/**
 * Returns true when the active workspace context was written recently enough
 * to be considered authoritative for the current host session.
 */
export function isActiveContextFresh(
  ctx: ActiveWorkspaceContext | null,
  nowMs?: number,
  maxAgeMs?: number
): boolean {
  if (!ctx || !ctx.updatedAt) return false;
  const ts = Date.parse(ctx.updatedAt);
  if (Number.isNaN(ts)) return false;
  const now = nowMs ?? Date.now();
  const maxAge = maxAgeMs ?? ACTIVE_CONTEXT_MAX_AGE_MS;
  return now - ts <= maxAge;
}

// === Local Project Discovery ===

const DISCOVERY_SKIP_DIRS = new Set(['node_modules', '.git', '.workstream']);
const DISCOVERY_MAX_RESULTS = 50;

function dirMtimeMs(dir: string): number {
  try {
    return fs.statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

function realPathOrResolve(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isGitRepoOrWorkstream(dir: string): { git: boolean; workstream: boolean } {
  const git = fs.existsSync(path.join(dir, '.git'));
  const workstream = fs.existsSync(path.join(dir, '.workstream', 'state.json'));
  return { git, workstream };
}

/**
 * Discover local projects by scanning known projects and sibling directories
 * of common dev roots. Returns initialized Workstream projects first, then
 * uninitialized local git repos.
 */
export function discoverLocalProjects(
  pluginDataDir: string,
  extraSearchRoots?: string[]
): DiscoveredProjectItem[] {
  const known = listKnownProjects(pluginDataDir);
  const seen = new Set<string>();
  const items: DiscoveredProjectItem[] = [];

  // 1. All known (initialized) projects.
  for (const k of known) {
    const key = realPathOrResolve(k.workspaceRoot);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      workspaceRoot: k.workspaceRoot,
      title: k.title,
      initialized: true,
      taskCount: k.taskCount,
      runningWorkerCount: k.runningWorkerCount,
      lastModifiedAt: k.lastOpenedAt || '',
    });
  }

  // 2. Scan parent dirs of known projects + standard dev roots + extras.
  const searchRoots = new Set<string>();
  const addRoot = (p: string | undefined | null) => {
    if (!p || typeof p !== 'string') return;
    const resolved = path.resolve(p);
    try {
      if (fs.statSync(resolved).isDirectory()) searchRoots.add(resolved);
    } catch {
      // Skip non-existent roots
    }
  };

  for (const k of known) addRoot(path.dirname(k.workspaceRoot));
  const home = os.homedir();
  for (const name of ['dev', 'Developer', 'Projects', 'workspace', 'code']) {
    addRoot(path.join(home, name));
  }
  for (const extra of extraSearchRoots || []) addRoot(extra);

  const discovered: Array<{ dir: string; mtime: number }> = [];

  for (const root of searchRoots) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || DISCOVERY_SKIP_DIRS.has(entry.name)) continue;
      const dir = path.join(root, entry.name);
      const { git, workstream } = isGitRepoOrWorkstream(dir);
      if (!git && !workstream) continue;
      const key = realPathOrResolve(dir);
      if (seen.has(key)) continue;
      seen.add(key);
      discovered.push({ dir, mtime: dirMtimeMs(dir) });
    }
  }

  // Sort uninitialized by mtime desc, cap at 50 total.
  discovered.sort((a, b) => b.mtime - a.mtime);
  for (const d of discovered) {
    if (items.length >= DISCOVERY_MAX_RESULTS) break;
    const { workstream } = isGitRepoOrWorkstream(d.dir);
    items.push({
      workspaceRoot: d.dir,
      title: path.basename(d.dir) || 'Project',
      initialized: workstream,
      taskCount: workstream ? countTaskDirs(d.dir) : 0,
      runningWorkerCount: workstream ? countRunningWorkers(d.dir) : 0,
      lastModifiedAt: new Date(d.mtime).toISOString(),
    });
  }

  // Final sort: initialized first by lastModifiedAt desc, then uninitialized by mtime desc.
  items.sort((a, b) => {
    if (a.initialized !== b.initialized) return a.initialized ? -1 : 1;
    return (b.lastModifiedAt || '').localeCompare(a.lastModifiedAt || '');
  });

  return items.slice(0, DISCOVERY_MAX_RESULTS);
}

export function recordConversationWorkspace(
  pluginDataDir: string,
  conversationId: string,
  workspaceRoot: string
): void {
  try {
    if (!conversationId) return;
    const mapPath = conversationWorkspacesPath(pluginDataDir);
    const map = readJsonSafe<Record<string, string>>(mapPath, {});
    map[conversationId] = path.resolve(workspaceRoot);
    writeJsonAtomic(mapPath, map);
  } catch {
    // Non-fatal
  }
}

export function readConversationWorkspace(
  pluginDataDir: string,
  conversationId: string
): string | null {
  try {
    const map = readJsonSafe<Record<string, string>>(conversationWorkspacesPath(pluginDataDir), {});
    const root = map?.[conversationId];
    return typeof root === 'string' && root ? path.resolve(root) : null;
  } catch {
    return null;
  }
}

export function readGlobalProfiles(pluginDataDir: string): WorkerProfilesConfig {
  const profiles = readJsonSafe<WorkerProfilesConfig | null>(globalProfilesPath(pluginDataDir), null);
  if (profiles && typeof profiles === 'object' && profiles.defaultProfile) {
    return profiles;
  }
  return defaultWorkerProfiles();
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
  readonly createIfMissing: boolean;
  private readonly globalProfilesFile: string;

  constructor(options: {
    workspaceRoot?: string;
    pluginDataDir?: string;
    createIfMissing?: boolean;
  }) {
    this.pluginDataDir =
      options.pluginDataDir ||
      process.env.WORKSTREAM_DATA_DIR ||
      process.env.PLUGIN_DATA ||
      path.join(process.env.HOME || '/tmp', '.gemini', 'config', 'plugin-data', 'agy-workstream');
    this.createIfMissing = options.createIfMissing !== false;
    this.globalProfilesFile = globalProfilesPath(this.pluginDataDir);

    if (options.workspaceRoot) {
      this.workspaceRoot = path.resolve(options.workspaceRoot);
      this.workstreamDir = path.join(this.workspaceRoot, '.workstream');
    } else {
      const cwd = process.cwd();
      const cwdState = path.join(cwd, '.workstream', 'state.json');
      if (fs.existsSync(cwdState)) {
        this.workspaceRoot = cwd;
        this.workstreamDir = path.join(cwd, '.workstream');
      } else {
        const hash = crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 12);
        this.workspaceRoot = cwd;
        this.workstreamDir = path.join(this.pluginDataDir, 'workstreams', hash);
      }
    }
    if (this.createIfMissing || this.isInitialized()) {
      this.ensureLayout();
    }
  }

  isInitialized(): boolean {
    return fs.existsSync(this.statePath);
  }

  initializeProject(title?: string): WorkstreamState {
    this.ensureLayout();
    const current = this.getState();
    const timestamp = nowIso();
    const next: WorkstreamState = {
      ...current,
      active: true,
      initialized: true,
      title: title || current.title,
      workspaceRoot: this.workspaceRoot,
      workstreamDir: this.workstreamDir,
      createdAt: current.createdAt || timestamp,
      updatedAt: timestamp,
    };
    writeJsonAtomic(this.statePath, next);
    try {
      registerKnownProject(this.pluginDataDir, {
        workspaceRoot: this.workspaceRoot,
        title: next.title,
      });
    } catch {
      // Non-fatal registry update
    }
    this.excludeWorkstreamDirFromGit();
    return next;
  }

  private excludeWorkstreamDirFromGit(): void {
    try {
      const dotGit = path.join(this.workspaceRoot, '.git');
      let gitDir = dotGit;
      if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
        const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (!match) return;
        gitDir = path.resolve(this.workspaceRoot, match[1].trim());
      }
      const infoDir = path.join(gitDir, 'info');
      if (!fs.existsSync(infoDir)) return;
      const excludePath = path.join(infoDir, 'exclude');
      const gitignorePath = path.join(this.workspaceRoot, '.gitignore');
      const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
      const gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
      const covered =
        /^\.workstream\/?\s*$/m.test(existing) || /^\.workstream\/?\s*$/m.test(gitignore);
      if (covered) return;
      const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
      const suffix = existing.length > 0 && !existing.endsWith('\n\n') && existing.length > 0 ? '\n' : '';
      fs.appendFileSync(excludePath, `${prefix}${suffix}.workstream/\n`, 'utf8');
    } catch {
      // Non-fatal git exclude update
    }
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
    if (this.isInitialized()) {
      try {
        registerKnownProject(this.pluginDataDir, {
          workspaceRoot: this.workspaceRoot,
          title: next.title,
        });
      } catch {
        // Non-fatal registry update
      }
    }
    if (next.orchestratorConversationId) {
      this.registerOrchestratorConversation(next.orchestratorConversationId);
      try {
        recordConversationWorkspace(
          this.pluginDataDir,
          next.orchestratorConversationId,
          this.workspaceRoot
        );
      } catch {
        // Non-fatal workspace binding update
      }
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
    if (fs.existsSync(this.profilesPath)) {
      const profiles = readJsonSafe<WorkerProfilesConfig | null>(this.profilesPath, null);
      if (profiles && typeof profiles === 'object' && profiles.defaultProfile) {
        if (!fs.existsSync(this.globalProfilesFile)) {
          try {
            writeJsonAtomicIfChanged(this.globalProfilesFile, profiles);
          } catch {
            // Non-fatal global profile seed
          }
        }
        return profiles;
      }
    }
    if (fs.existsSync(this.globalProfilesFile)) {
      return readGlobalProfiles(this.pluginDataDir);
    }
    return defaultWorkerProfiles();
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
    // Worker CLI profiles are machine-global: always persist to profiles.json,
    // and mirror into the project-scoped file when one already exists (or when
    // the project is initialized) so older readers keep working.
    writeJsonAtomic(this.globalProfilesFile, next);
    if (fs.existsSync(this.profilesPath) || this.isInitialized()) {
      writeJsonAtomic(this.profilesPath, next);
    }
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
