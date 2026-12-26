import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectAllClis,
  installStates,
  invalidateCliCache,
  parseCliVersionOutput,
  pickBestAvailableProfile,
  startCliInstall,
} from '../server/workers/adapters.js';
import type { DetectedCliInfo, WorkerProfileSelection } from '../server/types.js';

function makeCli(overrides: Partial<DetectedCliInfo>): DetectedCliInfo {
  return {
    provider: 'droid',
    label: 'Test CLI',
    binary: 'test',
    available: true,
    path: '/usr/bin/test',
    suggestedModels: ['model-a'],
    supportsResume: true,
    supportsOutputSchema: false,
    ...overrides,
  };
}

describe('detectAllClis', () => {
  it('returns all 5 providers with canonical install metadata', () => {
    const clis = detectAllClis();
    const providers = clis.map((c) => c.provider).sort();
    assert.deepEqual(providers, ['antigravity', 'claude', 'codex', 'droid', 'pi']);

    const byProvider = new Map(clis.map((c) => [c.provider, c]));

    assert.equal(byProvider.get('codex')?.installCommand, 'npm install -g @openai/codex');
    assert.equal(byProvider.get('codex')?.docsUrl, 'https://github.com/openai/codex');

    assert.equal(byProvider.get('droid')?.installCommand, 'curl -fsSL https://app.factory.ai/cli | sh');
    assert.equal(byProvider.get('droid')?.docsUrl, 'https://docs.factory.ai/cli/getting-started/overview');

    assert.equal(byProvider.get('pi')?.installCommand, 'npm install -g @mariozechner/pi-coding-agent');
    assert.equal(byProvider.get('pi')?.docsUrl, 'https://github.com/badlogic/pi-mono');

    assert.equal(byProvider.get('claude')?.installCommand, 'npm install -g @anthropic-ai/claude-code');
    assert.equal(byProvider.get('claude')?.docsUrl, 'https://docs.anthropic.com/en/docs/claude-code');

    assert.equal(byProvider.get('antigravity')?.installCommand, null);
    assert.equal(byProvider.get('antigravity')?.docsUrl, null);
    assert.equal(byProvider.get('antigravity')?.available, true);
  });

  it('returns cached scan results across repeated calls', () => {
    const first = detectAllClis();
    const second = detectAllClis();
    assert.equal(first.length, second.length);
    // Cached scan metadata is stable: same providers, same availability,
    // same resolved paths — no rescan of the filesystem or --version calls.
    for (let i = 0; i < first.length; i++) {
      assert.equal(first[i].provider, second[i].provider);
      assert.equal(first[i].available, second[i].available);
      assert.equal(first[i].path, second[i].path);
      assert.equal(first[i].version, second[i].version);
    }
  });

  it('invalidateCliCache() forces a fresh scan', () => {
    const before = detectAllClis();
    invalidateCliCache();
    const after = detectAllClis();
    assert.equal(after.length, before.length);
    // Fresh objects from a new scan (not the same array instance).
    assert.notEqual(after, before);
  });

  it('detectAllClis({ refreshCache: true }) forces a fresh scan', () => {
    const before = detectAllClis();
    const after = detectAllClis({ refreshCache: true });
    assert.equal(after.length, before.length);
    assert.notEqual(after, before);
  });

  it('overlays live install state onto cached scan results', () => {
    try {
      // Prime the cache, then mark droid as installing.
      detectAllClis();
      installStates.set('droid', { state: 'installing', message: null });
      const cached = detectAllClis();
      const droid = cached.find((c) => c.provider === 'droid');
      assert.equal(droid?.installState, 'installing');
      // A second cached call still reflects the live install state.
      const again = detectAllClis();
      assert.equal(again.find((c) => c.provider === 'droid')?.installState, 'installing');
    } finally {
      installStates.delete('droid');
      invalidateCliCache();
    }
  });
});

describe('parseCliVersionOutput', () => {
  it('parses plain semver', () => {
    assert.equal(parseCliVersionOutput('0.42.0'), '0.42.0');
  });

  it('parses name-prefixed version', () => {
    assert.equal(parseCliVersionOutput('codex 0.1.2'), '0.1.2');
  });

  it('parses v-prefixed prerelease', () => {
    assert.equal(parseCliVersionOutput('v2.3.4-beta.1'), '2.3.4-beta.1');
  });

  it('handles multiline --version output', () => {
    assert.equal(parseCliVersionOutput('droid 1.2.3\nsome other line'), '1.2.3');
  });

  it('returns null for empty/invalid strings', () => {
    assert.equal(parseCliVersionOutput(''), null);
    assert.equal(parseCliVersionOutput('no version here'), null);
    assert.equal(parseCliVersionOutput('version'), null);
  });
});

describe('pickBestAvailableProfile', () => {
  const base: WorkerProfileSelection = {
    provider: 'pi',
    model: 'pi-model-x',
    reasoningEffort: 'high',
  };

  it('preserves current profile when its provider is available', () => {
    const clis = [
      makeCli({ provider: 'pi', available: true }),
      makeCli({ provider: 'droid', available: true }),
    ];
    const result = pickBestAvailableProfile(clis, base);
    assert.deepEqual(result, base);
  });

  it('falls back in priority order droid > codex > claude > pi > antigravity', () => {
    // pi missing -> droid wins
    let clis = [
      makeCli({ provider: 'pi', available: false }),
      makeCli({ provider: 'droid', available: true, suggestedModels: ['droid-model'] }),
      makeCli({ provider: 'claude', available: true }),
    ];
    let result = pickBestAvailableProfile(clis, base);
    assert.equal(result.provider, 'droid');
    assert.equal(result.model, 'droid-model');
    assert.equal(result.reasoningEffort, 'high');

    // droid missing -> codex next
    clis = [
      makeCli({ provider: 'pi', available: false }),
      makeCli({ provider: 'codex', available: true, suggestedModels: ['codex-model'] }),
      makeCli({ provider: 'droid', available: false }),
      makeCli({ provider: 'claude', available: true }),
    ];
    result = pickBestAvailableProfile(clis, base);
    assert.equal(result.provider, 'codex');
    assert.equal(result.model, 'codex-model');

    // only claude available
    clis = [
      makeCli({ provider: 'pi', available: false }),
      makeCli({ provider: 'codex', available: false }),
      makeCli({ provider: 'droid', available: false }),
      makeCli({ provider: 'claude', available: true, suggestedModels: ['sonnet'] }),
    ];
    result = pickBestAvailableProfile(clis, base);
    assert.equal(result.provider, 'claude');
    assert.equal(result.model, 'sonnet');

    // only antigravity (built-in) available
    clis = [
      makeCli({ provider: 'pi', available: false }),
      makeCli({ provider: 'codex', available: false }),
      makeCli({ provider: 'droid', available: false }),
      makeCli({ provider: 'claude', available: false }),
      makeCli({ provider: 'antigravity', available: true, suggestedModels: ['inherit', 'flash'] }),
    ];
    result = pickBestAvailableProfile(clis, base);
    assert.equal(result.provider, 'antigravity');
    assert.equal(result.model, 'inherit');
    assert.equal(result.reasoningEffort, 'high');
  });

  it('prefers modelOptions[0] over suggestedModels[0]', () => {
    const clis = [
      makeCli({
        provider: 'droid',
        available: true,
        suggestedModels: ['fallback'],
        modelOptions: [{ id: 'opt-model', label: 'Opt Model' }],
      }),
    ];
    const result = pickBestAvailableProfile(clis, { provider: 'codex', model: 'x', reasoningEffort: 'low' });
    assert.equal(result.provider, 'droid');
    assert.equal(result.model, 'opt-model');
    assert.equal(result.reasoningEffort, 'low');
  });

  it('returns current unchanged when nothing is available', () => {
    const clis = [makeCli({ provider: 'codex', available: false })];
    const result = pickBestAvailableProfile(clis, base);
    assert.deepEqual(result, base);
  });
});

describe('startCliInstall', () => {
  it('rejects antigravity cleanly without spawning', () => {
    const res = startCliInstall('antigravity');
    assert.equal(res.started, false);
    assert.ok(res.error && res.error.length > 0);
    assert.equal(res.cli.provider, 'antigravity');
    assert.equal(res.cli.installCommand, null);
  });

  it('rejects unknown provider cleanly', () => {
    // Type-cast to simulate an unsupported provider reaching the boundary.
    const res = startCliInstall('unknown-provider' as never);
    assert.equal(res.started, false);
    assert.ok(res.error);
  });
});
