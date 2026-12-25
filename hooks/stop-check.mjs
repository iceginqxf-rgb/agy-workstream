#!/usr/bin/env node
/**
 * Stop lifecycle hook for agy-workstream.
 *
 * When an active Workstream orchestrator finishes a turn and continuationActive
 * is false, checks whether unacknowledged completed/failed workers exist and
 * prompts the Orchestrator once to review handoffs and update tasks/ledger.
 * Fails open ({}) immediately for all inactive conversations.
 */
import fs from 'node:fs';
import path from 'node:path';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

function findWorkstreamDir(conversationId, workspacePaths = []) {
  const candidates = [];
  for (const ws of workspacePaths) {
    if (typeof ws === 'string' && ws.length > 0) {
      candidates.push(path.join(ws, '.workstream'));
    }
  }
  const pluginData = process.env.PLUGIN_DATA || process.env.WORKSTREAM_DATA_DIR;
  if (pluginData) {
    const registryPath = path.join(pluginData, 'active-orchestrators.json');
    if (fs.existsSync(registryPath)) {
      try {
        const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
        if (reg && reg[conversationId]) {
          candidates.push(reg[conversationId]);
        }
      } catch {
        // Ignore
      }
    }
  }
  for (const dir of candidates) {
    const stateFile = path.join(dir, 'state.json');
    if (!fs.existsSync(stateFile)) continue;
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (state && state.active && state.orchestratorConversationId === conversationId) {
        return dir;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

function listUnackedWorkers(workstreamDir) {
  const runsDir = path.join(workstreamDir, 'runs');
  if (!fs.existsSync(runsDir)) return [];
  const pending = [];
  for (const entry of fs.readdirSync(runsDir)) {
    const metaPath = path.join(runsDir, entry, 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (
        (meta.status === 'completed' || meta.status === 'failed') &&
        !meta.orchestratorNotified
      ) {
        pending.push(meta);
      }
    } catch {
      // Ignore
    }
  }
  return pending;
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw.trim()) {
      process.stdout.write('{}');
      return;
    }
    const payload = JSON.parse(raw);
    if (payload?.continuationActive) {
      process.stdout.write('{}');
      return;
    }
    const conversationId = payload?.conversationId;
    const workspacePaths = Array.isArray(payload?.workspacePaths) ? payload.workspacePaths : [];
    if (!conversationId) {
      process.stdout.write('{}');
      return;
    }
    const wsDir = findWorkstreamDir(conversationId, workspacePaths);
    if (!wsDir) {
      process.stdout.write('{}');
      return;
    }
    const unacked = listUnackedWorkers(wsDir);
    if (unacked.length > 0) {
      const summary = unacked
        .slice(0, 5)
        .map((w) => `${w.workerId} (${w.taskId}: ${w.status}${w.failureReason ? `/${w.failureReason}` : ''})`)
        .join(', ');
      process.stdout.write(JSON.stringify({
        decision: 'continue',
        reason: `Unreviewed worker completion(s): ${summary}. Review their handoff/logs, update task statuses and ledger/progress.json, and post a concise update if the user needs to know.`,
      }));
      return;
    }
    process.stdout.write('{}');
  } catch {
    process.stdout.write('{}');
  }
}

main();
