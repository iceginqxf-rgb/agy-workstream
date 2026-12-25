import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DetectedCliInfo, WorkerProvider } from '../types.js';
import type { ParsedCliEvent, WorkerCliAdapter, WorkerCommandSpec, WorkerStartParams } from './types.js';

const SEARCH_DIRS = [
  path.join(os.homedir(), '.local', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  path.join(os.homedir(), '.amp', 'bin'),
  path.join(os.homedir(), '.npm-global', 'bin'),
  ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
];

export function resolveBinary(name: string | null): string | null {
  if (!name) return null;
  const seen = new Set<string>();
  for (const dir of SEARCH_DIRS) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const st = fs.statSync(candidate);
      if (st.isFile() || st.isSymbolicLink()) return candidate;
    } catch {
      // Not here
    }
  }
  return null;
}

function makeDetect(adapter: WorkerCliAdapter): DetectedCliInfo {
  const foundPath = adapter.provider === 'antigravity' ? 'builtin' : resolveBinary(adapter.binary);
  return {
    provider: adapter.provider,
    label: adapter.label,
    binary: adapter.binary,
    available: adapter.provider === 'antigravity' ? true : Boolean(foundPath),
    path: foundPath,
    suggestedModels: adapter.suggestedModels,
    supportsResume: adapter.supportsResume,
    supportsOutputSchema: adapter.supportsOutputSchema,
    notes: adapter.notes,
  };
}

function safeJsonParse(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function buildWorkerBrief(params: {
  workerId: string;
  taskId: string;
  prompt: string;
  sharedDir: string;
  handoffOutputPath: string;
}): string {
  return [
    `# Workstream Task Assignment (${params.taskId})`,
    `Worker ID: ${params.workerId}`,
    `Shared Folder: ${params.sharedDir}`,
    '',
    '## Task Brief',
    params.prompt,
    '',
    '## Mandatory Rules',
    '1. Stay focused strictly on this deliverable. Save cross-agent findings or artifacts in the Shared Folder above.',
    '2. Run concrete checks/tests covering your change and capture exact command outputs and exit codes.',
    '3. Before exiting, produce a valid structured Handoff JSON object with fields:',
    '   - successState ("success" | "partial" | "failure")',
    '   - returnToOrchestrator (boolean)',
    '   - handoff.whatWasImplemented (at least 50 chars)',
    '   - handoff.whatWasLeftUndone (empty string when complete)',
    '   - handoff.verification.commandsRun ([{ command, exitCode, observation }])',
    '   - handoff.discoveredIssues ([{ severity: "blocking"|"non_blocking"|"suggestion", description, suggestedFix? }])',
    '   - handoff.salientSummary (1-4 concise sentences)',
    `4. Write the handoff JSON directly to: ${params.handoffOutputPath} AND return the JSON as your final response.`,
  ].join('\n');
}

const codexAdapter: WorkerCliAdapter = {
  provider: 'codex',
  label: 'Codex CLI',
  binary: 'codex',
  suggestedModels: ['gpt-5-codex', 'gpt-5', 'o3', 'o4-mini'],
  supportsResume: true,
  supportsOutputSchema: true,
  notes: 'Uses codex exec --json with --output-schema for strict structured handoffs.',
  detect() { return makeDetect(this); },
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec {
    const cmd = resolveBinary('codex') || 'codex';
    const brief = buildWorkerBrief(params);
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        'exec',
        '--json',
        '-m',
        params.model,
        '-c',
        `model_reasoning_effort=${params.reasoningEffort}`,
        '--output-schema',
        params.handoffSchemaPath,
        '-o',
        params.lastMessagePath,
        '-C',
        params.worktreePath,
        '-s',
        'workspace-write',
        brief,
      ],
    };
  },
  buildResumeCommand(params: WorkerStartParams, sessionId: string, message: string): WorkerCommandSpec {
    const cmd = resolveBinary('codex') || 'codex';
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        'exec',
        'resume',
        sessionId,
        '--json',
        '-m',
        params.model,
        '-c',
        `model_reasoning_effort=${params.reasoningEffort}`,
        '-o',
        params.lastMessagePath,
        message,
      ],
    };
  },
  parseEventLine(line: string): ParsedCliEvent {
    const obj = safeJsonParse(line);
    if (!obj) return { activity: line.trim().slice(0, 180) || undefined };
    const sessionId =
      (typeof obj.thread_id === 'string' && obj.thread_id) ||
      (typeof obj.session_id === 'string' && obj.session_id) ||
      undefined;
    const type = typeof obj.type === 'string' ? obj.type : '';
    const item = obj.item as Record<string, unknown> | undefined;
    if (type === 'item.completed' && item) {
      if (typeof item.text === 'string') {
        return {
          sessionId,
          textChunk: item.text,
          activity: item.text.slice(0, 140),
          candidateHandoffJson: item.text.includes('"whatWasImplemented"') ? item.text : undefined,
        };
      }
      if (typeof item.command === 'string') {
        return { sessionId, activity: `cmd: ${item.command}` };
      }
    }
    if (type === 'error' || obj.error) {
      return {
        sessionId,
        isError: true,
        errorMessage: String(obj.message || obj.error || 'Codex error'),
      };
    }
    return { sessionId, activity: type ? `event: ${type}` : undefined };
  },
};

const droidAdapter: WorkerCliAdapter = {
  provider: 'droid',
  label: 'Factory Droid CLI',
  binary: 'droid',
  suggestedModels: ['claude-opus-5-5', 'claude-sonnet-4-5', 'gpt-5-codex', 'deepseek-reasoner'],
  supportsResume: true,
  supportsOutputSchema: false,
  notes: 'Uses droid exec -o stream-json with -r reasoning effort and -s session resume.',
  detect() { return makeDetect(this); },
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec {
    const cmd = resolveBinary('droid') || 'droid';
    const brief = buildWorkerBrief(params);
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        'exec',
        '-o',
        'stream-json',
        '-m',
        params.model,
        '-r',
        params.reasoningEffort,
        '--auto',
        'high',
        '--cwd',
        params.worktreePath,
        brief,
      ],
    };
  },
  buildResumeCommand(params: WorkerStartParams, sessionId: string, message: string): WorkerCommandSpec {
    const cmd = resolveBinary('droid') || 'droid';
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        'exec',
        '-o',
        'stream-json',
        '-s',
        sessionId,
        '-m',
        params.model,
        '-r',
        params.reasoningEffort,
        '--auto',
        'high',
        '--cwd',
        params.worktreePath,
        message,
      ],
    };
  },
  parseEventLine(line: string): ParsedCliEvent {
    const obj = safeJsonParse(line);
    if (!obj) return { activity: line.trim().slice(0, 180) || undefined };
    const sessionId =
      (typeof obj.session_id === 'string' && obj.session_id) ||
      (typeof obj.sessionId === 'string' && obj.sessionId) ||
      undefined;
    const text =
      (typeof obj.text === 'string' && obj.text) ||
      (typeof obj.result === 'string' && obj.result) ||
      (typeof obj.message === 'string' && obj.message) ||
      undefined;
    return {
      sessionId,
      textChunk: text,
      activity: text ? text.slice(0, 140) : typeof obj.type === 'string' ? `event: ${obj.type}` : undefined,
      isError: obj.type === 'error' || Boolean(obj.error),
      errorMessage: obj.error ? String(obj.error) : undefined,
      candidateHandoffJson: text && text.includes('"whatWasImplemented"') ? text : undefined,
    };
  },
};

const piAdapter: WorkerCliAdapter = {
  provider: 'pi',
  label: 'Pi CLI',
  binary: 'pi',
  suggestedModels: ['deepseek/deepseek-reasoner', 'deepseek/deepseek-chat', 'openai/gpt-5-codex', 'anthropic/claude-sonnet-4'],
  supportsResume: true,
  supportsOutputSchema: false,
  notes: 'Headless adapter for pi coding agent (--model, --thinking, --print, --session).',
  detect() { return makeDetect(this); },
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec {
    const cmd = resolveBinary('pi') || 'pi';
    const brief = buildWorkerBrief(params);
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        '--model',
        params.model,
        '--thinking',
        params.reasoningEffort,
        '--print',
        brief,
      ],
    };
  },
  buildResumeCommand(params: WorkerStartParams, sessionId: string, message: string): WorkerCommandSpec {
    const cmd = resolveBinary('pi') || 'pi';
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        '--session',
        sessionId,
        '--model',
        params.model,
        '--thinking',
        params.reasoningEffort,
        '--print',
        message,
      ],
    };
  },
  parseEventLine(line: string): ParsedCliEvent {
    const obj = safeJsonParse(line);
    if (obj) {
      const sessionId = typeof obj.sessionId === 'string' ? obj.sessionId : undefined;
      const text = typeof obj.text === 'string' ? obj.text : undefined;
      return {
        sessionId,
        textChunk: text,
        activity: text ? text.slice(0, 140) : undefined,
        candidateHandoffJson: text && text.includes('"whatWasImplemented"') ? text : undefined,
      };
    }
    return {
      textChunk: line,
      activity: line.trim().slice(0, 140) || undefined,
      candidateHandoffJson: line.includes('"whatWasImplemented"') ? line : undefined,
    };
  },
};

const claudeAdapter: WorkerCliAdapter = {
  provider: 'claude',
  label: 'Claude Code CLI',
  binary: 'claude',
  suggestedModels: ['sonnet', 'opus', 'haiku'],
  supportsResume: true,
  supportsOutputSchema: false,
  notes: 'Uses claude -p --output-format stream-json with --resume support.',
  detect() { return makeDetect(this); },
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec {
    const cmd = resolveBinary('claude') || 'claude';
    const brief = buildWorkerBrief(params);
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        '-p',
        '--output-format',
        'stream-json',
        '--model',
        params.model,
        brief,
      ],
    };
  },
  buildResumeCommand(params: WorkerStartParams, sessionId: string, message: string): WorkerCommandSpec {
    const cmd = resolveBinary('claude') || 'claude';
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        '-p',
        '--output-format',
        'stream-json',
        '--resume',
        sessionId,
        '--model',
        params.model,
        message,
      ],
    };
  },
  parseEventLine(line: string): ParsedCliEvent {
    const obj = safeJsonParse(line);
    if (!obj) return { activity: line.trim().slice(0, 140) || undefined };
    const sessionId = typeof obj.session_id === 'string' ? obj.session_id : undefined;
    const result = typeof obj.result === 'string' ? obj.result : undefined;
    return {
      sessionId,
      textChunk: result,
      activity: result ? result.slice(0, 140) : typeof obj.type === 'string' ? `event: ${obj.type}` : undefined,
      isError: obj.is_error === true || obj.type === 'error',
      errorMessage: obj.is_error ? String(obj.result || 'Claude error') : undefined,
      candidateHandoffJson: result && result.includes('"whatWasImplemented"') ? result : undefined,
    };
  },
};

const antigravityAdapter: WorkerCliAdapter = {
  provider: 'antigravity',
  label: 'Antigravity Subagent',
  binary: null,
  suggestedModels: ['inherit', 'flash', 'pro'],
  supportsResume: true,
  supportsOutputSchema: false,
  notes: 'Native fallback: returns a prepared brief for invoke_subagent inside Antigravity.',
  detect() { return makeDetect(this); },
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec {
    return { command: '', args: [], cwd: params.worktreePath };
  },
  buildResumeCommand(params: WorkerStartParams): WorkerCommandSpec {
    return { command: '', args: [], cwd: params.worktreePath };
  },
  parseEventLine(line: string): ParsedCliEvent {
    return { activity: line.trim().slice(0, 140) || undefined };
  },
};

export const WORKER_ADAPTERS: Record<WorkerProvider, WorkerCliAdapter> = {
  codex: codexAdapter,
  droid: droidAdapter,
  pi: piAdapter,
  claude: claudeAdapter,
  antigravity: antigravityAdapter,
};

export function detectAllClis(): DetectedCliInfo[] {
  return Object.values(WORKER_ADAPTERS).map((a) => a.detect());
}
