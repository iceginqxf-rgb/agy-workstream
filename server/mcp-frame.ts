import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { eventWindow } from './workers/event-window.js';
import type { HandoffRecord, TaskRecord, WorkerRunMeta, WorkstreamSnapshot, WorkerTranscript, TranscriptSegment } from './types.js';

export const KiB = 1024;
export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Budget the escaped string, including control characters. Never split a surrogate pair. */
export function preview(value: string, budget: number, tail = false): string {
  if (!value || jsonBytes(value) <= budget) return value;
  const slice = (n: number) => {
    const start = tail ? value.length - n : n;
    const split = /[\uDC00-\uDFFF]/.test(value.charAt(start));
    return tail ? '…' + value.slice(start + Number(split)) : value.slice(0, start - Number(split)) + '…';
  };
  let lo = 0;
  let hi = Math.min(value.length, budget);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (jsonBytes(slice(mid)) <= budget) lo = mid;
    else hi = mid - 1;
  }
  return slice(lo);
}

export function boundedList<T>(items: T[], budget: number, limit = Infinity, tail = false): T[] {
  let count = 0;
  let size = 2;
  while (count < items.length && count < limit) {
    size += jsonBytes(items[tail ? items.length - 1 - count : count]) + 1;
    if (size > budget) break;
    count++;
  }
  return tail ? items.slice(items.length - count) : items.slice(0, count);
}

export function taskSummary(task: TaskRecord) {
  return {
    ...task, title: preview(task.title, 256), notes: preview(task.notes, 200),
    fields: jsonBytes(task.fields ?? {}) <= 256 ? task.fields : {},
    links: boundedList(task.links ?? [], 512),
  };
}

export function workerSummary(worker: WorkerRunMeta) {
  return {
    ...worker, title: preview(worker.title, 256), nativeSubagentBrief: null,
    latestActivity: worker.latestActivity && preview(worker.latestActivity, 256, true),
  };
}

export function handoffSummary(record: HandoffRecord): HandoffRecord {
  const h = record.handoff;
  if (!h) return record;
  return {
    ...record,
    handoff: {
      salientSummary: preview(h.salientSummary, 384),
      whatWasImplemented: preview(h.whatWasImplemented, 192),
      whatWasLeftUndone: preview(h.whatWasLeftUndone, 128),
      verification: { commandsRun: [] },
      discoveredIssues: (h.discoveredIssues ?? []).slice(0, 3).map(issue => ({
        severity: issue.severity, description: preview(issue.description, 128),
      })),
    },
  };
}

export function compactSnapshot(snap: WorkstreamSnapshot) {
  const { tasks, workers, handoffs, sharedFiles, threads, ledger } = snap;
  const files = boundedList(sharedFiles, 32 * KiB, 150);
  const base = { ...snap, sharedFiles: files, sharedFilesTotal: sharedFiles.length };
  if (jsonBytes(base) < 460 * KiB) {
    return files.length === sharedFiles.length ? base :
      { ...base, truncated: true, hint: 'Only the latest shared files are shown.' };
  }
  const summaries = Object.values(handoffs)
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
    .map(h => [h.workerId, handoffSummary(h)] as const);
  const core = {
    ...base,
    tasks: [], tasksTotal: tasks.length,
    workers: [], workersTotal: workers.length,
    handoffs: {}, handoffsTotal: summaries.length,
    pendingQuestions: boundedList(snap.pendingQuestions.filter(q => q.status === 'pending'), 32 * KiB, Infinity, true),
    attentionItems: boundedList(snap.attentionItems.filter(a => !a.dismissed), 8 * KiB, Infinity, true),
    threads: boundedList(threads, 12 * KiB, 50, true),
    ledger: { ...ledger, current: preview(ledger.current, 2048), history: boundedList(ledger.history, 8 * KiB, 50, true) },
    truncated: true,
    hint: 'Snapshot summarized. Use read_task or list_workers with workerId for details.',
  };
  // Reserve room for the inbox and settings before sharing space between the lists.
  const available = 480 * KiB - jsonBytes(core);
  const recentTasks = boundedList(tasks.map(taskSummary), available * 0.42, Infinity, true);
  const recentWorkers = boundedList(workers.map(workerSummary), available * 0.36);
  const remaining = available - jsonBytes(recentTasks) - jsonBytes(recentWorkers);
  return {
    ...core, tasks: recentTasks, workers: recentWorkers,
    handoffs: Object.fromEntries(boundedList(summaries, remaining)),
  };
}

// Inspect the SDK's final envelope, including errors, id, JSON escaping and the newline.
// The indivisible HTML resource has its own limit. Never send a partial page.
export class FrameLimitedTransport extends StdioServerTransport {
  private readonly onAccepted = new Map<string | number, () => void>();

  beforeSend(request: { requestId: string | number; signal: AbortSignal }, callback: () => void) {
    if (request.signal.aborted) return;
    this.onAccepted.set(request.requestId, callback);
    request.signal.addEventListener('abort', () => this.onAccepted.delete(request.requestId), { once: true });
  }

  override send(message: JSONRPCMessage) {
    const result = 'result' in message ? message.result : undefined;
    const resource = result && 'contents' in result;
    const id = 'id' in message && !('method' in message) ? message.id : undefined;
    const accepted = id === undefined ? undefined : this.onAccepted.get(id);
    if (id !== undefined) this.onAccepted.delete(id);
    if (jsonBytes(message) + 1 < (resource ? 1024 : 512) * KiB) {
      // Commit only included acknowledgements, before the client can observe the reply.
      if (result && !result.isError) accepted?.();
      return super.send(message);
    }

    const hint = 'Response truncated to protect the MCP connection. Request a smaller selection.';
    if (id !== undefined && jsonBytes(id) < 480 * KiB) {
      if (result && 'content' in result) {
        return super.send({ jsonrpc: '2.0', id, result: {
          content: [{ type: 'text', text: hint }], structuredContent: { truncated: true, hint },
          isError: result.isError,
        } });
      }
      return super.send({ jsonrpc: '2.0', id, error: { code: -32603, message: hint, data: { truncated: true } } });
    }
    return super.send({ jsonrpc: '2.0', error: { code: -32600, message: hint } });
  }
}

export function logTail(file: string, tail: number, maxBytes: number) {
  const window = eventWindow(file, 256 * KiB, true);
  const lines: string[] = [];
  let remaining = maxBytes;
  let truncated = window.truncated;
  for (let i = window.lines.length - 1; i >= 0; i--) {
    const line = window.lines[i];
    if (!line.trim()) continue;
    if (lines.length >= tail || remaining < 48) {
      truncated = true;
      break;
    }
    const limit = Math.min(remaining, 8 * KiB);
    const clipped = (i === 0 && window.partial) || Buffer.byteLength(line) > limit;
    const text = clipped ? JSON.stringify({ truncated: true, preview: preview(line, limit - 32, true) }) : line;
    truncated ||= clipped;
    lines.push(text);
    remaining -= Buffer.byteLength(text) + 1;
  }
  return { lines: lines.reverse(), truncated };
}

export function compactTranscript(input: WorkerTranscript & { truncated?: boolean }) {
  if (input.rounds.length <= 64 && input.entries.length <= 500 && jsonBytes(input) <= 320 * KiB) return input;
  const rounds = input.rounds.slice(-64);
  const last = rounds.at(-1);
  if (last && jsonBytes([last]) >= 240 * KiB) {
    const segments = last.segments.slice(-100).map((s): TranscriptSegment =>
      s.kind === 'activity' ? { ...s, steps: boundedList(s.steps, 24 * KiB, 50, true) }
        : { ...s, text: preview(s.text, 96 * KiB, true) });
    rounds[rounds.length - 1] = {
      ...last,
      prompt: { ...last.prompt, text: preview(last.prompt.text, 12 * KiB) },
      segments: boundedList(segments, 190 * KiB, 100, true),
      producedFiles: boundedList(last.producedFiles, 16 * KiB),
    };
  }
  const entries = input.entries.slice(-500);
  const final = entries.at(-1);
  if (final && 'text' in final) entries[entries.length - 1] = { ...final, text: preview(final.text, 48 * KiB, true) };
  return {
    ...input, truncated: true,
    rounds: boundedList(rounds, 240 * KiB, 64, true),
    entries: boundedList(entries, 64 * KiB, 500, true),
    producedFiles: boundedList(input.producedFiles, 16 * KiB),
  };
}
