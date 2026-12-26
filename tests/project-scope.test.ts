import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  discoverLocalProjects,
  isActiveContextFresh,
  isPluginInstallDir,
  listKnownProjects,
  readActiveWorkspaceContext,
  readGlobalProfiles,
  WorkstreamStore,
} from '../server/storage.js';
import { defaultWorkerProfiles } from '../server/storage.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runHook(script: string, input: Record<string, unknown>, env?: Record<string, string>) {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const result = spawnSync('node', [path.join(repoRoot, script)], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 10000,
  });
  return result;
}

describe('Project-scoped WorkstreamStore', () => {
  it('isolates tasks, workers, and state between two project roots sharing one pluginDataDir', () => {
    const tmp = makeTempDir('ws-scope-');
    const projectA = path.join(tmp, 'project-a');
    const projectB = path.join(tmp, 'project-b');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    try {
      const storeA = new WorkstreamStore({ workspaceRoot: projectA, pluginDataDir: dataDir });
      const storeB = new WorkstreamStore({ workspaceRoot: projectB, pluginDataDir: dataDir });
      storeA.initializeProject('Project A');
      storeB.initializeProject('Project B');

      const taskA = storeA.createTask({ title: 'A-only task' });
      const taskB = storeB.createTask({ title: 'B-only task' });
      assert.equal(taskA.id, 'TASK-1');
      assert.equal(taskB.id, 'TASK-1'); // independent numbering per project

      // A worker meta record in A must not appear in B.
      storeA.saveWorkerMeta({
        workerId: 'wrk_a1',
        taskId: 'TASK-1',
        title: 'Worker A1',
        role: 'implementation',
        provider: 'droid',
        model: 'test-model',
        reasoningEffort: 'high',
        status: 'running',
        failureReason: null,
        handoffPath: null,
        worktreePath: null,
        orchestratorNotified: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      assert.equal(storeA.listTasks().tasks.length, 1);
      assert.equal(storeB.listTasks().tasks.length, 1);
      assert.equal(storeB.readTask('TASK-1')?.title, 'B-only task');
      assert.equal(storeA.listWorkers().length, 1);
      assert.equal(storeB.listWorkers().length, 0);

      // State files live under each project's own .workstream dir.
      assert.equal(storeA.isInitialized(), true);
      assert.equal(storeB.isInitialized(), true);
      assert.ok(fs.existsSync(path.join(projectA, '.workstream', 'state.json')));
      assert.ok(fs.existsSync(path.join(projectB, '.workstream', 'state.json')));

      // projects.json registry lists both projects with counts.
      const known = listKnownProjects(dataDir);
      const roots = known.map((k) => k.workspaceRoot).sort();
      assert.deepEqual(roots, [projectA, projectB].sort());
      const entryA = known.find((k) => k.workspaceRoot === projectA)!;
      assert.equal(entryA.taskCount, 1);
      assert.equal(entryA.runningWorkerCount, 1);
      const entryB = known.find((k) => k.workspaceRoot === projectB)!;
      assert.equal(entryB.taskCount, 1);
      assert.equal(entryB.runningWorkerCount, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('createIfMissing=false does not create .workstream on disk; initializeProject registers and git-excludes', () => {
    const tmp = makeTempDir('ws-init-');
    const project = path.join(tmp, 'fresh-project');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(project, { recursive: true });
    try {
      const store = new WorkstreamStore({
        workspaceRoot: project,
        pluginDataDir: dataDir,
        createIfMissing: false,
      });
      assert.equal(store.isInitialized(), false);
      assert.equal(fs.existsSync(path.join(project, '.workstream')), false);
      // Reading state must not create directories.
      const state = store.getState();
      assert.equal(state.workspaceRoot, project);
      assert.equal(fs.existsSync(path.join(project, '.workstream')), false);

      // initializeProject creates layout + state.json + registry entry.
      store.initializeProject('Fresh Project');
      assert.equal(store.isInitialized(), true);
      assert.ok(fs.existsSync(path.join(project, '.workstream', 'state.json')));
      const known = listKnownProjects(dataDir);
      assert.equal(known.length, 1);
      assert.equal(known[0].workspaceRoot, project);
      assert.equal(known[0].title, 'Fresh Project');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('appends .workstream/ to .git/info/exclude inside a git repo without touching .gitignore', () => {
    const tmp = makeTempDir('ws-git-');
    const project = path.join(tmp, 'git-project');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(project, { recursive: true });
    try {
      execFileSync('git', ['init', '-q'], { cwd: project });
      const store = new WorkstreamStore({
        workspaceRoot: project,
        pluginDataDir: dataDir,
        createIfMissing: false,
      });
      store.initializeProject();
      const excludePath = path.join(project, '.git', 'info', 'exclude');
      const exclude = fs.readFileSync(excludePath, 'utf8');
      assert.match(exclude, /^\.workstream\/$/m);
      assert.equal(fs.existsSync(path.join(project, '.gitignore')), false);

      // Second init must not duplicate the entry.
      store.initializeProject();
      const exclude2 = fs.readFileSync(excludePath, 'utf8');
      assert.equal(exclude2.match(/^\.workstream\/$/gm)?.length, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('shares machine-global profiles.json across projects', () => {
    const tmp = makeTempDir('ws-profiles-');
    const projectA = path.join(tmp, 'pa');
    const projectB = path.join(tmp, 'pb');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    try {
      const storeA = new WorkstreamStore({ workspaceRoot: projectA, pluginDataDir: dataDir });
      const storeB = new WorkstreamStore({ workspaceRoot: projectB, pluginDataDir: dataDir });
      storeA.initializeProject('A');
      storeB.initializeProject('B');

      storeA.updateProfiles({
        defaultProfile: { provider: 'codex', model: 'gpt-5', reasoningEffort: 'low' },
        autoNotifyOrchestrator: false,
      });

      const globalPath = path.join(dataDir, 'profiles.json');
      assert.ok(fs.existsSync(globalPath));

      const profilesB = storeB.getProfiles();
      assert.equal(profilesB.defaultProfile.provider, 'codex');
      assert.equal(profilesB.defaultProfile.model, 'gpt-5');
      assert.equal(profilesB.autoNotifyOrchestrator, false);

      // readGlobalProfiles helper reads the same file.
      const viaHelper = readGlobalProfiles(dataDir);
      assert.equal(viaHelper.defaultProfile.provider, 'codex');
      assert.equal(viaHelper.defaultProfile.model, 'gpt-5');

      // Fallback when file absent.
      fs.rmSync(globalPath);
      fs.rmSync(path.join(projectA, '.workstream', 'worker-profiles.json'), { force: true });
      fs.rmSync(path.join(projectB, '.workstream', 'worker-profiles.json'), { force: true });
      const fallback = readGlobalProfiles(dataDir);
      assert.deepEqual(fallback, defaultWorkerProfiles());
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('saveState registers project and binds conversation workspaces', () => {
    const tmp = makeTempDir('ws-reg-');
    const project = path.join(tmp, 'proj');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(project, { recursive: true });
    try {
      const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
      store.initializeProject('Reg Project');
      store.saveState({ active: true, orchestratorConversationId: 'conv-1' });

      const known = listKnownProjects(dataDir);
      assert.equal(known.length, 1);
      assert.equal(known[0].workspaceRoot, project);

      const convMap = JSON.parse(
        fs.readFileSync(path.join(dataDir, 'conversation-workspaces.json'), 'utf8')
      ) as Record<string, string>;
      assert.equal(convMap['conv-1'], project);

      const orchReg = JSON.parse(
        fs.readFileSync(path.join(dataDir, 'active-orchestrators.json'), 'utf8')
      ) as Record<string, string>;
      assert.equal(orchReg['conv-1'], path.join(project, '.workstream'));

      // readActiveWorkspaceContext returns null when file missing.
      fs.rmSync(path.join(dataDir, 'active-context.json'), { force: true });
      assert.equal(readActiveWorkspaceContext(dataDir), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Workspace Resolution Helpers', () => {
  it('isPluginInstallDir matches exact and symlinked plugin paths, rejects unrelated dirs', () => {
    const tmp = makeTempDir('ws-plugin-dir-');
    const pluginRoot = path.join(tmp, 'plugin-root');
    const nested = path.join(pluginRoot, 'dist', 'server');
    const unrelated = path.join(tmp, 'other-project');
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(unrelated, { recursive: true });

    // Symlink to plugin root
    const linkPath = path.join(tmp, 'plugin-link');
    fs.symlinkSync(pluginRoot, linkPath, 'dir');

    assert.equal(isPluginInstallDir(pluginRoot, [pluginRoot]), true);
    assert.equal(isPluginInstallDir(nested, [pluginRoot]), true);
    assert.equal(isPluginInstallDir(linkPath, [pluginRoot]), true);
    assert.equal(isPluginInstallDir(unrelated, [pluginRoot]), false);
    assert.equal(isPluginInstallDir(tmp, [pluginRoot]), false);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('isActiveContextFresh returns true for recent, false for stale/invalid/null', () => {
    const now = Date.now();
    const recent = new Date(now - 5_000).toISOString();
    const stale = new Date(now - 20_000).toISOString();
    const invalid = 'not-a-date';

    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: recent }, now), true);
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: stale }, now), false);
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: invalid }, now), false);
    assert.equal(isActiveContextFresh(null, now), false);
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp' }, now), false);

    // Custom maxAge
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: stale }, now, 30_000), true);
  });
});

describe('discoverLocalProjects', () => {
  it('discovers sibling .git repos, marks .workstream initialized, skips hidden/node_modules, sorts initialized first', () => {
    const tmp = makeTempDir('ws-discover-');
    const parent = path.join(tmp, 'dev');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(parent, { recursive: true });

    // Initialized workstream project
    const initProj = path.join(parent, 'initialized-proj');
    fs.mkdirSync(path.join(initProj, '.workstream'), { recursive: true });
    fs.writeFileSync(path.join(initProj, '.workstream', 'state.json'), '{}', 'utf8');

    // Plain git repo (uninitialized)
    const gitProj = path.join(parent, 'git-repo');
    fs.mkdirSync(path.join(gitProj, '.git'), { recursive: true });

    // Hidden dir (should be skipped)
    const hiddenProj = path.join(parent, '.hidden-repo');
    fs.mkdirSync(path.join(hiddenProj, '.git'), { recursive: true });

    // node_modules (should be skipped)
    const nmProj = path.join(parent, 'node_modules', 'some-pkg');
    fs.mkdirSync(path.join(nmProj, '.git'), { recursive: true });

    // Non-repo dir (should be skipped)
    const plainDir = path.join(parent, 'plain-dir');
    fs.mkdirSync(plainDir, { recursive: true });

    try {
      const projects = discoverLocalProjects(dataDir, [parent]);
      const roots = projects.map((p) => p.workspaceRoot);

      assert.ok(roots.includes(initProj), 'should include initialized project');
      assert.ok(roots.includes(gitProj), 'should include git repo');
      assert.ok(!roots.includes(hiddenProj), 'should skip hidden dir');
      assert.ok(!roots.includes(nmProj), 'should skip node_modules');
      assert.ok(!roots.includes(plainDir), 'should skip non-repo dir');

      const initItem = projects.find((p) => p.workspaceRoot === initProj)!;
      assert.equal(initItem.initialized, true);
      assert.equal(initItem.taskCount, 0);

      const gitItem = projects.find((p) => p.workspaceRoot === gitProj)!;
      assert.equal(gitItem.initialized, false);
      assert.equal(gitItem.taskCount, 0);

      // Initialized projects should come before uninitialized
      const initIdx = projects.findIndex((p) => p.workspaceRoot === initProj);
      const gitIdx = projects.findIndex((p) => p.workspaceRoot === gitProj);
      assert.ok(initIdx < gitIdx, 'initialized projects should sort first');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('track-workspace hook', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const hookPath = path.join(repoRoot, 'hooks', 'track-workspace.mjs');

  it('writes active-context.json for workspacePaths, switches projects, handles unbound and recorded conversations', () => {
    const tmp = makeTempDir('ws-hook-track-');
    const projectA = path.join(tmp, 'project-a');
    const projectB = path.join(tmp, 'project-b');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    try {
      const env = { PLUGIN_DATA: dataDir };
      const ctxPath = path.join(dataDir, 'active-context.json');
      const convMapPath = path.join(dataDir, 'conversation-workspaces.json');

      // 1. workspacePaths: [projectA] -> binds projectA
      const r1 = runHook('hooks/track-workspace.mjs', {
        conversationId: 'conv-a',
        workspacePaths: [projectA],
      }, env);
      assert.equal(r1.status, 0);
      assert.equal(r1.stdout.trim(), '{}');
      let ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, projectA);
      assert.equal(ctx.conversationId, 'conv-a');

      // 2. Switch to projectB
      const r2 = runHook('hooks/track-workspace.mjs', {
        conversationId: 'conv-b',
        workspacePaths: [projectB],
      }, env);
      assert.equal(r2.status, 0);
      ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, projectB);
      assert.equal(ctx.conversationId, 'conv-b');

      // 3. Empty workspacePaths for a conversation NOT in conversation-workspaces.json
      //    -> workspaceRoot null (unbound)
      const r3 = runHook('hooks/track-workspace.mjs', {
        conversationId: 'conv-unbound',
        workspacePaths: [],
      }, env);
      assert.equal(r3.status, 0);
      ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, null);
      assert.equal(ctx.conversationId, 'conv-unbound');

      // 4. Record conv-a -> projectA in conversation-workspaces.json, then run with empty paths.
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(convMapPath, JSON.stringify({ 'conv-a': projectA }), 'utf8');
      const r4 = runHook('hooks/track-workspace.mjs', {
        conversationId: 'conv-a',
        workspacePaths: [],
      }, env);
      assert.equal(r4.status, 0);
      ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, projectA);
      assert.equal(ctx.conversationId, 'conv-a');

      // 5. No conversationId at all -> workspaceRoot null
      const r5 = runHook('hooks/track-workspace.mjs', {}, env);
      assert.equal(r5.status, 0);
      ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, null);
      assert.equal(ctx.conversationId, null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails open on malformed input', () => {
    const tmp = makeTempDir('ws-hook-bad-');
    try {
      const result = spawnSync('node', [hookPath], {
        input: 'not-json{{{',
        encoding: 'utf8',
        env: { ...process.env, PLUGIN_DATA: path.join(tmp, 'data') },
        timeout: 10000,
      });
      assert.equal(result.status, 0);
      assert.equal(result.stdout.trim(), '{}');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
