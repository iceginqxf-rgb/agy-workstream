#!/usr/bin/env node
/**
 * Workspace tracker hook for agy-workstream.
 *
 * Runs on SessionStart and PreInvocation. Reads stdin JSON with
 * { conversationId, workspacePaths } and maintains the machine-global
 * active-context.json so the MCP server can resolve which project a
 * conversation is bound to.
 *
 * On the first PreInvocation of a turn in an active orchestrator conversation,
 * it also injects the guidance for the selected delegation mode, once per mode
 * change.
 *
 * Otherwise outputs {}. Always exits 0 (fail-open, fast).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
    setTimeout(() => resolve(data || '{}'), 4000).unref();
  });
}

function pluginDataDir() {
  return (
    process.env.WORKSTREAM_DATA_DIR ||
    process.env.PLUGIN_DATA ||
    path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'agy-workstream')
  );
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

const MODE_MESSAGES = {
  balanced: [
    'Workstream Orchestration Mode: balanced. Delegate cross-module or multi-file research/root-cause investigation to a research worker.',
    'Keep plan.md focused on goals, constraints, and acceptance criteria (avoid duplicating full specs in spawn_worker prompt).',
    'Route large or multi-file deliverables (PR, local branch, or changed files) through an independent review worker before presenting for approval.',
  ].join('\n'),
  extreme: [
    'Workstream Orchestration Mode: extreme. Delegate ALL reading/investigation of project files to a research worker instead of reading large files in the Orchestrator.',
    'Keep plan.md to a minimal 5-8 line validation contract (spawn_worker auto-inlines plan.md).',
    'Route every deliverable through an independent review worker and review only its PASS/REJECT summary.',
  ].join('\n'),
};

function activeWorkstreamDir(dataDir, conversationId, workspacePaths) {
  // Explicit host paths constrain the search. Stale registrations outside
  // that set must never supply a different project's instructions.
  const candidates = new Set(workspacePaths.map((ws) => path.resolve(ws, '.workstream')));
  if (!candidates.size) {
    const mapped = readJsonSafe(path.join(dataDir, 'conversation-workspaces.json'), null)?.[conversationId];
    const registered = readJsonSafe(path.join(dataDir, 'active-orchestrators.json'), null)?.[conversationId];
    if (typeof mapped === 'string' && mapped) candidates.add(path.resolve(mapped, '.workstream'));
    if (typeof registered === 'string' && registered) candidates.add(path.resolve(registered));
  }
  const matches = [...candidates].filter((dir) => {
    const state = readJsonSafe(path.join(dir, 'state.json'), null);
    return state?.active === true && state.orchestratorConversationId === conversationId;
  });
  return matches.length === 1 ? matches[0] : null;
}

function readMode(dir) {
  const mode = readJsonSafe(path.join(dir, 'profiles.json'), null)?.delegationMode;
  return ['default', 'balanced', 'extreme'].includes(mode) ? mode : null;
}

function delegationModeResult(dataDir, conversationId, workspacePaths) {
  const workstreamDir = activeWorkstreamDir(dataDir, conversationId, workspacePaths);
  if (!workstreamDir) return {};

  const mode = readMode(workstreamDir) ?? readMode(dataDir) ?? 'default';
  const message = mode === 'balanced' || mode === 'extreme' ? MODE_MESSAGES[mode] : null;
  const statePath = path.join(dataDir, 'mode-inject-state.json');
  const stored = readJsonSafe(statePath, {});
  const injected = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};

  if (!message) {
    if (conversationId in injected) {
      delete injected[conversationId];
      writeJsonAtomic(statePath, injected);
    }
    return {};
  }
  // A legacy mode string has no directory, so re-inject once to establish it.
  const previous = injected[conversationId];
  if (previous?.workstreamDir === workstreamDir && previous.mode === mode) return {};
  injected[conversationId] = { workstreamDir, mode };
  writeJsonAtomic(statePath, injected);
  return { injectSteps: [{ systemMessage: { systemMessage: message } }] };
}

async function main() {
  let result = {};
  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const conversationId =
      typeof payload?.conversationId === 'string' && payload.conversationId
        ? payload.conversationId
        : null;
    const workspacePaths = Array.isArray(payload?.workspacePaths)
      ? payload.workspacePaths.filter((p) => typeof p === 'string' && p.length > 0)
      : [];

    const dataDir = pluginDataDir();
    const activeContextPath = path.join(dataDir, 'active-context.json');
    const convMapPath = path.join(dataDir, 'conversation-workspaces.json');

    let workspaceRoot = null;
    if (workspacePaths.length > 0) {
      workspaceRoot = path.resolve(workspacePaths[0]);
    } else if (conversationId) {
      const map = readJsonSafe(convMapPath, {});
      const mapped = map && typeof map === 'object' ? map[conversationId] : null;
      if (typeof mapped === 'string' && mapped) {
        workspaceRoot = path.resolve(mapped);
      }
    }

    writeJsonAtomic(activeContextPath, {
      workspaceRoot,
      conversationId,
      updatedAt: new Date().toISOString(),
    });

    // protojson may omit zero values, so a missing invocationNum means 0.
    if (
      payload?.hookEventName === 'PreInvocation' &&
      (payload.invocationNum ?? 0) === 0 &&
      conversationId
    ) {
      result = delegationModeResult(dataDir, conversationId, workspacePaths);
    }
  } catch {
    // Fail-open: never block the host.
  }
  process.stdout.write(JSON.stringify(result));
}

main();
