import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { WorkerRunMeta } from '../server/types.js';

process.env.WORKSTREAM_HOST = 'codex';
const { CLI_ADAPTERS, WORKER_ADAPTERS, invalidateCliCache } = await import('../server/workers/adapters.js');
const { defaultWorkerProfiles } = await import('../server/storage.js');
const { nativeDispatchResult } = await import('../server/mcp-result.js');

it('Codex Desktop 仅使用外部 CLI，默认配置按可用性和优先级选择', t => {
  assert.deepEqual(WORKER_ADAPTERS, CLI_ADAPTERS);
  const available = new Set(['codex', 'pi']);
  for (const adapter of Object.values(WORKER_ADAPTERS)) {
    const { provider, label, binary } = adapter;
    assert.ok(binary);
    t.mock.method(adapter, 'detect', () => ({
      provider, label, binary, available: available.has(provider), suggestedModels: [provider + '-model'],
    }));
  }
  t.after(invalidateCliCache);
  assert.deepEqual(defaultWorkerProfiles().defaultProfile, {
    provider: 'codex', model: 'codex-model', reasoningEffort: 'high',
  });
  available.delete('codex');
  invalidateCliCache();
  assert.equal(defaultWorkerProfiles().defaultProfile.provider, 'pi');
  available.clear();
  invalidateCliCache();
  assert.equal(defaultWorkerProfiles().defaultProfile.provider, 'droid');
});

it('无原生提供方时不提示调用原生子代理工具', () => {
  const result = nativeDispatchResult({ workerId: 'wrk_test' } as WorkerRunMeta,
    { label: '任务', validator: false, requestIdBytes: 1 });
  assert.match(result.content[0].text, /外部 CLI/);
  assert.doesNotMatch(result.content[0].text, /invoke_subagent|Agent|nativeSubagentBrief/);
});
