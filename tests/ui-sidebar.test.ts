import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../ui/i18n/index.js';
import type { HandoffRecord, TaskRecord, WorkerRunMeta, WorkstreamSnapshot } from '../ui/types.js';

registerHooks({
  load: (url, context, next) =>
    url.endsWith('.svg') ? { format: 'module', source: 'export default "icon.svg"', shortCircuit: true } : next(url, context),
});
const { SessionConversation } = await import('../ui/components/AgentSessionTab.js');
const { getWaveState } = await import('../ui/components/MilestoneBar.js');
const { TasksTab } = await import('../ui/components/TasksTab.js');

const timestamp = '2026-12-28T12:00:00Z';
const task: TaskRecord = {
  id: 'TASK-74', title: 'Layout', notes: '', stage: null, status: 'in_progress', links: [], updatedAt: timestamp,
  githubIssue: { owner: 'demo', repo: 'demo', number: 151, url: 'https://example.invalid/issues/151' },
};
const worker: WorkerRunMeta = {
  taskId: task.id, workerId: 'a', title: task.title, role: 'implementation', provider: 'codex',
  model: 'model', reasoningEffort: 'high', status: 'completed', orchestratorNotified: false, createdAt: timestamp,
};
const noop = () => {};
const snapshot = (...workers: WorkerRunMeta[]): WorkstreamSnapshot => ({
  state: {
    active: true, title: 'Demo', workspaceRoot: '/demo', workstreamDir: '/demo/.workstream',
    taskSource: 'native', githubProject: { enabled: false, autoSyncOnTaskUpdate: false },
  },
  tasks: [task], workers, waitingTaskIds: [], handoffs: {}, pendingQuestions: [], attentionItems: [],
  threads: [], sharedFiles: [], detectedClis: [],
  ledger: { progressEstimate: 0, current: '', history: [], updatedAt: timestamp },
  profiles: { defaultProfile: worker, roleOverrides: {}, autoNotifyOrchestrator: true, updatedAt: timestamp },
});

it('shows the task number and date without the linked issue in collapsed list rows', () => {
  const html = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(TasksTab, {
      snapshot: snapshot(worker), onOpenAgentSession: noop, onOpenExternal: noop,
      onOpenFile: noop, onUpdateTaskStatus: noop,
    }),
  }));
  assert.match(html, />TASK-74<\/span>/);
  assert.match(html, /class="ws-task-date">[^<]+/);
  assert.doesNotMatch(html, /#151/);
});

it('derives Wave visibility from the latest eligible non-archived run per task', () => {
  const running = { ...worker, status: 'running' as const };
  const failed = { ...worker, status: 'failed' as const };
  assert.equal(getWaveState(snapshot()).visible, false);
  for (const status of ['pending', 'waiting', 'completed', 'interrupted'] as const) {
    assert.equal(getWaveState(snapshot({ ...worker, status })).visible, false);
  }
  assert.equal(getWaveState(snapshot({ ...running, archived: true })).visible, false);
  assert.equal(getWaveState(snapshot({ ...failed, orchestratorNotified: true })).visible, false);
  assert.equal(getWaveState(snapshot(failed)).visible, true);
  const newer = { ...worker, workerId: 'b', updatedAt: '2026-12-28T12:01:00Z' };
  assert.equal(getWaveState(snapshot(running, newer)).visible, false);
  const wave = getWaveState(snapshot(newer, failed, { ...running, workerId: 'c', taskId: 'TASK-75' }));
  assert.equal(wave.visible, true);
  assert.equal(wave.hasFailed, false);
  assert.deepEqual(wave.activeWorkers.map(w => w.workerId), ['b', 'c']);
});

it('renders only paired single backticks in both prompts and unfinished items', () => {
  const text = [
    '检查 `resumeWorker` **literal** <b> https://example.invalid',
    '``literal `nested` text``',
    '\\`literal` then `code`',
    'unclosed `',
    '```ts', '', '`fenced`', '```',
  ].join('\r\n');
  const handoff: HandoffRecord = {
    workerId: worker.workerId, taskId: task.id, timestamp, successState: 'partial', returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'Done', whatWasLeftUndone: '待验证 `ui/App.tsx`', salientSummary: 'Summary',
      verification: { commandsRun: [] }, discoveredIssues: [],
    },
  };
  const html = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(SessionConversation, {
      worker, handoff, onOpenFile: noop, onOpenExternal: noop, onJumpToTask: noop,
      rounds: (['orchestrator', 'user'] as const).map((kind, index) => ({
        index, prompt: { kind, text, ts: timestamp }, segments: [], producedFiles: [],
      })),
    }),
  }));
  assert.deepEqual([...html.matchAll(/<code class="ws-inline-code">([^<]+)<\/code>/g)].map(m => m[1]),
    ['resumeWorker', 'code', 'resumeWorker', 'code', 'ui/App.tsx']);
  assert.ok(html.includes('**literal** &lt;b&gt; https://example.invalid'));
  assert.ok(html.includes('``literal `nested` text``'));
  assert.ok(html.includes('`fenced`'));
  assert.doesNotMatch(html, /<a |<strong>|<b>/);
});

function renderPrompt(text: string) {
  return renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(SessionConversation, {
      worker, handoff: null, onOpenFile: noop, onOpenExternal: noop, onJumpToTask: noop,
      rounds: [{ index: 1, prompt: { kind: 'user', text }, segments: [], producedFiles: [] }],
    }),
  }));
}

it('keeps escaped backticks literal without taking delimiters from following code', () => {
  const text = [
    '用 \\` 表示反引号，执行 `pnpm test`。',
    '保留 \\`原文\\`，再运行 `pnpm build`。',
    '保留 \\`原文`，执行 `pnpm test`。',
    'Keep \\`literal`. Run `pnpm build`.',
    '用 \\`，后续执行 `./run.sh`。',
    '偶数个反斜杠 \\\\`code`',
  ].join('\n');
  const html = renderPrompt(text);
  assert.ok(html.includes('用 \\` 表示反引号，执行 <code class="ws-inline-code">pnpm test</code>。'));
  assert.ok(html.includes('保留 \\`原文\\`，再运行 <code class="ws-inline-code">pnpm build</code>。'));
  assert.ok(html.includes('保留 \\`原文`，执行 <code class="ws-inline-code">pnpm test</code>。'));
  assert.ok(html.includes('Keep \\`literal`. Run <code class="ws-inline-code">pnpm build</code>.'));
  assert.ok(html.includes('用 \\`，后续执行 <code class="ws-inline-code">./run.sh</code>。'));
  assert.ok(html.includes('偶数个反斜杠 \\\\<code class="ws-inline-code">code</code>'));
});

it('pairs single backticks by backslash parity and preserves literal prompt text', () => {
  const code = (value: string) => '<code class="ws-inline-code">' + value + '</code>';
  const odd = '\\'.repeat(3);
  const cases = [
    ['用\\`表示反引号后执行`./run.sh` 和 `未闭合',
      '用\\`表示反引号后执行' + code('./run.sh') + ' 和 `未闭合'],
    ['保留 \\`原文`，执行 `pnpm test` 和 `未闭合',
      '保留 \\`原文`，执行 ' + code('pnpm test') + ' 和 `未闭合'],
    [odd + '`字面' + odd + '`紧接`./run.sh` 和 `未闭合',
      odd + '`字面' + odd + '`紧接' + code('./run.sh') + ' 和 `未闭合'],
    ['保留 ```a ``b`` `c` ``` 再执行 `ok`', '保留 ```a ``b`` `c` ``` 再执行 ' + code('ok')],
    ['保留 \\`原文\\`后执行`./run.sh`，再执行`pnpm test`。',
      '保留 \\`原文\\`后执行' + code('./run.sh') + '，再执行' + code('pnpm test') + '。'],
    ['用 \\` 表示反引号，执行 `pnpm test`。', '用 \\` 表示反引号，执行 ' + code('pnpm test') + '。'],
    ['路径 `C:\\\\dir\\\\` 后接 `ok`', '路径 ' + code('C:\\\\dir\\\\') + ' 后接 ' + code('ok')],
    ['`a\\`b` 后接 `ok`', code('a\\`b') + ' 后接 ' + code('ok')],
    ['*原样* ``多`个`` 后接 `ok` 和 `未闭合', '*原样* ``多`个`` 后接 ' + code('ok') + ' 和 `未闭合'],
  ];
  for (const [text, expected] of cases) {
    assert.equal(renderPrompt(text).match(/<p>(.*?)<\/p>/)?.[1], expected, text);
  }
});
