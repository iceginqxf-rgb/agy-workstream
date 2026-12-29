import assert from 'node:assert/strict';
import { it } from 'node:test';
import { App as McpApp } from '@modelcontextprotocol/ext-apps';
import { ClaudeAppHost } from '../ui/utils/page-host.js';

it('stops each poll that Claude keeps refusing, and leaves the rest alone', async (t) => {
  const sent: string[] = [];
  const refuses = new Set<string>();
  let answer: Promise<void> | undefined;
  t.mock.method(McpApp.prototype, 'callServerTool', async ({ name }: { name: string }) => {
    sent.push(name);
    await answer;
    return { content: [], isError: refuses.has(name) };
  });
  const host = new ClaudeAppHost();
  let stopped: string[] = [];
  host.onstopped = (tools) => { stopped = tools; };
  const call = async (name: string, args = {}, times = 5) => {
    sent.length = 0;
    for (let i = 0; i < times; i++) await host.callServerTool({ name, arguments: args }).catch(() => {});
    return sent.length;
  };
  const polls: Array<[string, object]> = [
    ['app_get_snapshot', {}],
    ['app_get_worker_transcript', { workerId: 'wrk_1' }],
    ['app_trigger_github_sync', { ifStaleMs: 60_000 }],
  ];
  for (const [name] of polls) refuses.add(name);
  for (const [i, [name, args]] of polls.entries()) {
    assert.equal(await call(name, args), 2, name);
    assert.deepEqual(stopped, polls.slice(0, i + 1).map(([tool]) => tool));
  }
  assert.equal(await call('app_trigger_github_sync'), 5, 'A press of the person still goes through');

  refuses.clear();
  host.resume();
  assert.deepEqual(stopped, []);
  assert.equal(await call('app_get_snapshot'), 5);

  // While the person has not answered, the poll does not ask again.
  let allow = () => {};
  answer = new Promise((resolve) => { allow = resolve; });
  sent.length = 0;
  const waiting = [1, 2, 3].map(() => host.callServerTool({ name: 'app_get_snapshot', arguments: {} }));
  allow();
  await Promise.all(waiting);
  assert.equal(sent.length, 1);
});
