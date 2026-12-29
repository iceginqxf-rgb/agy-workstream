/** Messages the sidebar sends to the Orchestrator. Both hosts must word them the same. */
import type { MergeAndVerifyResult, WorkerRunMeta } from '../types';
import type { BackendAction } from './inbox-actions';

export type BufferedInboxAnswer = {
  setId: string;
  taskId?: string | null;
  answers: Array<{ header: string; question: string; answer: string | string[] }>;
};

export function workerReportMessage(worker: WorkerRunMeta): string {
  return `[Workstream Worker ${worker.status}] \`${worker.taskId}\` — ${worker.workerId} (${worker.provider}/${worker.model}): ${worker.latestActivity || worker.failureReason || 'Finished.'}. Review handoff via list_workers / get_worker_logs and update task status.`;
}

const answerLabel = (answer: string | string[]) => (Array.isArray(answer) ? answer.join(', ') : answer);

/** One message for every buffered answer, so the Orchestrator takes a single turn. */
export function answersMessage(items: BufferedInboxAnswer[]): string {
  if (items.length === 1) {
    const [item] = items;
    const lines = item.answers.map((a) => `- ${a.header}: ${answerLabel(a.answer)}`);
    const task = item.taskId ? ` for \`${item.taskId}\`` : '';
    return `[Answered AskUser ${item.setId}${task}]\n${lines.join('\n')}`;
  }
  const lines = items.map((item, idx) => {
    const head = item.taskId ? `\`${item.taskId}\` · ` : '';
    return `${idx + 1}. ${head}${item.answers.map((a) => `${a.header}: ${answerLabel(a.answer)}`).join('; ')}`;
  });
  return `[Answered ${items.length} Inbox Decisions]\n${lines.join('\n')}`;
}

/** The part of an `app_merge_and_verify` call that names what to deliver. */
export function mergeAndVerifyTarget(action: BackendAction): Record<string, unknown> {
  if (action.kind === 'pr') return { prNumbers: action.prNumbers, expectedRepo: action.expectedRepo };
  const { kind, ...rest } = action;
  return { ...rest, action: kind };
}

export function mergeFailureSummary(res: MergeAndVerifyResult | undefined, fallback: string): string {
  const failed = res?.verifyResults?.find((v) => v.exitCode !== 0);
  const reason = (res?.error || (failed ? `${failed.command} exited ${failed.exitCode}` : fallback))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
    .replace(/[.。]+$/, '');
  const merged = res?.mergedPrs?.map((n) => `#${n}`).join(', ');
  return merged ? `${reason} (already merged: ${merged})` : reason;
}
