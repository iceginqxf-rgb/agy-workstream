#!/usr/bin/env node
/**
 * PreToolUse lifecycle hook for agy-workstream.
 *
 * Enforces "Orchestrator delegates, never directly edits workspace source code"
 * ONLY for conversations registered as an active Workstream orchestrator.
 * Fails open ({}) immediately for all other conversations or on any error.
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

function findActiveWorkstream(conversationId, workspacePaths = []) {
  const candidates = [];
  for (const ws of workspacePaths) {
    if (typeof ws === 'string' && ws.length > 0) {
      candidates.push(path.join(ws, '.workstream', 'state.json'));
    }
  }
  const pluginData = process.env.PLUGIN_DATA || process.env.WORKSTREAM_DATA_DIR;
  if (pluginData) {
    const registryPath = path.join(pluginData, 'active-orchestrators.json');
    if (fs.existsSync(registryPath)) {
      try {
        const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
        if (reg && reg[conversationId]) {
          candidates.push(path.join(reg[conversationId], 'state.json'));
        }
      } catch {
        // Ignore malformed registry
      }
    }
  }
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (state && state.active && state.orchestratorConversationId === conversationId) {
        return { state, stateFile: file, workstreamDir: path.dirname(file) };
      }
    } catch {
      // Ignore malformed state
    }
  }
  return null;
}

function isAllowedOrchestratorWrite(targetPath, workstreamDir, workspacePaths = []) {
  if (!targetPath || typeof targetPath !== 'string') return true;
  const resolved = path.resolve(targetPath);
  // Allow writing inside .workstream/ (plan.md, shared/, ledger/, docs)
  if (resolved === workstreamDir || resolved.startsWith(workstreamDir + path.sep)) {
    return true;
  }
  // Allow writing outside workspace roots (e.g. artifacts directory)
  const inWorkspace = workspacePaths.some((ws) => {
    const root = path.resolve(ws);
    return resolved === root || resolved.startsWith(root + path.sep);
  });
  if (!inWorkspace) return true;
  return false;
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw.trim()) {
      process.stdout.write('{}');
      return;
    }
    const payload = JSON.parse(raw);
    const conversationId = payload?.conversationId;
    const toolName = payload?.toolCall?.name;
    const args = payload?.toolCall?.args || {};
    const workspacePaths = Array.isArray(payload?.workspacePaths) ? payload.workspacePaths : [];

    if (!conversationId || !toolName) {
      process.stdout.write('{}');
      return;
    }

    const active = findActiveWorkstream(conversationId, workspacePaths);
    if (!active) {
      process.stdout.write('{}');
      return;
    }

    if (toolName === 'write_file' || toolName === 'edit_file') {
      const targetPath = args.Path || args.path;
      if (!isAllowedOrchestratorWrite(targetPath, active.workstreamDir, workspacePaths)) {
        process.stdout.write(JSON.stringify({
          decision: 'deny',
          reason:
            'Workstream Orchestrator rule: do not directly edit workspace source files. Create a task (create_task), update its plan.md, and delegate implementation via spawn_worker.',
        }));
        return;
      }
    }

    process.stdout.write('{}');
  } catch {
    process.stdout.write('{}');
  }
}

main();
