import fs from 'node:fs';
import path from 'node:path';
import type {
  ProducedFileRef,
  TranscriptAction,
  TranscriptActionKind,
  TranscriptEntry,
  TranscriptRound,
  WorkerTranscript,
} from '../types.js';

function classifyTool(toolName: string): TranscriptActionKind {
  const n = toolName.toLowerCase();
  if (n === 'create' || n === 'write_file' || n === 'write') return 'create';
  if (n === 'edit' || n === 'edit_file' || n === 'applypatch' || n === 'multiedit') return 'edit';
  if (n === 'execute' || n === 'run_command' || n === 'bash' || n === 'shell') return 'command';
  if (n === 'read' || n === 'read_file' || n === 'view_file') return 'read';
  if (n === 'grep' || n === 'glob' || n === 'search' || n === 'ls') return 'search';
  return 'other';
}

function summarizeActionGroup(actions: TranscriptAction[]): {
  summary: string;
  counts: { created: number; edited: number; commands: number; other: number };
} {
  let created = 0;
  let edited = 0;
  let commands = 0;
  let other = 0;
  for (const a of actions) {
    if (a.kind === 'create') created += 1;
    else if (a.kind === 'edit') edited += 1;
    else if (a.kind === 'command') commands += 1;
    else other += 1;
  }
  const parts: string[] = [];
  if (created > 0) parts.push(`Created ${created} file${created === 1 ? '' : 's'}`);
  if (edited > 0) parts.push(`made ${edited} edit${edited === 1 ? '' : 's'}`);
  if (commands > 0) parts.push(`ran ${commands} command${commands === 1 ? '' : 's'}`);
  if (other > 0) parts.push(`performed ${other} other action${other === 1 ? '' : 's'}`);

  let summary = '';
  if (parts.length === 1) {
    summary = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  } else if (parts.length === 2) {
    summary = `${parts[0].charAt(0).toUpperCase() + parts[0].slice(1)} and ${parts[1]}`;
  } else if (parts.length > 2) {
    summary = `${parts[0].charAt(0).toUpperCase() + parts[0].slice(1)}, ${parts
      .slice(1, -1)
      .join(', ')}, and ${parts[parts.length - 1]}`;
  } else {
    summary = `Performed ${actions.length} action${actions.length === 1 ? '' : 's'}`;
  }
  return { summary, counts: { created, edited, commands, other } };
}

function extractFilePathFromParams(params: Record<string, unknown> | undefined): string | null {
  if (!params) return null;
  for (const key of ['file_path', 'filePath', 'path', 'Path', 'target_file', 'filename']) {
    const val = params[key];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  }
  return null;
}

function buildActionDetail(
  kind: TranscriptActionKind,
  toolName: string,
  params: Record<string, unknown> | undefined
): { label: string; detail?: string } {
  if (!params) return { label: toolName };
  if (kind === 'command') {
    const cmd = params.command || params.CommandLine || params.cmd;
    if (typeof cmd === 'string') {
      const clean = cmd.replace(/\s+/g, ' ').trim();
      return { label: toolName, detail: clean.slice(0, 180) };
    }
  }
  const fp = extractFilePathFromParams(params);
  if (fp) return { label: toolName, detail: path.basename(fp) };
  if (typeof params.pattern === 'string') return { label: toolName, detail: params.pattern };
  if (typeof params.query === 'string') return { label: toolName, detail: params.query };
  return { label: toolName };
}

function safeJson(raw: string): Record<string, unknown> | null {
  const t = raw.trim();
  if (!t.startsWith('{') || !t.endsWith('}')) return null;
  try {
    return JSON.parse(t) as Record<string, unknown>;
  } catch {
    return null;
  }
}

interface RoundBuilder {
  index: number;
  prompt: { kind: 'orchestrator' | 'user'; text: string; ts?: string };
  actions: TranscriptAction[];
  intermediateNotes: string[];
  assistantMessages: string[]; // all assistant texts in order; last one is receipt.finalText
  lastAssistantText: string;
  producedFilePaths: Set<string>; // absPath keys for dedupe
  durationMs?: number;
}

function createRound(
  index: number,
  kind: 'orchestrator' | 'user',
  text: string,
  ts?: string
): RoundBuilder {
  return {
    index,
    prompt: { kind, text, ts },
    actions: [],
    intermediateNotes: [],
    assistantMessages: [],
    lastAssistantText: '',
    producedFilePaths: new Set(),
  };
}

function finalizeRound(
  rb: RoundBuilder,
  fileMap: Map<string, ProducedFileRef>
): TranscriptRound {
  const counts = { created: 0, edited: 0, commands: 0, other: 0 };
  for (const a of rb.actions) {
    if (a.kind === 'create') counts.created += 1;
    else if (a.kind === 'edit') counts.edited += 1;
    else if (a.kind === 'command') counts.commands += 1;
    else counts.other += 1;
  }

  // Build crisp summary: e.g. "Made 2 edits · ran 8 commands · 65s"
  const parts: string[] = [];
  if (counts.created > 0) parts.push(`created ${counts.created} file${counts.created === 1 ? '' : 's'}`);
  if (counts.edited > 0) parts.push(`made ${counts.edited} edit${counts.edited === 1 ? '' : 's'}`);
  if (counts.commands > 0) parts.push(`ran ${counts.commands} command${counts.commands === 1 ? '' : 's'}`);
  if (counts.other > 0) parts.push(`performed ${counts.other} other action${counts.other === 1 ? '' : 's'}`);

  let summary = '';
  if (parts.length === 0) {
    summary = 'No tool actions';
  } else if (parts.length === 1) {
    summary = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  } else if (parts.length === 2) {
    summary = `${parts[0].charAt(0).toUpperCase() + parts[0].slice(1)} · ${parts[1]}`;
  } else {
    summary = `${parts[0].charAt(0).toUpperCase() + parts[0].slice(1)} · ${parts.slice(1).join(' · ')}`;
  }

  if (rb.durationMs != null) {
    const secs = Math.round(rb.durationMs / 1000);
    summary += ` · ${secs}s`;
  }

  // Only the LAST assistant message is the receipt; earlier ones are intermediate notes
  const finalText = rb.assistantMessages.length > 0
    ? rb.assistantMessages[rb.assistantMessages.length - 1]
    : null;
  const intermediateNotes = rb.assistantMessages.slice(0, -1);

  // Collect produced files that were touched during this round
  const producedFiles: ProducedFileRef[] = [];
  for (const absPath of rb.producedFilePaths) {
    const ref = fileMap.get(absPath);
    if (ref) producedFiles.push(ref);
  }

  return {
    index: rb.index,
    prompt: rb.prompt,
    execution: {
      summary,
      counts,
      actions: rb.actions,
      intermediateNotes,
      durationMs: rb.durationMs,
    },
    receipt: {
      finalText,
      producedFiles,
    },
  };
}

export function parseWorkerTranscript(
  workerId: string,
  eventsPath: string,
  worktreePath?: string | null,
  fallbackWorkspaceRoot?: string | null
): WorkerTranscript {
  const entries: TranscriptEntry[] = [];
  const rounds: TranscriptRound[] = [];
  const fileMap = new Map<string, ProducedFileRef>();
  const actionById = new Map<string, TranscriptAction>();
  const metrics: WorkerTranscript['metrics'] = {};
  let eventCount = 0;

  let pendingActions: TranscriptAction[] = [];
  let seenBrief = false;
  let lastAssistantText = '';

  // Round state — use a ref object so TS doesn't narrow `current` to `null`
  const roundState: { current: RoundBuilder | null } = { current: null };
  let roundIndex = 0;

  const flushActions = () => {
    if (pendingActions.length === 0) return;
    const { summary, counts } = summarizeActionGroup(pendingActions);
    entries.push({
      type: 'action_group',
      summary,
      counts,
      actions: pendingActions,
      ts: pendingActions[0].ts,
    });
    if (roundState.current) {
      roundState.current.actions.push(...pendingActions);
    }
    pendingActions = [];
  };

  const startNewRound = (kind: 'orchestrator' | 'user', text: string, ts?: string) => {
    if (roundState.current) {
      rounds.push(finalizeRound(roundState.current, fileMap));
    }
    roundIndex += 1;
    roundState.current = createRound(roundIndex, kind, text, ts);
  };

  const recordProducedFile = (rawPath: string, kind: 'created' | 'edited') => {
    if (!rawPath) return;
    // Skip internal handoff JSON writes from produced code/doc cards
    if (rawPath.includes('/.workstream/handoffs/') || rawPath.includes('handoff-schema.json')) {
      return;
    }
    const baseRoot = worktreePath || fallbackWorkspaceRoot || '';
    const absPath = path.isAbsolute(rawPath)
      ? path.resolve(rawPath)
      : path.resolve(baseRoot || process.cwd(), rawPath);
    const relativePath =
      baseRoot && absPath.startsWith(path.resolve(baseRoot) + path.sep)
        ? path.relative(path.resolve(baseRoot), absPath)
        : rawPath;
    const existing = fileMap.get(absPath);
    if (!existing || (existing.kind === 'edited' && kind === 'created')) {
      const ext = path.extname(absPath).replace(/^\./, '').toLowerCase() || 'file';
      fileMap.set(absPath, {
        name: path.basename(absPath),
        relativePath,
        absPath,
        kind,
        ext,
      });
    }
    // Track which round produced this file
    if (roundState.current) {
      roundState.current.producedFilePaths.add(absPath);
    }
  };

  if (!fs.existsSync(eventsPath)) {
    return { workerId, entries, rounds, producedFiles: [], metrics, eventCount: 0 };
  }

  const lines = fs
    .readFileSync(eventsPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  for (let i = 0; i < lines.length; i++) {
    const outer = safeJson(lines[i]);
    if (!outer) continue;
    eventCount += 1;
    const outerTs = typeof outer.ts === 'string' ? outer.ts : undefined;

    if (outer.type === 'user_followup' && typeof outer.text === 'string') {
      flushActions();
      lastAssistantText = '';
      entries.push({ type: 'user_followup', text: outer.text, ts: outerTs });
      startNewRound('user', outer.text, outerTs);
      continue;
    }

    if (outer.type === 'error' && typeof outer.message === 'string') {
      flushActions();
      entries.push({ type: 'error', text: outer.message, ts: outerTs });
      continue;
    }

    const raw = typeof outer.raw === 'string' ? outer.raw : null;
    if (!raw) continue;
    const ev = safeJson(raw);
    if (!ev) continue;

    const evType = typeof ev.type === 'string' ? ev.type : '';
    const evTs =
      typeof ev.timestamp === 'number'
        ? new Date(ev.timestamp).toISOString()
        : outerTs;

    // === Droid / generic stream-json ===
    if (evType === 'message') {
      const role = typeof ev.role === 'string' ? ev.role : '';
      const text = typeof ev.text === 'string' ? ev.text.trim() : '';
      if (!text) continue;
      if (role === 'user') {
        flushActions();
        if (!seenBrief) {
          seenBrief = true;
          entries.push({ type: 'orchestrator_brief', text, ts: evTs });
          startNewRound('orchestrator', text, evTs);
        } else {
          // Avoid duplicating a user_followup marker we already logged
          const prev = entries[entries.length - 1];
          if (!(prev && prev.type === 'user_followup' && prev.text.trim() === text)) {
            entries.push({ type: 'user_followup', text, ts: evTs });
            startNewRound('user', text, evTs);
          }
        }
      } else if (role === 'assistant') {
        flushActions();
        lastAssistantText = text;
        entries.push({ type: 'assistant_message', text, ts: evTs });
        if (roundState.current) {
          roundState.current.assistantMessages.push(text);
          roundState.current.lastAssistantText = text;
        }
      }
      continue;
    }

    if (evType === 'tool_call') {
      const toolName =
        typeof ev.toolName === 'string'
          ? ev.toolName
          : typeof ev.toolId === 'string'
            ? ev.toolId
            : 'Tool';
      const params =
        ev.parameters && typeof ev.parameters === 'object'
          ? (ev.parameters as Record<string, unknown>)
          : undefined;
      const kind = classifyTool(toolName);
      const { label, detail } = buildActionDetail(kind, toolName, params);
      const id = typeof ev.id === 'string' ? ev.id : `act_${i}`;
      const action: TranscriptAction = { id, kind, toolName, label, detail, ts: evTs };
      pendingActions.push(action);
      actionById.set(id, action);

      if (kind === 'create' || kind === 'edit') {
        const fp = extractFilePathFromParams(params);
        if (fp) recordProducedFile(fp, kind === 'create' ? 'created' : 'edited');
      }
      continue;
    }

    if (evType === 'tool_result') {
      const id = typeof ev.id === 'string' ? ev.id : '';
      const action = actionById.get(id);
      if (action) {
        if (ev.isError === true) action.isError = true;
        if (typeof ev.value === 'string' && ev.value.trim()) {
          action.outputPreview = ev.value.trim().slice(0, 600);
        }
      }
      continue;
    }

    if (evType === 'completion') {
      flushActions();
      if (typeof ev.durationMs === 'number') metrics.durationMs = ev.durationMs;
      if (typeof ev.numTurns === 'number') metrics.numTurns = ev.numTurns;
      if (ev.usage && typeof ev.usage === 'object') {
        const u = ev.usage as Record<string, unknown>;
        if (typeof u.input_tokens === 'number') metrics.inputTokens = u.input_tokens;
        if (typeof u.output_tokens === 'number') metrics.outputTokens = u.output_tokens;
      }
      // Attach durationMs to the last round
      if (typeof ev.durationMs === 'number' && roundState.current) {
        roundState.current.durationMs = ev.durationMs;
      }
      const finalText = typeof ev.finalText === 'string' ? ev.finalText.trim() : '';
      if (finalText && finalText !== lastAssistantText) {
        lastAssistantText = finalText;
        entries.push({ type: 'assistant_message', text: finalText, ts: evTs });
        if (roundState.current) {
          roundState.current.assistantMessages.push(finalText);
          roundState.current.lastAssistantText = finalText;
        }
      }
      continue;
    }

    // === Codex JSONL events ===
    if (evType === 'item.completed' && ev.item && typeof ev.item === 'object') {
      const item = ev.item as Record<string, unknown>;
      if (typeof item.command === 'string') {
        pendingActions.push({
          id: typeof item.id === 'string' ? item.id : `cx_${i}`,
          kind: 'command',
          toolName: 'Execute',
          label: 'Execute',
          detail: item.command.slice(0, 180),
          outputPreview:
            typeof item.aggregated_output === 'string'
              ? item.aggregated_output.slice(0, 600)
              : undefined,
          ts: evTs,
        });
      } else if (typeof item.text === 'string' && item.text.trim()) {
        flushActions();
        const text = item.text.trim();
        lastAssistantText = text;
        entries.push({ type: 'assistant_message', text, ts: evTs });
        if (roundState.current) {
          roundState.current.assistantMessages.push(text);
          roundState.current.lastAssistantText = text;
        }
      }
      continue;
    }

    // === Claude stream-json result ===
    if (evType === 'result' && typeof ev.result === 'string' && ev.result.trim()) {
      flushActions();
      const text = ev.result.trim();
      lastAssistantText = text;
      entries.push({
        type: ev.is_error === true ? 'error' : 'assistant_message',
        text,
        ts: evTs,
      });
      if (roundState.current && ev.is_error !== true) {
        roundState.current.assistantMessages.push(text);
        roundState.current.lastAssistantText = text;
      }
      continue;
    }

    if (evType === 'error' || ev.error) {
      flushActions();
      entries.push({
        type: 'error',
        text: String(ev.message || ev.error || 'Worker error'),
        ts: evTs,
      });
    }
  }

  flushActions();
  if (roundState.current) {
    rounds.push(finalizeRound(roundState.current, fileMap));
  }

  return {
    workerId,
    entries,
    rounds,
    producedFiles: [...fileMap.values()],
    metrics,
    eventCount,
  };
}
