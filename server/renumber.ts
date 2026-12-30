import fs from 'node:fs';
import path from 'node:path';
import type { WorkstreamStore } from './storage.js';
import { issueTaskId } from './task-label.js';
import type { TaskRecord } from './types.js';
import { lockWorktree } from './workers/worktree-release.js';

/** Task IDs in running text. An ID is never part of a longer word or path segment such as TASK-1-notes. */
const ID_RE = /[A-Za-z0-9_-]+/g;

export function replaceTaskIds(text: string, ids: ReadonlyMap<string, string>): string {
  return text.replace(ID_RE, (id) => ids.get(id) ?? id);
}

function replaceRecordIds(file: string, text: string, ids: ReadonlyMap<string, string>): string {
  // Legal IDs include "id" and numbers. Only replace text in JSON string values,
  // leaving keys and literal values intact and treating escaped newlines as boundaries.
  const json = (record: string, indent?: number) => {
    if (!record.trim()) return record;
    let changed = false;
    const data = JSON.parse(record, (_key, value) => {
      if (typeof value !== 'string') return value;
      const next = replaceTaskIds(value, ids);
      if (next !== value) changed = true;
      return next;
    });
    return changed ? JSON.stringify(data, null, indent) + (record.endsWith('\n') ? '\n' : '') : record;
  };
  if (file.endsWith('.jsonl')) return text.split('\n').map(line => json(line)).join('\n');
  if (file.endsWith('.json')) return json(text, 2);
  return replaceTaskIds(text, ids);
}

function recordFiles(dir: string): string[] {
  const list = (name: string) => {
    try {
      return fs.readdirSync(path.join(dir, name)).map((entry) => path.join(name, entry));
    } catch {
      return [];
    }
  };
  // Transcripts (runs/*/events.jsonl) and shared documents stay as they were written.
  return [
    'pending-questions.json', 'attention-requests.json', 'threads.jsonl',
    ...list('ledger'),
    ...list('tasks').flatMap((task) => [path.join(task, 'task.json'), path.join(task, 'plan.md')]),
    ...list('runs').map((run) => path.join(run, 'meta.json')),
    ...list('handoffs').filter((file) => file.endsWith('.json')),
  ].filter((file) => fs.statSync(path.join(dir, file), { throwIfNoEntry: false })?.isFile());
}

/**
 * Gives tasks other IDs: their folders, and every record that names them. All at once, because the
 * new ID of one task may be the old one of another.
 *
 * Every file that changes is first copied to `renumbered/<time>`, with the map in `ids.json`. The
 * folders move last and in two steps, so an interrupted run leaves the old state to restore.
 */
export function renumberTasks(dir: string, ids: ReadonlyMap<string, string>): string {
  const tasks = path.join(dir, 'tasks');
  for (const [from, to] of ids) {
    if (!fs.existsSync(path.join(tasks, from))) throw new Error(`Task ${from} not found`);
    if (fs.existsSync(path.join(tasks, to)) && !ids.has(to)) throw new Error(`Task ${to} already exists`);
  }
  const changed = recordFiles(dir).flatMap((file) => {
    const before = fs.readFileSync(path.join(dir, file), 'utf8');
    const after = replaceRecordIds(file, before, ids);
    return after === before ? [] : [{ file, before, after }];
  });
  // Only publish a map for former drafts once every record was readable.
  const backup = path.join(dir, 'renumbered', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(path.join(backup, 'ids.json'), JSON.stringify(Object.fromEntries(ids), null, 2) + '\n');

  for (const { file, before } of changed) {
    fs.mkdirSync(path.dirname(path.join(backup, file)), { recursive: true });
    fs.writeFileSync(path.join(backup, file), before);
  }
  try {
    for (const { file, after } of changed) {
      const target = path.join(dir, file);
      fs.writeFileSync(`${target}.tmp`, after);
      fs.renameSync(`${target}.tmp`, target);
    }
  } catch (err) {
    for (const { file, before } of changed) fs.writeFileSync(path.join(dir, file), before);
    throw err;
  }
  for (const from of ids.keys()) fs.renameSync(path.join(tasks, from), path.join(tasks, `.moving-${from}`));
  for (const [from, to] of ids) fs.renameSync(path.join(tasks, `.moving-${from}`), path.join(tasks, to));
  return backup;
}

const isLegacyOrDraft = (id: string) => /^(?:TASK|DRAFT)-\d+$/.test(id);

/**
 * Makes the local ID of every task on a GitHub board follow its Issue, and returns how many moved.
 * That covers a task that has just got its Issue, and boards from before the two were the same.
 *
 * It waits while a worker runs, because the worker's processes hold the ID of its task.
 */
export function adoptIssueIds(store: WorkstreamStore): number {
  const plan = () => {
    const project = store.getState().githubProject;
    const { tasks, unreadable } = store.listAllTasks();
    // A record that cannot be read may name any task.
    if (!project.enabled || unreadable.length > 0) return new Map<string, string>();
    const board = tasks.filter((task) => task.taskSource === 'github_project');
    const taken = new Set(tasks.filter((task) => task.taskSource !== 'github_project').map((task) => task.id));
    const ids = new Map<string, string>();
    const assign = (task: TaskRecord, wanted: string) => {
      taken.add(wanted);
      if (task.id !== wanted) ids.set(task.id, wanted);
    };
    for (const task of board.filter((t) => t.githubIssue)) {
      const wanted = issueTaskId(task.githubIssue!, project);
      // A native task of the same number keeps it. The label of this one is the same either way.
      const free = [wanted, `GH-${task.githubIssue!.number}`].find((id) => !taken.has(id));
      if (free) assign(task, free);
      else taken.add(task.id);
    }
    // A task still without an Issue must not hold the number of one.
    for (const task of board.filter((t) => !t.githubIssue)) {
      assign(task, task.id.startsWith('TASK-') && isLegacyOrDraft(task.id) ? store.nextDraftId(taken) : task.id);
    }
    return ids;
  };
  const isBusy = () => store.listAllWorkers().some((w) => w.status === 'running' || w.status === 'pending');
  if (plan().size === 0 || isBusy()) return 0;
  // The servers of all sessions and hosts work on this folder.
  const lockDir = path.join(store.workstreamDir, 'renumbered');
  fs.mkdirSync(lockDir, { recursive: true });
  const unlock = lockWorktree(lockDir);
  if (!unlock) return 0;
  try {
    const ids = plan();
    if (ids.size === 0 || isBusy()) return 0;
    renumberTasks(store.workstreamDir, ids);
    return ids.size;
  } finally {
    unlock();
  }
}
