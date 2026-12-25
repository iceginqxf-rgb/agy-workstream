export type TaskStatus = 'todo' | 'in_progress' | 'in_review' | 'done' | 'canceled';
export type WorkerProvider = 'codex' | 'droid' | 'pi' | 'claude' | 'antigravity';
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type WorkerRole = 'default' | 'implementation' | 'review' | 'research' | 'verification';

export interface WorkerProfileSelection {
  provider: WorkerProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
}

export interface TaskRecord {
  id: string;
  title: string;
  notes: string;
  status: TaskStatus;
  stage: string | null;
  priority?: 'Urgent' | 'High' | 'Medium' | 'Low';
  parentTaskId?: string | null;
  links: Array<
    | { session_id: string }
    | { pr_url: string }
    | { document: { path: string; label?: string } }
    | { url: { url: string; label?: string } }
    | { experiment: { path: string; label?: string } }
  >;
  githubIssue?: {
    owner: string;
    repo: string;
    number: number;
    url: string;
  } | null;
  updatedAt: string;
}

export interface WorkerRunMeta {
  workerId: string;
  taskId: string;
  title: string;
  role: WorkerRole;
  provider: WorkerProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  sessionId?: string | null;
  status: 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'interrupted';
  failureReason?: string | null;
  latestActivity?: string | null;
  orchestratorNotified: boolean;
  createdAt: string;
  finishedAt?: string | null;
}

export interface HandoffRecord {
  workerId: string;
  taskId: string;
  timestamp: string;
  successState: 'success' | 'partial' | 'failure';
  returnToOrchestrator: boolean;
  handoff: {
    whatWasImplemented: string;
    whatWasLeftUndone: string;
    verification: {
      commandsRun: Array<{ command: string; exitCode: number; observation: string }>;
    };
    discoveredIssues: Array<{
      severity: 'blocking' | 'non_blocking' | 'suggestion';
      description: string;
      suggestedFix?: string;
    }>;
    salientSummary: string;
  };
}

export interface PendingQuestionSet {
  id: string;
  owner: string;
  threadId?: string | null;
  taskId?: string | null;
  status: 'pending' | 'answered' | 'withdrawn' | 'dismissed';
  questions: Array<{
    header: string;
    question: string;
    context: string;
    detailedContext?: string;
    options: string[];
    multiSelect?: boolean;
  }>;
  createdAt: string;
}

export interface AttentionItem {
  id: string;
  note: string;
  target: string;
  resolvedPath: string;
  taskId?: string | null;
  dismissed: boolean;
  createdAt: string;
}

export interface ThreadPost {
  id: string;
  threadId: string;
  author: 'orchestrator' | 'user' | 'system';
  text: string;
  taskIds: string[];
  createdAt: string;
}

export interface SharedFileEntry {
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface DetectedCliInfo {
  provider: WorkerProvider;
  label: string;
  binary: string | null;
  available: boolean;
  path: string | null;
  suggestedModels: string[];
  modelOptions?: Array<{ id: string; label: string }>;
  supportsResume: boolean;
  supportsOutputSchema: boolean;
  notes?: string;
}

export interface WorkstreamSnapshot {
  state: {
    active: boolean;
    title: string;
    workspaceRoot: string;
    workstreamDir: string;
    orchestratorConversationId?: string | null;
    rail: {
      enabled: boolean;
      owner?: string;
      repo?: string;
      projectNumber?: number;
      projectTitle?: string;
      autoSyncOnTaskUpdate: boolean;
      lastSyncedAt?: string | null;
      lastError?: string | null;
    };
  };
  tasks: TaskRecord[];
  waitingTaskIds: string[];
  ledger: {
    progressEstimate: number;
    current: string;
    history: Array<{ ts: string; text: string }>;
    updatedAt: string;
  };
  workers: WorkerRunMeta[];
  handoffs: Record<string, HandoffRecord>;
  pendingQuestions: PendingQuestionSet[];
  attentionItems: AttentionItem[];
  threads: ThreadPost[];
  sharedFiles: SharedFileEntry[];
  profiles: {
    defaultProfile: WorkerProfileSelection;
    roleOverrides: Partial<Record<Exclude<WorkerRole, 'default'>, WorkerProfileSelection>>;
    autoNotifyOrchestrator: boolean;
    updatedAt: string;
  };
  detectedClis: DetectedCliInfo[];
}
