#!/usr/bin/env node
/**
 * Workspace tracker hook for agy-workstream.
 *
 * Runs on SessionStart and PreInvocation. Reads stdin JSON with
 * { conversationId, workspacePaths } and maintains the machine-global
 * active-context.json so the MCP server can resolve which project a
 * conversation is bound to.
 *
 * Always outputs {} and exits 0 (fail-open, fast).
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
    process.env.PLUGIN_DATA ||
    process.env.WORKSTREAM_DATA_DIR ||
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

async function main() {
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
  } catch {
    // Fail-open: never block the host.
  }
  process.stdout.write('{}');
}

main();
