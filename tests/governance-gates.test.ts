import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const workflow = read('.github/workflows/ci.yml');
const allowed = [
  'name', 'displayName', 'description', 'logo', 'suggestedPrompts',
  'version', 'author', 'homepage', 'repository', 'disabled',
];

it('allows only documented plugin.json top-level fields locally and in CI', () => {
  const unknown = (manifest: object) => Object.keys(manifest).filter(key => !allowed.includes(key));
  const manifest = JSON.parse(read('plugin.json'));
  assert.deepEqual(unknown(manifest), []);
  assert.deepEqual(unknown({ ...manifest, unsupported: true }), ['unsupported']);
  const keys = workflow.match(/const allowed = new Set\(\[([^\]]+)\]\)/)?.[1] ?? '';
  assert.deepEqual(keys.match(/\w+/g)?.sort(), [...allowed].sort());
});

it('pins every CI action to a full commit SHA', () => {
  const actions = [...workflow.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)];
  assert.ok(actions.length > 0);
  for (const [, action] of actions) assert.match(action, /^[^@]+@[0-9a-f]{40}$/);
});

it('runs all gates in order for main PRs and pushes including docs', () => {
  assert.match(workflow, /^on:\n  pull_request:\n    branches: \[main\]\n  push:\n    branches: \[main\]$/m);
  assert.match(workflow, /^    runs-on: ubuntu-latest$/m);
  assert.doesNotMatch(workflow, /^\s*(?:paths(?:-ignore)?|continue-on-error|if):/m);

  // Check executable lines, so a step name or comment cannot stand in for a gate.
  const commands = workflow.split('\n').map(line => line.trim().replace(/^(?:- )?run: /, ''));
  let previous = -1;
  for (const command of [
    'pnpm install --frozen-lockfile', 'pnpm typecheck', 'pnpm build',
    'export CHROME_BIN', 'pnpm test',
    "const manifest = require('./plugin.json');",
    "assert.deepEqual(fs.readdirSync('dist/ui'), ['index.html']);",
    "const file = fs.lstatSync('dist/ui/index.html');",
    'assert.ok(file.isFile() && file.size > 0 && file.size < 10 * 1024 * 1024);',
  ]) {
    const index = commands.indexOf(command);
    assert.ok(index > previous, 'Missing or out-of-order gate: ' + command);
    previous = index;
  }
});
