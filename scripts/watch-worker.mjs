#!/usr/bin/env node
/**
 * watch-worker.mjs — Lightweight watcher for agy-workstream worker runs.
 *
 * Polls <workspace>/.workstream/runs/<workerId>/meta.json until the worker
 * reaches a terminal status, then prints a structured summary and exits.
 * Intended to be launched by the Orchestrator as an AGY native background
 * task (`run_command` with WaitMsBeforeAsync) so the main chat stays clean
 * and notifications work even when the sidebar is closed.
 *
 * Usage:
 *   node scripts/watch-worker.mjs <workerId> [--workspace <root>]
 *     [--interval-ms 1500] [--timeout-sec 900]
 *
 * Exit codes:
 *   0  terminal status reached (completed / failed / interrupted)
 *   1  meta.json not found (unknown workerId / wrong --workspace)
 *   2  timed out while the worker was still running
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'interrupted']);
// Grace window for meta.json to appear after the watcher starts. spawn_worker
// writes meta.json synchronously before returning, so anything longer than a
// few seconds almost certainly means a bad workerId or workspace.
const META_GRACE_MS = 10_000;

function parseArgs(argv) {
  const args = { workerId: null, workspace: process.cwd(), intervalMs: 1500, timeoutSec: 900, help: false };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--workspace') {
      args.workspace = argv[++i];
    } else if (a === '--interval-ms') {
      args.intervalMs = Number(argv[++i]);
    } else if (a === '--timeout-sec') {
      args.timeoutSec = Number(argv[++i]);
    } else if (a === '--help' || a === '-h') {
      args.help = true;
    } else if (!a.startsWith('-')) {
      positional.push(a);
    }
  }
  args.workerId = positional[0] || null;
  return args;
}

function printUsage() {
  process.stderr.write(
    'Usage: node scripts/watch-worker.mjs <workerId> [--workspace <root>] [--interval-ms 1500] [--timeout-sec 900]\n'
  );
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function field(value, fallback = 'n/a') {
  if (value === null || value === undefined || value === '') return fallback;
  return String(value);
}

function emitSummary(meta, workerId, exitCode, handoffsDir) {
  // Prefer explicit meta.handoffPath, then the conventional handoffs dir file.
  const conventional = path.join(handoffsDir, `${workerId}.json`);
  const effectiveHandoffPath =
    (meta && typeof meta.handoffPath === 'string' && meta.handoffPath) || conventional;
  const record = readJsonSafe(effectiveHandoffPath);
  const payload =
    record && record.handoff && typeof record.handoff === 'object' ? record.handoff : null;
  const handoffExists = effectiveHandoffPath && fs.existsSync(effectiveHandoffPath);

  const lines = [
    `WORKER_ID=${field(meta && meta.workerId, workerId)}`,
    `TASK_ID=${field(meta && meta.taskId)}`,
    `STATUS=${field(meta && meta.status, 'timeout')}`,
    `FAILURE_REASON=${field(meta && meta.failureReason)}`,
    `PROVIDER=${field(meta && meta.provider)}`,
    `MODEL=${field(meta && meta.model)}`,
    `BRANCH=${field(meta && meta.branchName)}`,
    `SALIENT_SUMMARY=${field(payload && payload.salientSummary, meta && meta.latestActivity)}`,
    `HANDOFF_PATH=${handoffExists ? effectiveHandoffPath : 'none'}`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
  process.exit(exitCode);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    process.exit(0);
  }
  if (!args.workerId) {
    printUsage();
    process.exit(1);
  }

  const intervalMs = Number.isFinite(args.intervalMs) && args.intervalMs > 0 ? args.intervalMs : 1500;
  const timeoutMs =
    Number.isFinite(args.timeoutSec) && args.timeoutSec > 0 ? args.timeoutSec * 1000 : 900 * 1000;

  const workspaceRoot = path.resolve(args.workspace);
  const metaPath = path.join(workspaceRoot, '.workstream', 'runs', args.workerId, 'meta.json');
  const handoffsDir = path.join(workspaceRoot, '.workstream', 'handoffs');

  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const metaDeadline = startedAt + Math.min(META_GRACE_MS, timeoutMs);
  let meta = null;

  const poll = () => {
    const now = Date.now();

    if (!meta) {
      const candidate = readJsonSafe(metaPath);
      if (candidate) {
        meta = candidate;
      } else if (now >= metaDeadline) {
        process.stderr.write(
          `watch-worker: meta.json not found for ${args.workerId} at ${metaPath}\n`
        );
        process.exit(1);
      }
    } else {
      // Re-read each poll so terminal transitions are observed promptly.
      meta = readJsonSafe(metaPath) || meta;
      if (TERMINAL_STATUSES.has(meta.status)) {
        emitSummary(meta, args.workerId, 0, handoffsDir);
        return;
      }
      if (now >= deadline) {
        emitSummary(meta, args.workerId, 2, handoffsDir);
        return;
      }
    }

    setTimeout(poll, intervalMs);
  };

  poll();
}

main();
