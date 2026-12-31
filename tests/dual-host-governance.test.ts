import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { isSameRealPath, WorkstreamStore } from '../server/storage.js';
import { hostProvider, otherHostInfo, taskPlanPath } from '../ui/utils/orchestrator-messages.js';

function project(t: TestContext) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-inbox-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: path.join(home, 'project'), pluginDataDir: path.join(home, 'data') });
  store.initializeProject();
  return store;
}

const question = { header: 'Scope', question: 'Size?', context: 'Choose one', options: ['Small', 'Large'] };
const input = { questions: [question] };
const answers = [{ header: question.header, question: question.question, answer: 'Small' }];

it('serializes queue, answer and withdrawal writes across both host processes', async t => {
  const store = project(t);
  const ids = Array.from({ length: 24 }, () => store.queueQuestions(input).id);
  const run = (host: string, offset: number) => promisify(execFile)(process.execPath, [
    '--import', 'tsx', '--input-type=module', '-e', `
      import { WorkstreamStore } from './server/storage.ts';
      const store = new WorkstreamStore(${JSON.stringify({ workspaceRoot: store.workspaceRoot, pluginDataDir: store.pluginDataDir })});
      for (const id of ${JSON.stringify(ids.filter((_, i) => i % 2 === offset))}) {
        store.queueQuestions({ ...${JSON.stringify(input)}, owner: process.env.WORKSTREAM_HOST });
        if (${offset}) store.answerQuestionSet(id, ${JSON.stringify(answers)});
        else store.withdrawQuestionSet(id);
      }
    `,
  ], { env: { ...process.env, WORKSTREAM_HOST: host } });
  await Promise.all([run('antigravity', 0), run('claude-code', 1)]);
  const sets = store.listQuestionSets();
  assert.equal(sets.length, 48);
  for (const [i, id] of ids.entries()) {
    assert.equal(sets.find(s => s.id === id)?.status, i % 2 ? 'answered' : 'withdrawn');
  }
  for (const host of ['antigravity', 'claude-code']) assert.equal(sets.filter(s => s.owner === host).length, 12);
});

it('preserves the first resolution, including its timestamp, without replaying approvals', t => {
  const store = project(t);
  const first = store.queueQuestions(input);
  const second = store.queueQuestions(input);
  const withdrawn = store.withdrawQuestionSet(first.id);
  assert.throws(() => store.answerQuestionSet(first.id, answers), /withdrawn/);
  const recorded = store.answerQuestionSet(second.id, answers);
  const inode = fs.statSync(store.questionsPath).ino;
  assert.deepEqual(store.answerQuestionSet(second.id, structuredClone(answers)), recorded);
  assert.equal(fs.statSync(store.questionsPath).ino, inode);
  assert.throws(() => store.answerQuestionSet(second.id, answers, { requirePending: true }), /consumed/);
  assert.throws(() => store.answerQuestionSet(second.id, [{ ...answers[0], answer: 'Large' }]), /differently/);
  assert.throws(() => store.withdrawQuestionSet(second.id), /answered/);
  assert.deepEqual(store.listQuestionSets(), [withdrawn, recorded]);
  fs.writeFileSync(store.questionsPath, '[');
  assert.throws(() => store.queueQuestions(input));
  assert.equal(fs.readFileSync(store.questionsPath, 'utf8'), '[');
});

it('uses the holder for takeover and the raw sender for icons, including legacy prompts', () => {
  const info = (host?: string, orchestratorHost?: string | null) => otherHostInfo({ host, state: { orchestratorHost } });
  assert.equal(info('antigravity', null), null);
  assert.equal(info(undefined, 'claude-code'), null);
  assert.equal(info('claude-code', 'claude-code'), null);
  assert.deepEqual(info('antigravity', 'claude-code'), { name: 'Claude Code', provider: 'claude' });
  assert.deepEqual(info('claude-code', 'antigravity'), { name: 'Antigravity', provider: 'antigravity' });
  for (const sender of [undefined, 'unknown', 'antigravity']) assert.equal(hostProvider(sender), 'antigravity');
  assert.equal(hostProvider('claude-code'), 'claude');
  const task = { id: 'TASK-1', links: [{ document: { path: 'other.md' } }] };
  assert.equal(taskPlanPath(task, '/ws'), '/ws/tasks/TASK-1/plan.md');
  assert.equal(taskPlanPath({ ...task, planPath: '/canonical/plan.md' }, '/ws'), '/canonical/plan.md');
});

it('keeps the sidebar source graph free of data-dir even before erasing type imports', async () => {
  const { preProcessFile } = await import('typescript');
  const root = path.resolve(import.meta.dirname, '..');
  const seen = new Set<string>();
  function visit(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    for (const { fileName } of preProcessFile(fs.readFileSync(file, 'utf8')).importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const base = path.resolve(path.dirname(file), fileName.replace(/\.js$/, ''));
      const source = [base + '.ts', base + '.tsx', path.join(base, 'index.ts')].find(f => fs.existsSync(f));
      if (source) visit(source);
    }
  }
  visit(path.join(root, 'claude-code/sidebar/register.ts'));
  for (const type of ['ui/types.ts', 'server/types.ts', 'server/host-types.ts']) assert.ok(seen.has(path.join(root, type)));
  assert.ok(!seen.has(path.join(root, 'server/data-dir.ts')));
});

it('keeps the real-path check used by the runner while dropping obsolete imports and exports', t => {
  const store = project(t);
  const alias = path.join(store.workspaceRoot, '..', 'alias');
  fs.symlinkSync(store.workspaceRoot, alias, 'dir');
  assert.equal(isSameRealPath(store.workspaceRoot, alias), true);
  const source = (file: string) => fs.readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8');
  for (const file of ['ui/App.tsx', 'ui/components/FilesTab.tsx']) {
    assert.doesNotMatch(source(file), /^import React\b/m);
  }
  assert.doesNotMatch(source('server/github/github-sync.ts'), /export const MERGE_METHOD_LABELS\b/);
  assert.doesNotMatch(source('server/types.ts'), /export type GitHubProjectStatusOption\b/);
  assert.doesNotMatch(source('server/storage.ts'), /export function readConversationWorkspace\b/);
});
