#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { RailGitHubSync } from './rail/github-sync.js';
import {
  AskQuestionItemSchema,
  FieldValueSchema,
  HandoffSubmissionSchema,
  ReasoningEffortSchema,
  StageSchema,
  TaskIdSchema,
  TaskLinkSchema,
  TaskPrioritySchema,
  TaskStatusSchema,
  WorkerProfileSelectionSchema,
  WorkerProviderSchema,
  WorkerRoleSchema,
} from './schemas.js';
import { WorkstreamStore } from './storage.js';
import type { WorkstreamSnapshot } from './types.js';
import { detectAllClis } from './workers/adapters.js';
import { WorkerRunner } from './workers/runner.js';
import { parseWorkerTranscript } from './workers/transcript.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_URI = 'ui://workstream/app.html';
const DEFAULT_UI_HTML = path.resolve(__dirname, '..', 'ui', 'index.html');

const PANE_META = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'Workstream', hideFloatingComposer: false },
      { type: 'global', title: 'Workstream' },
    ],
  },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

let activeStore = new WorkstreamStore({});
let activeRunner = new WorkerRunner(activeStore);
let activeRail = new RailGitHubSync(activeStore);

function ensureWorkspace(workspaceRoot?: string, orchestratorConversationId?: string): WorkstreamStore {
  if (workspaceRoot) {
    const resolved = path.resolve(workspaceRoot);
    const expectedDir = path.join(resolved, '.workstream');
    if (resolved !== activeStore.workspaceRoot || activeStore.workstreamDir !== expectedDir) {
      activeStore = new WorkstreamStore({ workspaceRoot: resolved });
      activeRunner = new WorkerRunner(activeStore);
      activeRail = new RailGitHubSync(activeStore);
    }
  }
  if (orchestratorConversationId) {
    activeStore.saveState({ active: true, orchestratorConversationId });
  }
  return activeStore;
}

function buildSnapshot(): WorkstreamSnapshot {
  const state = activeStore.getState();
  const { tasks } = activeStore.listTasks();
  const workers = activeStore.listWorkers();
  const handoffs = activeStore.listHandoffs();
  const pendingQuestions = activeStore.listQuestionSets();
  const attentionItems = activeStore.listAttentionItems();
  const threads = activeStore.listThreadPosts(200);
  const sharedFiles = activeStore.listSharedFiles();
  const profiles = activeStore.getProfiles();
  const detectedClis = detectAllClis();
  const waitingTaskIds = activeStore.computeWaitingTaskIds(workers, pendingQuestions);
  return {
    state,
    tasks,
    waitingTaskIds,
    ledger: activeStore.getLedger(),
    workers,
    handoffs,
    pendingQuestions,
    attentionItems,
    threads,
    sharedFiles,
    profiles,
    detectedClis,
  };
}

function readUiHtml(): string {
  const htmlPath = process.env.WORKSTREAM_UI_HTML || DEFAULT_UI_HTML;
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return `<!doctype html><html><body><p>Workstream UI bundle not found at ${htmlPath}. Run <code>pnpm build</code>.</p></body></html>`;
}

function jsonResult(text: string, data: unknown) {
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: data as Record<string, unknown>,
  };
}

// Mark a terminal (completed/failed) worker as acknowledged by the Orchestrator
// so it stops surfacing as a pending completion in the Inbox.
function ackTerminalWorker(store: WorkstreamStore, workerId: string): void {
  const meta = store.readWorkerMeta(workerId);
  if (meta && (meta.status === 'completed' || meta.status === 'failed') && !meta.orchestratorNotified) {
    meta.orchestratorNotified = true;
    store.saveWorkerMeta(meta);
  }
}

function ackTerminalWorkersForTask(store: WorkstreamStore, taskId: string): void {
  for (const meta of store.listWorkers()) {
    if (meta.taskId === taskId && (meta.status === 'completed' || meta.status === 'failed') && !meta.orchestratorNotified) {
      meta.orchestratorNotified = true;
      store.saveWorkerMeta(meta);
    }
  }
}

const server = new McpServer({
  name: 'agy-workstream',
  version: '0.1.0',
});

// UI Resource (single-file HTML rendered in Antigravity aux_pane / global view)
server.registerResource(
  'workstream-ui',
  APP_URI,
  {
    title: 'Workstream Control Plane',
    description: 'Right-sidebar control plane for Workstream tasks, workers, inbox, threads, and Rail sync.',
    mimeType: 'text/html;profile=mcp-app',
    _meta: { ui: { prefersBorder: false } },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: readUiHtml(),
      },
    ],
  })
);

// === Primary Entry Tool (opens sidebar) ===
server.registerTool(
  'open_workstream',
  {
    title: 'Workstream',
    description:
      'Initialize or open the Workstream control plane sidebar for the given workspace and optionally bind the Orchestrator conversation ID.',
    inputSchema: {
      workspaceRoot: z.string().optional(),
      title: z.string().optional(),
      orchestratorConversationId: z.string().optional(),
    },
    _meta: PANE_META,
  },
  async ({ workspaceRoot, title, orchestratorConversationId }) => {
    const store = ensureWorkspace(workspaceRoot, orchestratorConversationId);
    if (title || orchestratorConversationId || workspaceRoot) {
      store.saveState({
        active: true,
        ...(title ? { title } : {}),
        ...(orchestratorConversationId ? { orchestratorConversationId } : {}),
      });
    }
    const snap = buildSnapshot();
    return jsonResult(
      `Workstream "${snap.state.title}" is ready (${snap.tasks.length} tasks, ${snap.workers.length} workers).`,
      snap
    );
  }
);

// === Task Management Tools ===
server.registerTool(
  'create_task',
  {
    title: 'Create Workstream Task',
    description: 'Create a deliverable task (TASK-N) with task.json and plan.md BEFORE spawning any worker.',
    inputSchema: {
      title: z.string().min(1),
      notes: z.string().optional(),
      status: TaskStatusSchema.optional(),
      stage: StageSchema.nullable().optional(),
      priority: TaskPrioritySchema.optional(),
      parentTaskId: TaskIdSchema.nullable().optional(),
      fields: z.record(FieldValueSchema).optional(),
      links: z.array(TaskLinkSchema).optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async (args) => {
    const store = ensureWorkspace(args.workspaceRoot);
    let task = store.createTask({
      title: args.title,
      notes: args.notes,
      status: args.status,
      stage: args.stage,
      priority: args.priority,
      parentTaskId: args.parentTaskId,
      fields: args.fields,
      links: args.links,
    });
    if (store.getState().rail.enabled && store.getState().rail.autoSyncOnTaskUpdate) {
      try {
        task = await activeRail.syncTask(task);
      } catch {
        // Sync failure recorded in state.rail.lastError
      }
    }
    return jsonResult(`Created ${task.id}: ${task.title} (${task.status})`, {
      task,
      planPath: store.taskPlanPath(task.id),
    });
  }
);

server.registerTool(
  'read_task',
  {
    title: 'Read Workstream Task',
    description: 'Read a task record and its plan.md path from disk.',
    inputSchema: {
      taskId: TaskIdSchema,
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ taskId, workspaceRoot }) => {
    const store = ensureWorkspace(workspaceRoot);
    const task = store.readTask(taskId);
    if (!task) throw new Error(`Task ${taskId} not found`);
    const planPath = store.taskPlanPath(taskId);
    const plan = fs.existsSync(planPath) ? fs.readFileSync(planPath, 'utf8') : '';
    return jsonResult(`${task.id} (${task.status}): ${task.title}`, { task, planPath, plan });
  }
);

server.registerTool(
  'list_tasks',
  {
    title: 'List Workstream Tasks',
    description: 'List all tasks in the current workstream, optionally filtered by status.',
    inputSchema: {
      statuses: z.array(TaskStatusSchema).optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ statuses, workspaceRoot }) => {
    const store = ensureWorkspace(workspaceRoot);
    const result = store.listTasks(statuses);
    const summary = result.tasks.map((t) => `- \`${t.id}\` [${t.status}] ${t.title}`).join('\n') || '(no tasks)';
    return jsonResult(summary, result);
  }
);

server.registerTool(
  'update_task',
  {
    title: 'Update Workstream Task',
    description: 'Update task title, notes, status, stage, priority, parentTaskId, fields, or links.',
    inputSchema: {
      taskId: TaskIdSchema,
      title: z.string().min(1).optional(),
      notes: z.string().optional(),
      status: TaskStatusSchema.optional(),
      stage: StageSchema.nullable().optional(),
      priority: TaskPrioritySchema.optional(),
      parentTaskId: TaskIdSchema.nullable().optional(),
      fields: z.record(FieldValueSchema.nullable()).optional(),
      addLinks: z.array(TaskLinkSchema).optional(),
      removeLinks: z.array(TaskLinkSchema).optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ taskId, workspaceRoot, ...patch }) => {
    const store = ensureWorkspace(workspaceRoot);
    let task = store.updateTask(taskId, patch);
    if (
      patch.status === 'in_review' ||
      patch.status === 'done' ||
      patch.status === 'canceled'
    ) {
      ackTerminalWorkersForTask(store, taskId);
    }
    if (store.getState().rail.enabled && store.getState().rail.autoSyncOnTaskUpdate) {
      try {
        task = await activeRail.syncTask(task);
      } catch {
        // Sync failure recorded in state.rail.lastError
      }
    }
    return jsonResult(`Updated ${task.id}: ${task.status}`, { task });
  }
);

server.registerTool(
  'delete_task',
  {
    title: 'Delete Workstream Task',
    description: 'Delete a mistaken/duplicate task and its folder. Prefer status=canceled for abandoned work.',
    inputSchema: {
      taskId: TaskIdSchema,
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ taskId, workspaceRoot }) => {
    const store = ensureWorkspace(workspaceRoot);
    const res = store.deleteTask(taskId);
    return jsonResult(res.deleted ? `Deleted ${taskId} (${res.files.length} files).` : `${taskId} not found.`, res);
  }
);

// === Worker Orchestration Tools ===
const onWorkerUpdate = async (meta: ReturnType<WorkstreamStore['listWorkers']>[number]) => {
  const badgeStatus =
    meta.status === 'running' ? 'running' : meta.status === 'completed' ? 'review' : 'idle';
  await activeRail.postAgentBadge(meta.taskId, {
    provider: meta.provider,
    session: meta.workerId,
    status: badgeStatus,
    summary: meta.latestActivity || undefined,
  });
};

server.registerTool(
  'spawn_worker',
  {
    title: 'Spawn Workstream Worker',
    description:
      'Dispatch a non-blocking worker for an existing taskId using the configured CLI (codex, droid, pi, claude) or native antigravity fallback.',
    inputSchema: {
      taskId: TaskIdSchema,
      title: z.string().min(1),
      prompt: z.string().min(10),
      role: WorkerRoleSchema.optional(),
      provider: WorkerProviderSchema.optional(),
      model: z.string().optional(),
      reasoningEffort: ReasoningEffortSchema.optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async (args) => {
    ensureWorkspace(args.workspaceRoot);
    const meta = await activeRunner.spawnWorker({
      taskId: args.taskId,
      title: args.title,
      prompt: args.prompt,
      role: args.role,
      provider: args.provider,
      model: args.model,
      reasoningEffort: args.reasoningEffort,
      onStatusChange: onWorkerUpdate,
    });
    const text =
      meta.provider === 'antigravity'
        ? `Prepared native subagent brief for ${meta.workerId} (${meta.taskId}). Call invoke_subagent with the returned nativeSubagentBrief.`
        : `Spawned worker ${meta.workerId} (${meta.provider} · ${meta.model} · ${meta.reasoningEffort}) on ${meta.taskId}. Status: ${meta.status}.`;
    return jsonResult(text, { worker: meta });
  }
);

server.registerTool(
  'list_workers',
  {
    title: 'List Workstream Workers',
    description: 'List all spawned workers, their live status, CLI provider, model, and latest activity.',
    inputSchema: {
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workspaceRoot }) => {
    const store = ensureWorkspace(workspaceRoot);
    for (const w of store.listWorkers()) {
      ackTerminalWorker(store, w.workerId);
    }
    const workers = store.listWorkers();
    const handoffs = store.listHandoffs();
    const summary =
      workers
        .map((w) => `- ${w.workerId} [${w.status}] ${w.taskId} (${w.provider}/${w.model}) ${w.latestActivity || ''}`)
        .join('\n') || '(no workers)';
    return jsonResult(summary, { workers, handoffs });
  }
);

server.registerTool(
  'send_worker_message',
  {
    title: 'Resume or Message Worker',
    description: 'Resume a finished/failed/interrupted worker session with follow-up instructions.',
    inputSchema: {
      workerId: z.string().min(1),
      message: z.string().min(1),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workerId, message, workspaceRoot }) => {
    ensureWorkspace(workspaceRoot);
    const meta = await activeRunner.resumeWorker(workerId, message, onWorkerUpdate);
    return jsonResult(`Resumed ${workerId} (${meta.status}).`, { worker: meta });
  }
);

server.registerTool(
  'interrupt_worker',
  {
    title: 'Interrupt Worker',
    description: 'Stop a running worker process while keeping its worktree and session record.',
    inputSchema: {
      workerId: z.string().min(1),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workerId, workspaceRoot }) => {
    ensureWorkspace(workspaceRoot);
    const meta = activeRunner.interruptWorker(workerId);
    return jsonResult(`Interrupted ${workerId}.`, { worker: meta });
  }
);

server.registerTool(
  'get_worker_logs',
  {
    title: 'Get Worker Logs',
    description: 'Fetch the tail of normalized JSONL logs for a worker run.',
    inputSchema: {
      workerId: z.string().min(1),
      tail: z.number().int().min(1).max(500).optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workerId, tail, workspaceRoot }) => {
    const store = ensureWorkspace(workspaceRoot);
    ackTerminalWorker(store, workerId);
    const lines = store.readWorkerLogs(workerId, tail ?? 80);
    const handoff = store.readHandoff(workerId);
    return jsonResult(lines.join('\n') || '(no logs yet)', { workerId, lines, handoff });
  }
);

server.registerTool(
  'submit_handoff',
  {
    title: 'Submit Worker Handoff',
    description: 'Validate and record a worker structured handoff (mandatory for workers before exiting).',
    inputSchema: HandoffSubmissionSchema.shape,
  },
  async (args) => {
    const handoffRecord = {
      ...args,
      timestamp: new Date().toISOString(),
    };
    const file = activeStore.saveHandoff(handoffRecord);
    const meta = activeStore.readWorkerMeta(args.workerId);
    if (meta) {
      meta.handoffPath = file;
      meta.status = args.successState === 'failure' ? 'failed' : 'completed';
      meta.failureReason = null;
      meta.latestActivity = args.handoff.salientSummary.slice(0, 180);
      meta.finishedAt = new Date().toISOString();
      activeStore.saveWorkerMeta(meta);
      await onWorkerUpdate(meta);
    }
    if (args.returnToOrchestrator || args.successState !== 'success') {
      if (activeStore.readTask(args.taskId)) {
        activeStore.updateTask(args.taskId, { status: 'in_review' });
      }
    }
    return jsonResult(`Handoff recorded for ${args.workerId} (${args.successState}).`, {
      handoff: handoffRecord,
      path: file,
    });
  }
);

// === Ledger, Threads, Attention & Non-blocking AskUser ===
server.registerTool(
  'update_ledger',
  {
    title: 'Update Workstream Ledger',
    description: 'Update progress estimate (0-100), current summary, and optional milestone history entry.',
    inputSchema: {
      progressEstimate: z.number().min(0).max(100).optional(),
      current: z.string().optional(),
      historyEntry: z.string().optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workspaceRoot, ...input }) => {
    const store = ensureWorkspace(workspaceRoot);
    const ledger = store.updateLedger(input);
    return jsonResult(`Ledger updated: ${ledger.progressEstimate}% — ${ledger.current}`, { ledger });
  }
);

server.registerTool(
  'post_update',
  {
    title: 'Post Thread Update',
    description: 'Post a concise user-facing update to the Workstream sidebar Threads feed.',
    inputSchema: {
      text: z.string().min(1),
      threadId: z.string().optional(),
      attachments: z.array(z.string()).optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workspaceRoot, text, threadId, attachments }) => {
    const store = ensureWorkspace(workspaceRoot);
    const post = store.postThreadUpdate({ text, threadId, attachments, author: 'orchestrator' });
    return jsonResult(`Posted update in thread ${post.threadId}`, { post });
  }
);

server.registerTool(
  'request_attention',
  {
    title: 'Request Human Document Review',
    description: 'Flag a plan.md or shared document in the sidebar Inbox for human review.',
    inputSchema: {
      note: z.string().min(1),
      target: z.string().min(1),
      threadId: z.string().optional(),
      taskId: TaskIdSchema.optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workspaceRoot, note, target, threadId, taskId }) => {
    const store = ensureWorkspace(workspaceRoot);
    const item = store.addAttentionItem({ note, target, threadId, taskId });
    return jsonResult(`Requested attention on ${item.target}`, { item });
  }
);

server.registerTool(
  'queue_ask_user',
  {
    title: 'Queue Non-Blocking User Question',
    description:
      'Queue 1-4 decision questions in the sidebar Inbox and return immediately so the Orchestrator can continue unrelated work.',
    inputSchema: {
      questions: z.array(AskQuestionItemSchema).min(1).max(4),
      threadId: z.string().optional(),
      taskId: TaskIdSchema.optional(),
      owner: z.string().optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workspaceRoot, questions, threadId, taskId, owner }) => {
    const store = ensureWorkspace(workspaceRoot);
    const set = store.queueQuestions({ questions, threadId, taskId, owner });
    if (taskId && store.readTask(taskId)) {
      store.updateTask(taskId, { status: 'in_review' });
    }
    return jsonResult(`Queued question set ${set.id} (${set.questions.length} question(s)).`, { questionSet: set });
  }
);

server.registerTool(
  'withdraw_ask_user',
  {
    title: 'Withdraw Pending Questions',
    description: 'Withdraw an obsolete pending question set, or omit questionSetId to list all pending sets.',
    inputSchema: {
      questionSetId: z.string().optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ questionSetId, workspaceRoot }) => {
    const store = ensureWorkspace(workspaceRoot);
    if (!questionSetId) {
      const pending = store.listQuestionSets().filter((s) => s.status === 'pending');
      return jsonResult(`${pending.length} pending question set(s).`, { pending });
    }
    const withdrawn = store.withdrawQuestionSet(questionSetId);
    return jsonResult(`Withdrew question set ${withdrawn.id}.`, { questionSet: withdrawn });
  }
);

// === Rail GitHub Projects v2 Sync Tools ===
server.registerTool(
  'rail_bind_project',
  {
    title: 'Bind Rail GitHub Project v2',
    description: 'Bind this workstream to a GitHub Projects v2 board compatible with Rail Desktop.',
    inputSchema: {
      owner: z.string().optional(),
      repo: z.string().optional(),
      projectNumber: z.number().int().positive(),
      autoSyncOnTaskUpdate: z.boolean().optional(),
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workspaceRoot, ...input }) => {
    ensureWorkspace(workspaceRoot);
    const rail = await activeRail.bindProject(input);
    return jsonResult(
      `Bound Rail GitHub Project #${rail.projectNumber} (${rail.projectTitle}) on ${rail.owner}/${rail.repo}.`,
      { rail }
    );
  }
);

server.registerTool(
  'rail_sync_tasks',
  {
    title: 'Sync Tasks to Rail GitHub Project',
    description: 'Push all local Workstream tasks, statuses, and Fishbone sub-issue relations to the bound GitHub Project v2.',
    inputSchema: {
      workspaceRoot: z.string().optional(),
    },
  },
  async ({ workspaceRoot }) => {
    ensureWorkspace(workspaceRoot);
    const res = await activeRail.syncAllTasks();
    return jsonResult(`Synced ${res.synced} task(s) (${res.errors.length} error(s)).`, res);
  }
);

// === App-Only Tools (called exclusively by the right-sidebar MCP App) ===
server.registerTool(
  'app_get_snapshot',
  {
    title: 'Get Workstream Snapshot',
    description: 'Return the complete current Workstream state for the sidebar UI.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const snap = buildSnapshot();
    return jsonResult('Snapshot loaded.', snap);
  }
);

server.registerTool(
  'app_answer_question',
  {
    title: 'Answer Queued Question',
    description: 'Persist user answers to a pending AskUser question set.',
    inputSchema: {
      questionSetId: z.string().min(1),
      answers: z.array(
        z.object({
          header: z.string(),
          question: z.string(),
          answer: z.union([z.string(), z.array(z.string())]),
        })
      ),
    },
    _meta: APP_ONLY_META,
  },
  async ({ questionSetId, answers }) => {
    const updated = activeStore.answerQuestionSet(questionSetId, answers);
    return jsonResult(`Answered ${updated.id}`, { questionSet: updated });
  }
);

server.registerTool(
  'app_dismiss_attention',
  {
    title: 'Dismiss Attention Item',
    description: 'Mark a RequestAttention document review item as dismissed.',
    inputSchema: { id: z.string().min(1) },
    _meta: APP_ONLY_META,
  },
  async ({ id }) => {
    const item = activeStore.dismissAttentionItem(id);
    return jsonResult(`Dismissed ${id}`, { item });
  }
);

server.registerTool(
  'app_update_worker_profile',
  {
    title: 'Update Worker Profile Settings',
    description: 'Save selected Coding Agent CLI, model, reasoning effort, and auto-notify preference.',
    inputSchema: {
      defaultProfile: WorkerProfileSelectionSchema.optional(),
      roleOverrides: z
        .record(WorkerProfileSelectionSchema.nullable())
        .optional(),
      autoNotifyOrchestrator: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (patch) => {
    const profiles = activeStore.updateProfiles({
      defaultProfile: patch.defaultProfile,
      roleOverrides: patch.roleOverrides as Parameters<WorkstreamStore['updateProfiles']>[0]['roleOverrides'],
      autoNotifyOrchestrator: patch.autoNotifyOrchestrator,
    });
    return jsonResult('Worker profile updated.', { profiles });
  }
);

server.registerTool(
  'app_trigger_rail_sync',
  {
    title: 'Trigger Rail Project Sync',
    description: 'Sync all tasks to the bound Rail GitHub Project v2.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const result = await activeRail.syncAllTasks();
    return jsonResult(`Synced ${result.synced} task(s).`, result);
  }
);

server.registerTool(
  'app_list_github_projects',
  {
    title: 'List GitHub Projects v2',
    description: 'List GitHub Projects v2 boards available for the detected repository owner.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const result = await activeRail.listRepoProjects();
    return jsonResult(
      `Found ${result.projects.length} project(s).`,
      result
    );
  }
);

server.registerTool(
  'app_bind_github_project',
  {
    title: 'Bind GitHub Project v2',
    description: 'Bind this workstream to a GitHub Projects v2 board and trigger an initial bidirectional sync.',
    inputSchema: {
      projectNumber: z.number().int().positive(),
      owner: z.string().optional(),
      repo: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ projectNumber, owner, repo }) => {
    const rail = await activeRail.bindProject({ projectNumber, owner, repo });
    const sync = await activeRail.syncAllTasks();
    return jsonResult(
      `Bound GitHub Project #${rail.projectNumber} (${rail.projectTitle}) and synced ${sync.synced} task(s).`,
      { rail, sync }
    );
  }
);

server.registerTool(
  'app_interrupt_worker',
  {
    title: 'Interrupt Worker (UI)',
    description: 'Interrupt a running worker from the sidebar Agents tab.',
    inputSchema: { workerId: z.string().min(1) },
    _meta: APP_ONLY_META,
  },
  async ({ workerId }) => {
    const worker = activeRunner.interruptWorker(workerId);
    return jsonResult(`Interrupted ${workerId}.`, { worker });
  }
);

server.registerTool(
  'app_ack_worker_event',
  {
    title: 'Acknowledge Worker Completion Notification',
    description: 'Mark a completed/failed worker as notified to the Orchestrator.',
    inputSchema: { workerId: z.string().min(1) },
    _meta: APP_ONLY_META,
  },
  async ({ workerId }) => {
    const meta = activeStore.readWorkerMeta(workerId);
    if (!meta) throw new Error(`Worker ${workerId} not found`);
    meta.orchestratorNotified = true;
    activeStore.saveWorkerMeta(meta);
    return jsonResult(`Acknowledged ${workerId}.`, { worker: meta });
  }
);

server.registerTool(
  'app_detect_clis',
  {
    title: 'Detect Local Coding Agent CLIs',
    description: 'Scan PATH and standard macOS locations for installed coding agent CLIs.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const clis = detectAllClis();
    return jsonResult(`Detected ${clis.filter((c) => c.available).length} available CLI(s).`, { clis });
  }
);

server.registerTool(
  'app_get_worker_transcript',
  {
    title: 'Get Worker Transcript',
    description: 'Parse a worker JSONL event stream into structured chat entries, action groups, and produced files.',
    inputSchema: { workerId: z.string().min(1) },
    _meta: APP_ONLY_META,
  },
  async ({ workerId }) => {
    const worker = activeStore.readWorkerMeta(workerId);
    if (!worker) throw new Error(`Worker ${workerId} not found`);
    const eventsPath = path.join(activeStore.workerRunDir(workerId), 'events.jsonl');
    const transcript = parseWorkerTranscript(
      workerId,
      eventsPath,
      worker.worktreePath,
      activeStore.workspaceRoot
    );
    const handoff = activeStore.readHandoff(workerId);
    return jsonResult(`Loaded transcript for ${workerId} (${transcript.entries.length} entries).`, {
      worker,
      handoff,
      transcript,
    });
  }
);

server.registerTool(
  'app_send_worker_message',
  {
    title: 'Send Follow-up to Worker',
    description: 'Resume a worker CLI session directly from the sidebar Agent Session tab.',
    inputSchema: {
      workerId: z.string().min(1),
      message: z.string().min(1),
      model: z.string().optional(),
      reasoningEffort: ReasoningEffortSchema.optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ workerId, message, model, reasoningEffort }) => {
    const worker = await activeRunner.resumeWorker(workerId, message, {
      model,
      reasoningEffort,
      directUserTurn: true,
      onStatusChange: onWorkerUpdate,
    });
    return jsonResult(`Resumed ${workerId}.`, { worker });
  }
);

server.registerTool(
  'app_archive_worker',
  {
    title: 'Archive or Unarchive Worker',
    description: 'Toggle the archived flag on a worker from the sidebar Agents roster.',
    inputSchema: {
      workerId: z.string().min(1),
      archived: z.boolean(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ workerId, archived }) => {
    const meta = activeStore.readWorkerMeta(workerId);
    if (!meta) throw new Error(`Worker ${workerId} not found`);
    meta.archived = archived;
    activeStore.saveWorkerMeta(meta);
    return jsonResult(`${archived ? 'Archived' : 'Unarchived'} ${workerId}.`, { worker: meta });
  }
);

server.registerTool(
  'app_list_prs',
  {
    title: 'List Repository Pull Requests',
    description: 'Fetch Pull Requests (Open/Merged/Closed) with diff stats and CI status via scoped gh CLI.',
    inputSchema: { forceRefresh: z.boolean().optional() },
    _meta: APP_ONLY_META,
  },
  async ({ forceRefresh }) => {
    const result = await activeRail.listPullRequests(Boolean(forceRefresh));
    return jsonResult(`Loaded ${result.prs.length} PR(s).`, result);
  }
);

server.registerTool(
  'app_merge_pr',
  {
    title: 'Merge Pull Request (UI)',
    description:
      'Merge an open pull request via gh pr merge with a scoped GH_TOKEN, then mark the linked local task done, sync its GitHub Project v2 status to Done, and close the backing issue.',
    inputSchema: {
      prNumber: z.number().int().positive(),
      method: z.enum(['squash', 'merge', 'rebase']).optional(),
      deleteBranch: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ prNumber, method, deleteBranch }) => {
    const result = await activeRail.mergePullRequest({
      prNumber,
      method: method ?? 'squash',
      deleteBranch: deleteBranch ?? true,
    });
    return jsonResult(
      `Merged PR #${result.prNumber} via ${result.method}.` +
        (result.taskId ? ` Linked task ${result.taskId} marked done.` : ' No linked task found.'),
      result
    );
  }
);

server.registerTool(
  'app_update_task_status',
  {
    title: 'Update Task Status (UI)',
    description: 'Update a task status from the sidebar Tasks Board/List view and sync to Rail if enabled.',
    inputSchema: {
      taskId: TaskIdSchema,
      status: TaskStatusSchema,
    },
    _meta: APP_ONLY_META,
  },
  async ({ taskId, status }) => {
    let task = activeStore.updateTask(taskId, { status });
    if (activeStore.getState().rail.enabled && activeStore.getState().rail.autoSyncOnTaskUpdate) {
      try {
        task = await activeRail.syncTask(task);
      } catch {
        // Non-fatal; recorded in state.rail.lastError
      }
    }
    return jsonResult(`Updated ${task.id} -> ${task.status}`, { task });
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('agy-workstream MCP server failed:', err);
  process.exit(1);
});
