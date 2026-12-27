import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import { GitHubProjectSync } from '../server/github/github-sync.js';
import { TaskStatusSchema } from '../server/schemas.js';
import { WorkstreamStore } from '../server/storage.js';
import { projectStatus, statusColumns, statusIndex, STANDARD_STATUSES } from '../server/task-status.js';

it('indexes canonical, ambiguous, numeric and legacy options without guessing from names', () => {
  const names = ['QA', '10', '2', 'QA', 'constructor', '__proto__', 'Almost Done', 'Done', 'done',
    'in REVIEW ', 'Cancelled', 'Canceled', ' todo', 'TODO', '验收🚀'];
  const project = { projectId: 'P:1', statusFieldId: 'F', statusColumns: names.map((name, i) => ({ name, id: String(i) })) };
  const { byId, byKey, byName } = statusIndex(project);
  assert.deepEqual([...byKey.values()].map(c => c.label), names);
  assert.equal(byName.get('QA'), undefined);
  for (const [i, key] of byId) {
    const canonical = new Map([['7', 'done'], ['9', 'in_review'], ['11', 'canceled']]);
    assert.equal(key, canonical.get(i) ?? 'gh:P%3A1:' + i);
    assert.equal(byKey.get(key)?.optionId, i);
    assert.equal(TaskStatusSchema.parse(key), key);
  }
  const legacy = statusIndex({ projectId: 'P', statusOptions: { Cancelled: 'A', QA: 'B' } });
  assert.equal(legacy.byId.get('A'), 'canceled');
  assert.equal(legacy.byId.get('B'), 'gh:P:B');
  assert.equal(projectStatus('p:', 'a:/'), 'gh:p%3A:a%3A%2F');
  for (const bad of ['gh::', 'gh:a:b:c', 'gh:a:%', 'gh:P:%51', 'QA', '__proto__']) {
    assert.equal(TaskStatusSchema.safeParse(bad).success, false);
  }
  assert.deepEqual(statusColumns(null, []).map(c => c.key), STANDARD_STATUSES);
  assert.equal(statusColumns({ ...project, statusColumns: [] }, [{ status: 'done' }])[0].writable, false);
});

function item(id: string, optionId: string | null, repo = 'org/r', number = 1) {
  return {
    id, statusValue: optionId === null ? null : { optionId, name: 'Todo' }, // Intentionally misleading.
    content: { __typename: 'Issue', number, id: 'I' + id, title: 'Title', url: `https://github.com/${repo}/issues/${number}`,
      repository: { nameWithOwner: repo } },
  };
}

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'ws-board-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: join(root, 'data') });
  const sync = new GitHubProjectSync(store);
  const board = {
    id: 'P',
    options: ['Todo', 'Staging', 'QA', 'Blocked', 'Backlog', 'Done', 'Ready for Release'].map(name => ({ name, id: name[0] === 'B' ? name : name[0] })),
    nodes: [item('A', 'T')],
    incomplete: false,
    failView: false,
    onEdit: () => {},
  };
  const calls: string[][] = [];
  sync.detectRepo = async () => ({ owner: 'org', repo: 'r' });
  (sync as unknown as { runGh(args: string[]): Promise<string> }).runGh = async args => {
    calls.push(args);
    const command = args.slice(0, 2).join(' ');
    if (command === 'api graphql') {
      const query = args[3];
      assert.match(query, /statusField: field/);
      const pull = query.includes('items(first:');
      if (pull) assert.match(query, /statusValue:[\s\S]+optionId name/);
      return JSON.stringify({ data: { user: { projectV2: {
        id: board.id, statusField: { id: 'F', options: board.options },
        items: pull ? { nodes: board.nodes, pageInfo: { hasNextPage: board.incomplete } } : undefined,
      } } } });
    }
    if (command === 'issue create') return 'https://github.com/org/r/issues/8';
    if (command === 'issue view') {
      if (board.failView) throw new Error('network');
      return 'I8';
    }
    if (command === 'project item-add') return '{"id":"added"}';
    if (command === 'project item-edit') {
      board.onEdit();
      return '';
    }
    throw new Error(command);
  };
  await sync.bindProject({ projectNumber: 1 });
  const edits = () => calls.filter(c => c[1] === 'item-edit');
  const task = () => store.requireActiveTask('TASK-1');
  return { store, sync, board, calls, edits, task };
}

it('preserves option IDs on first pull, repeated transitions, metadata repairs and transfers', async t => {
  const { board, sync, store, edits, task } = await fixture(t);
  board.nodes.push(item('B', 'Q', 'org/other'));
  for (const [id, key] of [['T','todo'], ['Q','gh:P:Q'], ['Blocked','gh:P:Blocked'], [null,'gh:P:'],
    ['S','staging'], ['Backlog','backlog'], ['R','gh:P:R']] as const) {
    board.nodes[0] = item('A', id);
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().status, key);
    assert.equal(task().githubStatusPending, false);
    assert.equal(store.requireActiveTask('TASK-2').status, 'gh:P:Q');
    if (key !== 'todo') store.requestTaskReview(task().id);
    await sync.syncTask(store.updateTask(task().id, { notes: 'note' }));
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().status, key);
  }
  board.nodes[0] = item('A', 'Q', 'org/new', 3);
  await sync.syncAllTasks();
  assert.equal(task().githubIssue?.repo, 'new');
  assert.equal(task().githubIssue?.number, 3);
  const before = task().updatedAt;
  board.options.find(o => o.id === 'Q')!.name = 'Quality';
  board.options.reverse();
  await sync.syncAllTasks();
  assert.equal(store.listTasks().tasks.length, 2);
  assert.equal(task().updatedAt, before);
  assert.deepEqual(store.getState().githubProject.statusColumns, board.options);
  assert.deepEqual(edits(), []);
});

it('writes exactly the chosen IDs, serializes rapid moves, and preserves pending targets on deletion', async t => {
  const { sync, store, board, edits, task } = await fixture(t);
  await sync.syncAllTasks();
  store.updateTask(task().id, { status: 'gh:P:Q' });
  await sync.syncAllTasks();
  assert.deepEqual(edits(), [['project', 'item-edit', '--project-id', 'P', '--id', 'A', '--field-id', 'F', '--single-select-option-id', 'Q']]);
  assert.equal(task().githubStatusPending, false);
  let later: Promise<unknown> | undefined;
  board.onEdit = () => {
    board.onEdit = () => {};
    later = sync.syncTask(store.updateTask(task().id, { status: 'done' }));
  };
  await sync.syncTask(store.updateTask(task().id, { status: 'gh:P:Blocked' }));
  await later;
  assert.deepEqual(edits().map(c => c.at(-1)), ['Q', 'Blocked', 'D']);
  assert.equal(task().githubStatusPending, false);
  store.updateTask(task().id, { status: 'staging' });
  board.options.find(o => o.id === 'S')!.id = 'replacement';
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.equal(task().githubStatusPending, true);
  assert.equal(edits().length, 3);
  board.nodes[0] = item('A', 'replacement');
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.equal(task().githubStatusOptionId, 'S');
  store.updateTask(task().id, { status: 'staging' }); // Explicitly accept the new option.
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().githubStatusPending, false);
  assert.equal(edits().length, 3);
});

it('keeps cached columns and pauses writes on partial pages, unreadable items or unresolved IDs', async t => {
  const { store, sync, board, edits } = await fixture(t);
  store.createTask({ title: 'Title', status: 'staging' });
  const cached = store.getState().githubProject.statusColumns;
  board.options.reverse();
  board.incomplete = true;
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  board.incomplete = false;
  board.nodes = [item('A', 'invalid')];
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  Object.assign(board.nodes[0], { statusValue: null, content: null });
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.deepEqual(store.getState().githubProject.statusColumns, cached);
  assert.deepEqual(edits(), []);
});

it('does not recreate an Issue on retry or add a foreign custom column to a new board', async t => {
  const { store, sync, board, calls, task } = await fixture(t);
  board.failView = true;
  await assert.rejects(sync.syncTask(store.createTask({ title: 'Title', status: 'gh:P:Q' })), /network/);
  board.failView = false;
  await sync.syncTask(task());
  assert.equal(calls.filter(c => c[1] === 'create').length, 1);
  board.id = 'P2';
  board.nodes = [];
  await sync.bindProject({ projectNumber: 2 });
  calls.length = 0;
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.equal(task().status, 'gh:P:Q');
  assert.equal(store.getStatusColumns().at(-1)?.writable, false);
  assert.equal(calls.some(c => c[0] === 'project'), false);
  board.nodes.push(item('B', 'S', 'org/r', 8));
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().status, 'staging');
});
