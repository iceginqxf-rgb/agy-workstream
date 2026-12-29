import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { drawBroken, drawLauncher, drawSidebar } from '../claude-code/sidebar/draw';
import type { Host, ToolResult } from '../claude-code/sidebar/host';
import type { Elements } from '../claude-code/sidebar/kit';
import { Sidebar } from '../claude-code/sidebar/sidebar';
import { SUPPORTED_LOCALES } from '../ui/i18n/translate';
import type { PendingQuestionSet, TaskRecord, WorkerRunMeta, WorkstreamSnapshot } from '../ui/types';
import { createFallbackSnapshot } from '../ui/utils/fallback-snapshot';

const repoRoot = path.resolve(import.meta.dirname, '..');
const ROOT = '/work/app';
const AT = '2026-01-02T03:04:05.000Z';

// ---------------------------------------------------------------- What Claude Code accepts

const BOX = `key hover flexDirection flexGrow flexShrink flexWrap alignItems alignSelf justifyContent gap columnGap rowGap
  width minWidth padding paddingX paddingY paddingTop paddingBottom paddingLeft paddingRight borderStyle borderColor
  backgroundColor overflow overflowX overflowY`;
const PROPS: Record<keyof Elements, string[]> = {
  Box: BOX.split(/\s+/),
  Text: 'color backgroundColor dimColor size weight mono tabular italic underline wrap maxLines'.split(' '),
  Button: 'key label hotkey plain dimColor variant onPress'.split(' '),
  Input: 'key label placeholder value submitLabel rows onInput onSubmit'.split(' '),
  Select: 'key label options value onSelect'.split(' '),
  Markdown: ['key', 'text'],
  Code: ['source', 'language', 'path'],
  Link: ['href', 'label'],
  Svg: ['source', 'alt', 'width', 'height'],
};
// Tab and newline are the only control characters a tree may hold.
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/;
const LEAVES = new Set(['Input', 'Select', 'Markdown', 'Code', 'Link', 'Svg']);
const COLORS = new Set(['success', 'error', 'warning', 'suggestion', 'inactive', 'merged', 'subtle']);

// Fills are see-through hex colors, which only the desktop app blends.
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/;
let surface = 'desktop';

const checkColor = (value: string) =>
  assert.ok(COLORS.has(value) || (surface === 'desktop' && HEX.test(value)), `Unknown color ${value} on ${surface}`);

interface Drawn {
  type: keyof Elements;
  props: Record<string, any>;
  children: Array<Drawn | string>;
}

function element(type: keyof Elements) {
  return ({ children = [], ...props }: Record<string, any>): Drawn => {
    for (const [name, value] of Object.entries(props)) {
      assert.ok(PROPS[type].includes(name), `${type} takes no "${name}"`);
      assert.notEqual(value, undefined, `${type} "${name}" is undefined`);
      if (typeof value === 'string') assert.doesNotMatch(value, CONTROL, `${type} "${name}"`);
      if (/color$/i.test(name) && name !== 'dimColor') checkColor(value);
    }
    if (LEAVES.has(type)) assert.equal(children.length, 0, `${type} takes no children`);
    if (type === 'Box' || type === 'Text' || type === 'Button') {
      for (const child of children) assert.ok(child && (typeof child === 'object' || typeof child === 'string'));
    }
    if (props.hover) {
      assert.ok(props.key, 'A hover needs a key to scope it');
      assert.deepEqual(Object.keys(props.hover), ['backgroundColor']);
      checkColor(props.hover.backgroundColor);
    }
    if (type === 'Svg') {
      assert.equal(surface, 'desktop', 'Only the desktop app draws an Svg');
      assert.match(props.source, /^<svg [^]*<\/svg>$/);
      assert.equal(typeof props.alt, 'string');
    }
    if (type === 'Text') assert.ok(children.every((c: unknown) => typeof c === 'string' && !CONTROL.test(c)));
    if (type === 'Box') assert.ok(children.every((c: unknown) => typeof c === 'object'));
    if (type === 'Button') {
      assert.equal(typeof props.onPress, 'function');
      assert.ok(typeof props.label === 'string' && props.label.trim(), 'A Button needs a name');
      if (props.hotkey !== undefined) assert.match(props.hotkey, /^[\x21-\x40\x5b-\x7e]$/);
      const inside = (node: Drawn | string): void => {
        if (typeof node === 'string') return;
        assert.ok(['Box', 'Text', 'Svg'].includes(node.type), `A Button cannot hold a ${node.type}`);
        node.children.forEach(inside);
      };
      children.forEach(inside);
    }
    if (type === 'Select') {
      const values = props.options.map((o: { value: string }) => o.value);
      assert.ok(values.length <= 64, `Select ${props.key} has ${values.length} options, and Claude Code takes 64`);
      assert.ok(values.length > 0 && new Set(values).size === values.length, `Select ${props.key} options`);
      assert.ok(values.includes(props.value), `Select ${props.key} has no option "${props.value}"`);
    }
    if (type === 'Input' || type === 'Select') assert.equal(typeof props.key, 'string');
    if (type === 'Link') assert.match(props.href, /^https:/);
    return { type, props, children };
  };
}

const el = Object.fromEntries(
  (Object.keys(PROPS) as Array<keyof Elements>).map((type) => [type, element(type)])
) as unknown as Elements;

const walk = (node: Drawn | string): Drawn[] =>
  typeof node === 'string' ? [] : [node, ...node.children.flatMap(walk)];

class Screen {
  readonly nodes: Drawn[];
  readonly tree: Drawn;
  constructor(sb: Sidebar, on = 'desktop') {
    surface = on;
    this.tree = drawSidebar({ sb, el, surface }) as unknown as Drawn;
    this.nodes = walk(this.tree);
    const keys = this.nodes.filter((n) => n.type !== 'Box').flatMap((n) => (n.props.key === undefined ? [] : [n.props.key]));
    assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], 'Keys must be unique');
    assert.ok(this.nodes.length < 20_000);
    const depth = (n: Drawn | string): number => (typeof n === 'string' ? 0 : 1 + Math.max(0, ...n.children.map(depth)));
    assert.ok(depth(this.tree) <= 32);
    const scrollers = this.nodes.filter((n) => n.props.overflowY === 'scroll');
    assert.equal(scrollers.length, 1);
  }
  get text(): string {
    return this.nodes.flatMap((n) => [
      ...n.children.filter((c): c is string => typeof c === 'string'),
      ...(n.children.length === 0 ? [n.props.label ?? n.props.text ?? n.props.source ?? ''] : []),
    ]).join('\n');
  }
  find(key: string | RegExp): Drawn | undefined {
    return this.nodes.find((n) => n.type !== 'Box' && (typeof key === 'string' ? n.props.key === key : key.test(n.props.key ?? '')));
  }
  get(key: string | RegExp): Drawn {
    const node = this.find(key);
    assert.ok(node, `Nothing drawn with key ${key}`);
    return node;
  }
  press(key: string | RegExp) {
    this.get(key).props.onPress({ surface: 'desktop' });
  }
}

// ---------------------------------------------------------------- A project

const task = (id: string, more: Partial<TaskRecord> = {}): TaskRecord =>
  ({ id, title: `Title of ${id}`, notes: '', status: 'todo', stage: null, links: [], createdAt: AT, updatedAt: AT, ...more });

const worker = (workerId: string, taskId: string, more: Partial<WorkerRunMeta> = {}): WorkerRunMeta => ({
  workerId, taskId, title: `Run ${workerId}`, role: 'implementation', provider: 'codex', model: 'm1', reasoningEffort: 'high',
  status: 'running', orchestratorNotified: false, createdAt: AT, ...more,
});

const question = (id: string, more: Partial<PendingQuestionSet> = {}): PendingQuestionSet => ({
  id, owner: 'orchestrator', taskId: 'TASK-1', status: 'pending', createdAt: AT,
  questions: [{ header: 'Scope', question: `Question ${id}?`, context: 'Because', options: ['Small (Recommended)', 'Large'] }],
  ...more,
});

function project(more: Partial<WorkstreamSnapshot> = {}): WorkstreamSnapshot {
  const empty = createFallbackSnapshot();
  return {
    ...empty,
    state: { ...empty.state, active: true, initialized: true, title: 'App', workspaceRoot: ROOT, workstreamDir: `${ROOT}/.workstream` },
    detectedClis: [
      {
        provider: 'codex', label: 'Codex', binary: 'codex', available: true, path: '/bin/codex', version: '1.0',
        suggestedModels: ['m1', 'm2', 'm1'], supportsResume: true, supportsOutputSchema: true,
      },
      {
        provider: 'droid', label: 'Droid', binary: null, available: false, path: null, installCommand: 'install droid',
        installState: 'error', installMessage: 'No network', suggestedModels: [], supportsResume: true, supportsOutputSchema: false,
      },
      {
        provider: 'claude', label: 'Claude Code', binary: 'claude', available: true, path: '/bin/claude', suggestedModels: ['c1'],
        supportsResume: true, supportsOutputSchema: false, authStatus: 'unauthenticated', loginCommand: 'claude /login',
      },
    ],
    ...more,
  };
}

const full = () => project({
  tasks: [
    task('TASK-1', {
      status: 'in_review', priority: 'Urgent',
      links: [
        { pr_url: 'https://github.com/o/r/pull/7' }, { document: { path: 'tasks/TASK-1/plan.md', label: 'Plan' } },
        { document: { path: 'tasks/TASK-1/plan.md' } },
        { session_id: 'none' },
      ],
      githubIssue: { owner: 'o', repo: 'r', number: 3, url: 'https://github.com/o/r/issues/3' },
    }),
    task('TASK-2', { status: 'in_progress', parentTaskId: 'TASK-1' }),
    task('TASK-3', { status: 'done' }),
  ],
  waitingTaskIds: ['TASK-1'],
  workers: [
    worker('w1', 'TASK-2', { latestActivity: 'Reading' }),
    worker('w2', 'TASK-1', { status: 'completed', finishedAt: AT }),
    worker('w3', 'TASK-3', { status: 'failed', failureReason: 'cli_not_found', orchestratorNotified: true, archived: true }),
  ],
  pendingQuestions: [question('q1'), question('q2')],
  attentionItems: [{ id: 'a1', note: 'Read this', target: 'x.md', resolvedPath: `${ROOT}/x.md`, dismissed: false, createdAt: AT }],
  sharedFiles: [{ relativePath: 'notes.md', absolutePath: `${ROOT}/.workstream/shared/notes.md`, sizeBytes: 1, updatedAt: AT }],
});

const PRS = {
  repo: 'o/r',
  prs: [
    { number: 7, title: 'Seven', state: 'OPEN', isDraft: false, url: 'https://github.com/o/r/pull/7', headRefName: 'ws/a', repo: 'o/r', additions: 3, deletions: 1, updatedAt: AT, ciStatus: 'pass' },
    { number: 6, title: 'Six', state: 'MERGED', isDraft: false, url: 'https://github.com/o/r/pull/6', headRefName: 'ws/b', repo: 'o/r', additions: 0, deletions: 0, updatedAt: AT, ciStatus: 'none' },
  ],
};

const HANDOFF = {
  workerId: 'w2', taskId: 'TASK-1', timestamp: '2026-01-02T04:00:00.000Z', successState: 'partial', returnToOrchestrator: true,
  handoff: {
    whatWasImplemented: 'All', whatWasLeftUndone: 'Docs', salientSummary: 'Did it',
    verification: { commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'ok' }] },
    discoveredIssues: [{ severity: 'blocking', description: 'Leak', suggestedFix: 'Close it' }],
  },
};

function transcript(workerId: string, meta: WorkerRunMeta) {
  const action = { id: '1', kind: 'command', toolName: 'sh', label: 'sh', detail: '\x1b[31mls\x1b[0m\r', isError: true };
  return {
    worker: meta,
    handoff: workerId === 'w2' ? HANDOFF : null,
    transcript: {
      workerId, entries: [], producedFiles: [], eventCount: 1, metrics: { durationMs: 61_000, numTurns: 2 },
      rounds: [
        {
          index: 1, prompt: { kind: 'orchestrator', text: 'Line\n'.repeat(9), ts: AT }, status: 'completed', endedAt: AT, durationMs: 5_000,
          segments: [
            { kind: 'activity', steps: [{ kind: 'thinking', text: 'Hm' }, { kind: 'action', action }] },
            { kind: 'error', text: '\x1b[1mBad\x1b[0m\nworse' },
            { kind: 'conclusion', text: 'Finished **it**' },
          ],
          producedFiles: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name: `${name}.ts`, relativePath: `src/${name}.ts`, absPath: `${ROOT}/src/${name}.ts`, kind: 'created', ext: 'ts' })),
        },
        { index: 2, prompt: { kind: 'user', text: 'More', ts: AT }, segments: [], producedFiles: [] },
      ],
    },
  };
}

interface Call { tool: string; args: Record<string, any> }

/** Claude Code as the sidebar sees it, answering from one snapshot that a test may change. */
class Fake implements Host {
  calls: Call[] = [];
  said: Array<{ text: string; from: string }> = [];
  toasts: string[] = [];
  redraws = 0;
  refuse: string | null = null;
  answers: Record<string, (args: Record<string, any>) => ToolResult | Promise<ToolResult>> = {};
  constructor(public snapshot: WorkstreamSnapshot) {}

  async call(tool: string, args: Record<string, unknown>): Promise<ToolResult> {
    this.calls.push({ tool, args });
    if (this.answers[tool]) return this.answers[tool](args);
    if (tool === 'app_get_snapshot' || tool === 'app_init_workstream') return { structuredContent: structuredClone(this.snapshot) };
    if (tool === 'app_list_prs') return { structuredContent: PRS };
    if (tool === 'app_get_worker_transcript') {
      const id = String(args.workerId);
      return { structuredContent: transcript(id, this.snapshot.workers.find((w) => w.workerId === id)!) };
    }
    if (tool === 'app_list_github_projects') {
      return { structuredContent: { projects: [{ number: 11, title: 'Board', url: 'https://github.com/x', closed: false }] } };
    }
    return { structuredContent: {} };
  }
  async say(text: string, from: string) {
    if (this.refuse) return this.refuse;
    this.said.push({ text, from });
    return null;
  }
  toast(text: string) { this.toasts.push(text); }
  redraw() { this.redraws += 1; }
  scrollToEnd() {}
  async readFile(file: string) {
    if (file.endsWith('plan.md')) return '# Plan';
    throw new Error(`No such file: ${file}`);
  }
  async copy() { return true; }
  of(tool: string) { return this.calls.filter((c) => c.tool === tool).map((c) => c.args); }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function start(snapshot = full()) {
  const host = new Fake(snapshot);
  const sb = new Sidebar();
  sb.host = host;
  await sb.refresh();
  const show = (surface?: string) => new Screen(sb, surface);
  const press = async (key: string | RegExp) => {
    show().press(key);
    await settle();
  };
  return { host, sb, show, press };
}

// ---------------------------------------------------------------- Tests

describe('Claude Code sidebar: drawing', () => {
  it('draws every view as a tree that Claude Code accepts', async () => {
    const { sb, show, host } = await start();
    sb.tasks.filterOpen = true;
    for (const t of host.snapshot.tasks) sb.tasks.expanded.add(t.id);
    sb.agents.collapsed.clear();
    sb.settings.rolesOpen = true;
    sb.settings.modeHelp = 'balanced';
    sb.settings.requestedMode = 'extreme';
    const [w1, w2] = host.snapshot.workers;
    const views = [
      () => sb.select('tasks'),
      () => { sb.tasks.view = 'board'; },
      () => sb.select('agents'),
      () => { sb.agents.menu = 'w2'; },
      () => sb.select('inbox'),
      () => { sb.inbox.activeId = 'a1'; },
      () => sb.open('prs'),
      () => sb.open('files'),
      () => sb.open('settings'),
      () => { sb.settings.confirming = 'bind'; },
      () => sb.openSession(w1!),
      () => sb.openSession(w2!),
      () => { for (const id of ['prompt:1', 'reply:1', 'reply:1:0', 'reply:1:1', 'reply:1:files', 'reply:2:receipt']) sb.sessions.get('w2')!.open.add(id); },
      () => sb.openFile(`${ROOT}/plan.md`),
      () => sb.openFile(`file://${ROOT}/gone.ts`),
    ];
    for (const go of views) {
      go();
      await settle();
      for (const surface of ['desktop', 'terminal', 'vscode']) assert.ok(show(surface).text.length > 0);
    }
    assert.match(show().text, /No such file/);
    for (const locale of SUPPORTED_LOCALES) {
      sb.language = locale;
      sb.select('settings');
      assert.doesNotMatch(show().text, /\{\{|undefined/);
    }
  });

  it('shows the loading state, then the reason the server cannot be read', async () => {
    const sb = new Sidebar();
    const host = new Fake(full());
    sb.host = host;
    assert.match(new Screen(sb).text, /Loading Workstream/);
    host.answers.app_get_snapshot = () => { throw new Error('Server not connected'); };
    await sb.refresh();
    assert.match(new Screen(sb).text, /Server not connected/);
    delete host.answers.app_get_snapshot;
    await sb.refresh();
    assert.match(new Screen(sb).text, /Title of TASK-1/);
    assert.equal(sb.error, null);
  });

  it('reads a structured result that arrives as the last text block', async () => {
    const { sb, host } = await start();
    host.snapshot.state.title = 'Renamed';
    host.answers.app_get_snapshot = () => ({
      content: [{ type: 'text', text: 'Snapshot loaded.' }, { type: 'text', text: JSON.stringify(host.snapshot) }],
    });
    await sb.refresh();
    assert.equal(sb.snapshot.state.title, 'Renamed');
  });
});

describe('Claude Code sidebar: look', () => {
  it('gives the desktop app pictures and fills, and the other apps glyphs', async () => {
    const { show } = await start();
    const kinds = (on: string) => new Set(show(on).nodes.map((n) => n.type));
    assert.ok(kinds('desktop').has('Svg'));
    assert.ok(show('desktop').nodes.some((n) => n.props.backgroundColor));
    for (const on of ['terminal', 'vscode']) {
      assert.ok(!kinds(on).has('Svg'));
      assert.ok(show(on).nodes.every((n) => !n.props.backgroundColor));
    }
  });

  it('stays within the size that Claude Code draws, however long the project ran', async () => {
    const snap = full();
    snap.waitingTaskIds = [];
    snap.tasks = Array.from({ length: 900 }, (_, i) => task(`TASK-${i}`, { status: 'done', priority: 'High' }));
    snap.workers = Array.from({ length: 900 }, (_, i) => worker(`w${i}`, `TASK-${i}`, { status: 'completed' }));
    const { sb, show, press } = await start(snap);
    const size = () => JSON.stringify(show().tree).length;
    const rows = () => show().nodes.filter((n) => /^task:/.test(n.props.key ?? '')).length;
    assert.equal(rows(), 100);
    await press('more:tasks:done');
    assert.equal(rows(), 200);
    assert.ok(size() < 1_000_000);
    sb.tasks.view = 'board';
    assert.ok(size() < 1_000_000);
    sb.select('agents');
    assert.ok(size() < 1_000_000);
    sb.open('files');
    assert.ok(size() < 1_000_000);
    assert.equal(show().nodes.filter((n) => /^file:.*plan\.md$/.test(n.props.key ?? '')).length, 100);
  });
});

describe('Claude Code sidebar: long lists', () => {
  it('narrows a list of models that is longer than Claude Code takes', async () => {
    const snap = full();
    const cli = snap.detectedClis.find((c) => c.provider === 'droid')!;
    cli.available = true;
    cli.modelOptions = Array.from({ length: 114 }, (_, i) => ({ id: `m-${i}`, label: `Model ${i}` }));
    snap.profiles.defaultProfile = { provider: 'droid', model: 'm-100', reasoningEffort: 'high' };
    snap.workers[0] = { ...snap.workers[0]!, provider: 'droid', model: 'm-113' };
    const { sb, host, show, press } = await start(snap);
    sb.open('settings');
    const picker = () => show().get('default-model').props;
    assert.equal(picker().options.length, 64);
    assert.equal(picker().options[0].value, 'm-100');
    show().get(/^find:default-model/).props.onInput('model 113');
    assert.deepEqual(picker().options.map((o: { value: string }) => o.value), ['m-100', 'm-113']);
    picker().onSelect('m-113');
    assert.equal(picker().value, 'm-113');
    await press('roles');
    show().get('role:review').props.onSelect('droid');
    assert.equal(show().get('role-model:review').props.options.length, 64);
    sb.openSession(host.snapshot.workers[0]!);
    await settle();
    assert.equal(show().get('model:w1').props.value, 'm-113');
  });

  it('keeps the tabs in reach when Claude Code refuses a view', async () => {
    const { sb } = await start();
    sb.open('settings');
    surface = 'desktop';
    const nodes = walk(drawBroken({ sb, el, surface }, 'Select options must be 1 to 64 entries') as unknown as Drawn);
    assert.ok(nodes.some((n) => n.children.includes('Select options must be 1 to 64 entries')));
    nodes.find((n) => n.props.key === 'tab:tasks')!.props.onPress();
    assert.equal(sb.activeId, 'tasks');
  });
});

describe('Claude Code sidebar: tab bar', () => {
  it('lists every view behind the plus button and closes the menu on a pick', async () => {
    const { sb, show, press } = await start();
    assert.equal(show().find('open:prs'), undefined);
    await press('tab-menu');
    for (const id of ['tasks', 'agents', 'prs', 'files', 'inbox', 'settings']) assert.ok(show().find(`open:${id}`), id);
    await press('open:files');
    assert.equal(sb.activeId, 'files');
    assert.equal(show().find('open:files'), undefined);
  });

  it('names only the open tab once there are many', async () => {
    const { sb, show } = await start();
    sb.open('files');
    sb.open('settings');
    const words = (key: string) => walk(show().get(key)).flatMap((n) => n.children).filter((c) => typeof c === 'string');
    assert.deepEqual(words('tab:settings'), ['Settings']);
    assert.deepEqual(words('tab:tasks'), []);
    assert.equal(show().get('tab:tasks').props.label, 'Tasks');
  });

  it('never leaves a frame with the padding that Claude Code adds to a border', async () => {
    const { sb, show } = await start();
    for (const tab of ['tasks', 'agents', 'inbox', 'settings'] as const) {
      sb.open(tab);
      for (const { type, props } of show().nodes) {
        if (type !== 'Box' || !props.borderStyle) continue;
        assert.ok(props.padding !== undefined || props.paddingY !== undefined);
      }
    }
  });

  it('speaks the language of the machine, which the mod itself cannot see', async () => {
    const snap = full();
    snap.systemLocale = 'zh-Hans-CN';
    const { sb } = await start(snap);
    assert.equal(sb.t('tab.tasks'), '任务');
  });
});

describe('Claude Code sidebar: launcher', () => {
  it('stands in for the pane only while the project uses Workstream and the pane is not on screen', async () => {
    const { sb } = await start();
    assert.equal(sb.launcherShown, true);
    sb.setPlaced(true);
    assert.equal(sb.launcherShown, false);
    sb.setPlaced(false);
    sb.launcherDismissed = true;
    assert.equal(sb.launcherShown, false);
    const raw = project();
    raw.state.initialized = false;
    assert.equal((await start(raw)).sb.launcherShown, false);
  });

  it('shows what waits, opens on a press and can be put away', async () => {
    const { sb } = await start();
    let opened = 0;
    for (const on of ['desktop', 'terminal', 'vscode']) {
      surface = on;
      const nodes = walk(drawLauncher({ sb, el, surface }, () => { opened += 1; }) as unknown as Drawn);
      assert.ok(nodes.some((n) => n.children.includes('Inbox 3')));
      nodes.find((n) => n.props.key === 'launcher-open')!.props.onPress();
      nodes.find((n) => n.props.key === 'launcher-dismiss')!.props.onPress();
    }
    assert.equal(opened, 3);
    assert.equal(sb.launcherDismissed, true);
  });
});

describe('Claude Code sidebar: project', () => {
  it('redraws only for a poll that brought something new, and names the bound project', async () => {
    const { sb, host } = await start();
    const before = host.redraws;
    await sb.tick(0);
    assert.equal(host.redraws, before);
    host.snapshot.tasks[0]!.title = 'Changed';
    await sb.tick(0);
    assert.equal(host.redraws, before + 1);
    assert.deepEqual(host.of('app_get_snapshot').map((a) => a.workspaceRoot), [undefined, ROOT, ROOT]);
  });

  it('drops a response that a later one has overtaken', async () => {
    const { sb, host } = await start();
    let release = () => {};
    const old = structuredClone(host.snapshot);
    host.answers.app_get_snapshot = () => new Promise((resolve) => { release = () => resolve({ structuredContent: old }); });
    const slow = sb.refresh();
    delete host.answers.app_get_snapshot;
    host.snapshot.state.title = 'Newer';
    await sb.refresh();
    release();
    await slow;
    assert.equal(sb.snapshot.state.title, 'Newer');
  });

  it('offers to initialize, and asks for nothing else first', async () => {
    const raw = project();
    raw.state.initialized = false;
    const { host, show, press, sb } = await start(raw);
    assert.equal(show().find(/^tasks-search/), undefined);
    host.snapshot = project();
    await press('gate-init');
    assert.deepEqual(host.of('app_init_workstream'), [{ workspaceRoot: ROOT }]);
    assert.equal(sb.snapshot.state.initialized, true);
    assert.ok(show().find(/^tasks-search/));
  });

  it('stays disconnected until a project is picked', async () => {
    const snap = full();
    snap.knownProjects = [{ workspaceRoot: ROOT, title: 'App', lastOpenedAt: AT, taskCount: 1, runningWorkerCount: 0 }];
    const { host, press, sb, show } = await start(snap);
    sb.open('settings');
    await press('disconnect');
    await sb.tick(0);
    assert.equal(sb.snapshot.state.workspaceRoot, '');
    assert.ok(show().find('gate-connect'));
    await press(`known:${ROOT}`);
    assert.equal(sb.snapshot.state.workspaceRoot, ROOT);
    assert.deepEqual(host.of('app_get_snapshot').at(-1), { workspaceRoot: ROOT });
  });

  it('drops the tabs of one project when it moves to another', async () => {
    const { host, sb } = await start();
    const at = (workspaceRoot: string) => ({ ...full(), state: { ...full().state, workspaceRoot } });
    host.answers.app_get_snapshot = ({ workspaceRoot }) => ({ structuredContent: at(workspaceRoot ?? ROOT) });
    const session = () => sb.openSession(host.snapshot.workers[0]!);

    session();
    await sb.bind('/work/other');
    assert.equal(sb.snapshot.state.workspaceRoot, '/work/other');
    assert.equal(sb.sessions.size, 0);

    session();
    await sb.connect();
    assert.equal(sb.snapshot.state.workspaceRoot, ROOT);
    assert.equal(sb.sessions.size, 0);
    assert.equal(sb.activeId, 'tasks');

    session();
    await sb.connect();
    assert.equal(sb.sessions.size, 1, 'The same project keeps its tabs');
  });
});

describe('Claude Code sidebar: tasks', () => {
  it('searches, filters and changes a status from the picker', async () => {
    const { sb, host, show, press } = await start();
    show().get(/^tasks-search/).props.onInput('task-3');
    assert.match(show().text, /Title of TASK-3/);
    assert.doesNotMatch(show().text, /Title of TASK-2/);
    show().get(/^tasks-search/).props.onSubmit('');
    await press('filter');
    await press('filter-status:in_progress');
    assert.ok(show().find('task:TASK-2'));
    assert.equal(show().find('task:TASK-3'), undefined);

    await press('task:TASK-2');
    const picker = () => show().get(/^status:TASK-2/);
    assert.equal(picker().props.value, 'in_progress|');
    picker().props.onSelect('in_progress|');
    picker().props.onSelect('done|');
    await settle();
    assert.deepEqual(host.of('app_update_task_status'), [{ taskId: 'TASK-2', status: 'done', workspaceRoot: ROOT }]);

    host.answers.app_update_task_status = () => ({ structuredContent: { syncError: 'offline' } });
    const { key } = picker().props;
    picker().props.onSelect('todo|');
    await settle();
    assert.match(show().text, /Status update failed/);
    assert.notEqual(picker().props.key, key, 'A new key puts the real status back on screen');
    assert.equal(sb.tasks.failed, true);
  });

  it('keeps what the person typed while polls redraw the field', async () => {
    const { sb, show } = await start();
    const field = () => show().get(/^tasks-search/).props;
    const { key, value } = field();
    field().onInput('abc');
    await sb.tick(0);
    assert.deepEqual([field().key, field().value], [key, value]);
    sb.select('agents');
    sb.select('tasks');
    assert.equal(field().value, 'abc');
  });

  it('syncs a bound board at most once a minute, and only on the tasks tab', async () => {
    const snap = full();
    snap.state.taskSource = 'github_project';
    snap.state.githubProject = { ...snap.state.githubProject, enabled: true };
    const { sb, host } = await start(snap);
    await sb.tick(100_000);
    await sb.tick(130_000);
    sb.select('agents');
    await sb.tick(200_000);
    assert.equal(host.of('app_trigger_github_sync').length, 1);
  });
});

describe('Claude Code sidebar: inbox', () => {
  it('buffers answers and sends them as one turn in the words of the user', async () => {
    const { host, press, sb, show } = await start();
    sb.select('inbox');
    assert.equal(show().get('option:q1:0:1').props.hotkey, '2');
    await press('option:q1:0:1');
    host.snapshot.pendingQuestions[0]!.status = 'answered';
    await press('submit:q1');
    assert.deepEqual(host.of('app_answer_question')[0]!.answers, [{ header: 'Scope', question: 'Question q1?', answer: 'Large' }]);
    assert.equal(host.said.length, 0);
    host.snapshot.pendingQuestions[1]!.status = 'answered';
    await press('submit:q2');
    assert.deepEqual(host.said, [
      { from: 'user', text: '[Answered 2 Inbox Decisions]\n1. `TASK-1` · Scope: Large\n2. `TASK-1` · Scope: Small (Recommended)' },
    ]);
  });

  it('keeps refused answers for "Send now" without trying again by itself', async () => {
    const snap = full();
    snap.pendingQuestions = [question('q1')];
    const { host, press, sb, show } = await start(snap);
    sb.select('inbox');
    host.refuse = 'the session was stopped';
    host.snapshot.pendingQuestions[0]!.status = 'answered';
    show().get(/^custom:q1:0/).props.onSubmit('My own words');
    await settle();
    await sb.tick(0);
    assert.equal(host.toasts.filter((t) => t === 'the session was stopped').length, 1);
    assert.equal(sb.buffered.length, 1);
    host.refuse = null;
    await press('inbox-send');
    assert.deepEqual(host.said.map((s) => s.text), ['[Answered AskUser q1 for `TASK-1`]\n- Scope: My own words']);
    assert.equal(sb.buffered.length, 0);
  });

  const mergeCard = question('q1', {
    questions: [{
      header: 'Merge', question: 'Merge PR #7?', context: '', options: ['Merge PR #7 (Recommended)', 'Hold'],
      mergeAction: { optionIndex: 0, repo: 'o/r', prNumbers: [7] },
    }],
  });
  const mergeSnapshot = () => {
    const snap = full();
    snap.pendingQuestions = [structuredClone(mergeCard)];
    snap.capabilities = { hasGitRepo: true, hasGitWorktree: true, defaultBranch: 'main', hasGitHubRemote: true, githubOrigin: 'o/r' };
    return snap;
  };

  it('delivers an approved merge itself, once', async () => {
    const { host, sb, show } = await start(mergeSnapshot());
    sb.select('inbox');
    assert.equal(show().get('submit:q1').props.label, 'Merge & Verify');
    let finish = () => {};
    host.answers.app_merge_and_verify = () => new Promise((resolve) => {
      finish = () => resolve({ structuredContent: { ok: true, mergedPrs: [7], cleanedTaskIds: [], verifyResults: [] } });
    });
    const screen = show();
    screen.press('submit:q1');
    screen.press('submit:q1');
    await settle();
    assert.equal(show().find('submit:q1'), undefined, 'No second press while it merges');
    finish();
    await settle();
    const [call, ...more] = host.of('app_merge_and_verify');
    assert.equal(more.length, 0);
    assert.deepEqual([call!.prNumbers, call!.expectedRepo, call!.method, call!.questionSetId], [[7], 'o/r', 'squash', 'q1']);
    assert.equal(host.said.length, 0);
    assert.ok(host.toasts.includes('Merged & verified #7'));
  });

  it('hands a failed merge to the Orchestrator and closes the card', async () => {
    const { host, sb, press } = await start(mergeSnapshot());
    sb.select('inbox');
    host.answers.app_merge_and_verify = () => ({
      structuredContent: { ok: false, mergedPrs: [], cleanedTaskIds: [], verifyResults: [{ command: 'pnpm test', exitCode: 1, summary: '' }] },
    });
    await press('submit:q1');
    assert.equal(host.of('app_answer_question').length, 1);
    assert.deepEqual(host.said, [
      { from: 'sidebar', text: '[Workstream] Auto-merge failed for #7: pnpm test exited 1. Please inspect and resolve.' },
    ]);
    assert.equal(sb.mergingSetId, null);
  });
});

describe('Claude Code sidebar: workers', () => {
  it('marks a worker reported only once the turn has started', async () => {
    const { host, sb, press } = await start();
    sb.select('agents');
    await press('agent-menu:w2');
    host.refuse = 'the session was stopped';
    await press('agent-report:w2');
    assert.equal(host.of('app_ack_worker_event').length, 0);
    host.refuse = null;
    await press('agent-report:w2');
    assert.match(host.said[0]!.text, /^\[Workstream Worker completed\] `TASK-1` — w2 /);
    assert.deepEqual(host.of('app_ack_worker_event'), [{ workerId: 'w2', finishedAt: AT, workspaceRoot: ROOT }]);
  });

  it('follows a running worker and leaves a finished one alone', async () => {
    const { host, sb } = await start();
    const loads = () => host.of('app_get_worker_transcript').length;
    for (const [i, expected] of [[0, 1], [1, 0]] as const) {
      sb.openSession(host.snapshot.workers[i]!);
      await settle();
      const before = { loads: loads(), redraws: host.redraws };
      await sb.tick(0);
      assert.deepEqual({ loads: loads() - before.loads, redraws: host.redraws - before.redraws }, { loads: expected, redraws: expected });
    }
  });

  it('messages a worker, and puts the draft back when that fails', async () => {
    const { host, sb, show } = await start();
    sb.openSession(host.snapshot.workers[0]!);
    await settle();
    const draft = () => show().get(/^draft:w1/).props;
    draft().onInput('Use tabs');
    assert.equal(show().find('session-stop'), undefined);
    host.answers.app_send_worker_message = () => ({ isError: true, content: [{ type: 'text', text: 'Writing workers run one at a time' }] });
    draft().onSubmit('Use tabs');
    await settle();
    assert.equal(draft().value, 'Use tabs');
    assert.match(show().text, /Another worker is writing/);
    delete host.answers.app_send_worker_message;
    show().press('session-send');
    await settle();
    assert.deepEqual(host.of('app_send_worker_message').at(-1), {
      workerId: 'w1', message: 'Use tabs', model: 'm1', reasoningEffort: 'high', workspaceRoot: ROOT,
    });
    assert.equal(draft().value, '');
    show().press('close:agent:w1');
    assert.equal(sb.activeId, 'inbox');
    assert.equal(sb.sessions.size, 0);
  });
});

describe('Claude Code sidebar: PRs and settings', () => {
  it('merges only what the server confirms', async () => {
    const { host, sb, show, press } = await start();
    sb.open('prs');
    await settle();
    assert.equal(show().find('merge:6'), undefined);
    show().get('method:7').props.onSelect('rebase');
    await press('merge:7');
    assert.match(show().text, /Merge not confirmed/);
    assert.deepEqual(host.of('app_merge_pr'), [
      { prNumber: 7, method: 'rebase', deleteBranch: true, expectedRepo: 'o/r', workspaceRoot: ROOT },
    ]);
  });

  it('confirms before it switches the mode or the task source', async () => {
    const { host, sb, show, press } = await start(project());
    sb.open('settings');
    await settle();
    await press('mode:extreme');
    assert.equal(host.of('app_update_worker_profile').length, 0);
    await press('mode-confirm');
    assert.deepEqual(host.of('app_update_worker_profile'), [{ delegationMode: 'extreme', workspaceRoot: ROOT }]);
    await press('bind');
    assert.equal(host.of('app_bind_github_project').length, 0);
    host.snapshot.workers = [worker('w9', 'TASK-1')];
    await sb.refresh();
    assert.equal(show().find('source-confirm'), undefined, 'A running worker locks the source');
    host.snapshot.workers = [];
    await sb.refresh();
    await press('source-confirm');
    assert.deepEqual(host.of('app_bind_github_project'), [{ projectNumber: 11, workspaceRoot: ROOT }]);
  });

  it('keeps unsaved worker choices through polls and saves them together', async () => {
    const { host, sb, show, press } = await start(project());
    sb.open('settings');
    await settle();
    show().get('default-cli').props.onSelect('codex');
    show().get('default-model').props.onSelect('m2');
    await press('roles');
    show().get('role:review').props.onSelect('claude');
    await sb.tick(0);
    assert.equal(show().get('default-model').props.value, 'm2');
    await press('save');
    const [patch] = host.of('app_update_worker_profile');
    assert.deepEqual(patch!.defaultProfile, { provider: 'codex', model: 'm2', reasoningEffort: 'high' });
    assert.deepEqual(patch!.roleOverrides, {
      research: null, implementation: null, verification: null,
      review: { provider: 'claude', model: 'c1', reasoningEffort: 'high' },
    });
  });
});

describe('Claude Code sidebar: module', () => {
  const entry = path.join(repoRoot, 'claude-code/sidebar/register.ts');

  it('imports only files of its own, as Claude Code requires', () => {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(source, /\bimport\s*\(|\brequire\s*\(|\bset(Timeout|Interval)\b|\bprocess\.(env|cwd|platform)\b/, file);
      for (const [, typeOnly, specifier] of source.matchAll(/^(?:import|export)\s+(type\s)?[^;]*?from\s+'([^']+)'/gm)) {
        if (typeOnly) continue;
        assert.match(specifier!, /^\.\.?\//, `${file} imports ${specifier}`);
        const base = path.resolve(path.dirname(file), specifier!).replace(/\.js$/, '');
        const found = [`${base}.ts`, `${base}.tsx`].find((f) => fs.existsSync(f));
        assert.ok(found, `${file}: ${specifier}`);
        assert.doesNotMatch(found, /\.tsx$/, `${file} pulls in a React component`);
        visit(found);
      }
    };
    visit(entry);
    assert.ok(seen.size > 15);
  });

  it('is wired to the pane, the command, the poll and the server of this plugin', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude-plugin/plugin.json'), 'utf8'));
    const { modules } = JSON.parse(fs.readFileSync(path.join(repoRoot, manifest.hooks), 'utf8'));
    assert.deepEqual(modules.map((m: string) => path.resolve(repoRoot, 'claude-code', m)), [entry]);
    const [server] = Object.keys(manifest.mcpServers);

    const { register } = await import('../claude-code/sidebar/register');
    const hooks: Record<string, { match: any; run: (...args: any[]) => any }> = {};
    register((event: string, match: any, run?: any) => {
      const name = event === 'ui.render' ? `${event} ${match.component}`
        : event === 'tool.call' && !match.tool.endsWith('__open_workstream') ? `${event} ${match.tool}` : event;
      hooks[name] = { match: run ? match : null, run: run ?? match };
      return { catch: (recover: (...args: any[]) => any) => { hooks[`${name} catch`] = { match: null, run: recover }; } };
    });

    const log: any[][] = [];
    const last = (kind: string) => log.filter((entry) => entry[0] === kind).at(-1)!;
    let beat = () => {};
    const later: Array<[number, () => void]> = [];
    const open = new Set<string>();
    let surfaces = ['terminal'];
    const PAGE = 'http://127.0.0.1:4000/#token';
    const tabs: Array<{ tabId: string; origin: string }> = [];
    const said: Array<{ id: string; text: string; from: string }> = [];
    let browserOff = false;
    let idle: Promise<void> | undefined;
    let submitted = (input: any): any => ({ text: input.text });
    let navOk = true;
    let paneShows = true;
    let answer: () => any = () => ({ isPlaced: true });
    const env: Record<string, string> = { WORKSTREAM_WORKER_ID: 'w1' };
    const $ = {
      env: { get: async (name: string) => env[name] },
      command: { register: async (spec: any) => log.push(['command', spec.name]) },
      clock: { every: (ms: number, fn: () => void) => { beat = fn; log.push(['every', ms]); }, after: (ms: number, fn: () => void) => { later.push([ms, fn]); }, now: async () => 1 },
      mcp: { call: async (...args: any[]) => {
        log.push(['call', ...args]);
        const [server, tool] = args;
        if (server === 'Claude Browser') {
          if (browserOff) throw new Error('No such server');
          // As the desktop app 20.3155.2 words them.
          const text = tool === 'tabs_context'
            ? `${JSON.stringify({ browserOpen: true, tabs }, null, 2)}\nThe Browser pane is currently hidden.`
            : `${JSON.stringify({ tabId: 'seed', navOk }, null, 2)}\nBrowser pane opened.`;
          return { content: [{ type: 'text', text }] };
        }
        if (server === 'ccd_view') return { content: [{ type: 'text', text: 'No page' }], isError: !paneShows };
        if (tool === 'app_open_page') return { content: [], structuredContent: { url: PAGE } };
        if (tool === 'app_take_page_messages') return { content: [], structuredContent: { messages: said.splice(0) } };
        return { content: [], structuredContent: full() };
      } },
      session: { surfaces: async () => surfaces },
      prompt: { submit: async (input: any) => { log.push(['submit', input]); await idle; return submitted(input); } },
      fs: { read: async () => '' },
      ui: {
        open: async ({ id, focus }: any) => {
          log.push(['open', id, focus]);
          const result = answer();
          open.add(id);
          return result;
        },
        panes: async () => [...open].map((id) => ({ id, isPlaced: answer().isPlaced })),
        invalidate: () => {}, log: () => {}, toast: (text: string) => log.push(['toast', text]), scroll: async () => ({}), copy: async () => ({ isCopied: true }),
        resolve: () => el,
      },
    };
    const begin = () => hooks['session.start']!.run($, {}, async () => ({ cwd: ROOT }));
    assert.deepEqual(await begin(), { cwd: ROOT });
    assert.deepEqual(log, [], 'A worker gets no sidebar');
    delete env.WORKSTREAM_WORKER_ID;
    await begin();
    beat();
    await settle();
    for (let i = 0; i < 4; i += 1) { beat(); await settle(); }
    assert.deepEqual(log.slice(0, 2), [['command', 'workstream-sidebar'], ['every', 3000]]);
    assert.equal(log.length, 3, 'A closed pane is read once in five beats, for the launcher');
    assert.equal(last('call')[2], 'app_get_snapshot');
    log.length = 2;

    assert.deepEqual(hooks['command.run']!.match, { command: 'workstream-sidebar' });
    assert.deepEqual(await hooks['command.run']!.run($, { args: 'browser' }), {});
    assert.deepEqual(log.slice(2), [
      ['open', 'workstream', true],
      ['call', `plugin:${manifest.name}:${server}`, 'app_get_snapshot', { workspaceRoot: ROOT }, { asApp: true }],
    ]);
    beat();
    await settle();
    assert.equal(log.length, 5);
    assert.equal(last('call')[2], 'app_get_snapshot');

    const other = { requestId: 'someone-else' };
    assert.equal(await hooks['ui.render Pane']!.run($, other, async (e: unknown) => e), other);
    const tree = await hooks['ui.render Pane']!.run($, { requestId: 'workstream', surface: 'desktop' }, assert.fail);
    assert.ok(walk(tree).some((n) => n.props.key === 'task:TASK-1'));

    const refused = Object.assign(async () => null, { error: { kind: 'throw', message: 'a tree Pane refuses' }, called: false });
    const broken = await hooks['ui.render Pane catch']!.run($, { requestId: 'workstream', surface: 'desktop' }, refused);
    assert.ok(walk(broken).some((n) => n.children.includes('a tree Pane refuses')));

    const { match, run } = hooks['tool.call']!;
    assert.equal(match.tool, `mcp__plugin_${manifest.name}_${server}__open_workstream`);
    const result = { result: 'ready' };
    assert.equal(await run($, {}, async () => result), result);
    assert.deepEqual(last('open'), ['open', 'workstream', undefined]);
    assert.deepEqual(last('call')[3], {});
    // The desktop app gets the web page in its Browser pane, and one tab for it.
    surfaces = ['desktop'];
    const opens = () => log.filter((entry) => entry[0] === 'open').length;
    const browser = () => log.filter(([, server]: any[]) => server === 'Claude Browser').map(([, , tool, args]: any[]) => [tool, args]);
    const opened = opens();
    await run($, {}, async () => result);
    assert.deepEqual(browser(), [['tabs_context', {}], ['preview_start', { url: PAGE }]]);
    tabs.push({ tabId: 't0', origin: 'http://127.0.0.1:1' }, { tabId: 't1', origin: 'http://127.0.0.1:4000' });
    assert.deepEqual(await hooks['command.run']!.run($, { args: 'browser' }), {});
    assert.deepEqual(browser().slice(2), [['tabs_context', {}], ['tabs_select', { tabId: 't1' }]]);
    assert.equal(log.filter(([, server, tool]: any[]) => server === 'ccd_view' && tool === 'show_pane').length, 2, 'Both times brought forward');
    paneShows = false;
    assert.deepEqual(await hooks['command.run']!.run($, { args: 'browser' }), {});
    assert.match(last('toast')[1], /No page/);
    assert.equal(opens(), opened);
    // What the page wants said reaches the conversation, as the person only where the person said it.
    said.push({ id: 'm1', text: 'Answer', from: 'user' }, { id: 'm2', text: 'Merged', from: 'sidebar' });
    beat();
    await settle();
    assert.deepEqual(log.filter(([kind]: any[]) => kind === 'submit').map(([, input]: any[]) => input), [{ text: 'Answer', asUser: true }, { text: 'Merged' }]);
    assert.deepEqual(log.filter(([, , tool]: any[]) => tool === 'app_settle_page_message').map(([, , , args]: any[]) => args), [{ id: 'm1', refused: null }, { id: 'm2', refused: null }]);
    // Without a Browser pane the drawn sidebar stands in.
    browserOff = true;
    assert.deepEqual(await hooks['command.run']!.run($, { args: 'browser' }), {});
    assert.equal(opens(), opened + 1);
    browserOff = false;
    tabs.length = 0;
    navOk = false;
    assert.deepEqual(await hooks['command.run']!.run($, { args: 'browser' }), {});
    assert.equal(opens(), opened + 2, 'Nor where the person declined the address');
    surfaces = ['terminal'];
    // The sidebar follows the project that the Orchestrator opened, as in Antigravity.
    await run($, { workspaceRoot: '/work/other' }, async () => result);
    assert.deepEqual(last('call')[3], { workspaceRoot: '/work/other' });

    const before = log.length;
    await run($, { agentId: 'a' }, async () => result);
    await run($, {}, async () => ({ deny: 'No' }));
    await run($, {}, async () => ({ ...result, isError: true }));
    assert.equal(log.length, before);

    // A pane that is not shown says why, and leaves a button in its place.
    const band = (props = { hasSurvey: false }) =>
      hooks['ui.render AbovePrompt']!.run($, { surface: 'desktop', props }, async () => null);
    assert.equal(await band(), null, 'No launcher beside an open pane');
    answer = () => ({ isPlaced: false, reason: 'unasked below 144 columns' });
    assert.equal(await run($, {}, async () => result), result);
    assert.equal(await band({ hasSurvey: true }), null);
    const launcher = walk(await band()).find((n) => n.props.key === 'launcher-open')!;
    assert.match((await hooks['command.run']!.run($, { args: 'browser' })).text, /not showing: unasked below 144 columns/);
    answer = () => { throw new Error('refused'); };
    assert.match((await hooks['command.run']!.run($, { args: 'browser' })).text, /not showing: refused/);
    launcher.props.onPress();
    await settle();
    assert.match(last('toast')[1], /refused/);
    answer = () => ({ isPlaced: true });
    launcher.props.onPress();
    await settle();
    assert.deepEqual(last('open'), ['open', 'workstream', true]);
    assert.equal(await band(), null);

    // In the desktop app the press has Claude show the page beside the conversation, once.
    answer = () => ({ isPlaced: false });
    await run($, {}, async () => result);
    surfaces = ['desktop'];
    log.length = 0;
    const press = walk(await band()).find((n) => n.props.key === 'launcher-open')!.props.onPress;
    press();
    press();
    await settle();
    assert.deepEqual(log.filter(([kind]: any[]) => kind === 'submit').map(([, input]: any[]) => input), [
      { text: 'Open the embedded Workstream sidebar. Call the workstream tool right away and do nothing else.', asUser: true },
    ]);
    assert.deepEqual(browser(), []);
    // The command does the same. The turn that runs already will show the page, so nothing more is sent.
    const submits = () => log.filter(([kind]: any[]) => kind === 'submit').length;
    const command = async () => { assert.deepEqual(await hooks['command.run']!.run($, { args: '' }), {}); await settle(); };
    await command();
    assert.equal(submits(), 1);
    later.find(([ms]) => ms === 30_000)![1]();
    let free = () => {};
    idle = new Promise((resolve) => { free = resolve; });
    later.length = 0;
    await command();
    assert.equal(submits(), 2, 'Once that turn has not shown it');
    later[0]![1]();
    assert.match(last('toast')[1], /Queued/);
    submitted = () => ({ drop: 'Stopped' });
    free();
    await settle();
    assert.equal(last('toast')[1], 'Stopped');
    submitted = (input) => ({ text: input.text });
    await command();
    assert.equal(submits(), 3, 'A refused one can be repeated');
    // From then on the Browser pane does not take its place, unless the person asks.
    const embed = hooks[`tool.call mcp__plugin_${manifest.name}_${server}__workstream`]!;
    assert.deepEqual(await embed.run($, {}, async () => ({ isError: true })), { isError: true });
    await run($, {}, async () => result);
    assert.equal(browser().length, 2, 'A failed call shows nothing');
    log.length = 0;
    assert.equal(await embed.run($, {}, async () => result), result);
    await run($, {}, async () => result);
    assert.deepEqual(browser(), []);
    await hooks['command.run']!.run($, { args: 'browser' });
    assert.equal(browser().length, 2);
  });
});
