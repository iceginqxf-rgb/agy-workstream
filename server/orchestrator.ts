import { HOST, type OrchestratorHost } from './data-dir.js';
import { getHostDescriptor } from './host-types.js';
import type { WorkstreamStore } from './storage.js';
import { hasWorkerResult, isNativeWorker, type WorkerRunMeta, type WorkstreamState } from './types.js';

/** The other host, while it orchestrates this project. A project nobody claimed yet is free. */
export function otherOrchestrator(store: WorkstreamStore): OrchestratorHost | null {
  return otherHost(store.getState());
}

function otherHost({ orchestratorHost }: WorkstreamState): OrchestratorHost | null {
  return orchestratorHost && orchestratorHost !== HOST ? orchestratorHost : null;
}

/**
 * One host at a time plans and delegates, or both would dispatch the same task. The first to do so
 * holds the project until the other one takes over. Looking, and the sidebar, are free to both.
 */
export function requireOrchestrator(store: WorkstreamStore): void {
  store.updateState((current) => {
    const other = otherHost(current);
    if (other) {
      throw new Error(`${getHostDescriptor(other).displayName} orchestrates this project now. Nothing was changed. Ask the user whether to continue here, and call take_over_workstream only after they agree.`);
    }
    return current.orchestratorHost ? null : { orchestratorHost: HOST };
  });
}

/** Opening can bind a conversation only when the other host does not own this project. */
export function claimOnOpen(store: WorkstreamStore, conversationId?: string, title?: string): WorkstreamState {
  return store.updateState((current) => ({
    active: true,
    ...(title && { title }),
    ...(conversationId && !otherHost(current) && {
      orchestratorHost: HOST, orchestratorConversationId: conversationId,
    }),
  }));
}

function classifyWorkers(workers: WorkerRunMeta[]) {
  const busy = workers.filter(w => w.status === 'running' || w.status === 'pending');
  const unreviewed = workers.filter(w => hasWorkerResult(w) && !w.archived && !w.orchestratorNotified);
  return { busy, unreviewed };
}

/** 传入整个项目的记录，不能用当前任务源的列表或截断快照判断。 */
export function evaluatePickerLock(
  currentHost: OrchestratorHost, selectedDirValid: boolean, state: WorkstreamState | undefined, workers: WorkerRunMeta[]
) {
  const { busy, unreviewed } = classifyWorkers(workers);
  const locked = getHostDescriptor(currentHost).workspaceMode === 'picker' && selectedDirValid &&
    state?.orchestratorHost === currentHost && (busy.length > 0 || unreviewed.length > 0);
  const blockingSources = locked ? [...new Set([...busy, ...unreviewed].map(w => w.taskSource))] : [];
  const hidden = blockingSources.find(source => source !== state?.taskSource);
  const reason = locked
    ? `暂不能切换或断开项目。运行或排队中 ${busy.length} 个，待复核 ${unreviewed.length} 个。` +
      (hidden ? `请在「设置 → 任务源」切回 ${hidden}，用 list_workers 复核。` : '')
    : null;
  return { locked, reason, busyCount: busy.length, unreviewedCount: unreviewed.length, blockingSources };
}

/** Moves the project to this host, and says what the new Orchestrator has to know. */
export function takeOver(store: WorkstreamStore, conversationId?: string): string {
  let from: OrchestratorHost | null = null;
  store.updateState((current) => {
    from = otherHost(current);
    // The hooks follow the conversation. Without an ID the former one must still stop being it.
    return {
      active: true, orchestratorHost: HOST,
      ...((from || conversationId) && { orchestratorConversationId: conversationId ?? null }),
    };
  });
  const { tasks, workers, pendingQuestions } = store.readActiveSourceView();
  const label = (id: string) => store.taskLabel(id);
  const line = (w: (typeof workers)[number]) => `- ${w.workerId} ${label(w.taskId)} [${w.status}] ${w.role}, ${w.provider}: ${w.title}`;
  const { busy: running, unreviewed } = classifyWorkers(workers);
  const lost = running.filter((w) => isNativeWorker(w));
  const open = tasks.filter((t) => ['in_progress', 'in_review', 'staging'].includes(t.status));
  const questions = pendingQuestions.filter((q) => q.status === 'pending');
  const section = (title: string, lines: string[]) => (lines.length ? `${title}:\n${lines.slice(0, 20).join('\n')}` : '');
  return [
    from ? `Took over from ${getHostDescriptor(from).displayName}.` : `${getHostDescriptor(HOST).displayName} orchestrates this project.`,
    `Now: ${store.getLedger().current}`,
    section('Tasks under way (read each plan.md before you continue)', open.map((t) => `- ${label(t.id)} [${t.status}] ${t.title}`)),
    section('Running CLI workers (attach a watcher to each)', running.filter((w) => !isNativeWorker(w)).map(line)),
    section(`Native subagents of ${from ? getHostDescriptor(from).displayName : 'an earlier session'} (they cannot be continued here: wait for their handoff, or interrupt and dispatch again)`, lost.map(line)),
    section('Results to review', unreviewed.map(line)),
    section('Unanswered questions in the Inbox', questions.map((q) => `- ${q.taskId ? `${label(q.taskId)} ` : ''}${q.questions[0]?.question ?? q.id}`)),
    'What was only said in the other conversation is not recorded. Ask the user where the plans leave something open.',
  ].filter(Boolean).join('\n\n');
}
