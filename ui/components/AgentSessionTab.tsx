import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  HandoffRecord,
  ReasoningEffort,
  TranscriptAction,
  TranscriptActionKind,
  TranscriptRound,
  TranscriptSegment,
  TranscriptWorkStep,
  WorkerRunMeta,
  WorkerTranscript,
  WorkstreamSnapshot,
} from '../types';
import { formatTimeShort, useI18n, type MessageKey } from '../i18n';
import { SelectMenu } from './Controls';
import { AgentBrandIcon, IconAlert, IconChevron, IconSend, IconStop, IconUser } from './Icons';
import { RoleChip } from './WorkerIdentity';
import { MarkdownView } from './MarkdownView';
import {
  countOperations,
  formatDuration,
  handoffRoundAt,
  processingStartedAt,
  replyState,
  roundDurationMs,
  splitReply,
  summarizeSteps,
  type ReplyState,
} from '../utils/session-view';

interface AgentSessionTabProps {
  workerId: string;
  snapshot: WorkstreamSnapshot;
  loadTranscript: (
    workerId: string
  ) => Promise<{ worker: WorkerRunMeta; handoff: HandoffRecord | null; transcript: WorkerTranscript } | null>;
  onSendMessage: (
    workerId: string,
    message: string,
    model?: string,
    reasoningEffort?: ReasoningEffort
  ) => Promise<void>;
  onInterrupt: (workerId: string) => void;
  onNotifyOrchestrator: (worker: WorkerRunMeta) => void;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
  onOpenSettings?: () => void;
  onInstallCli?: (provider: WorkerRunMeta['provider']) => void;
}

const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];
const PRODUCED_FILES_COLLAPSE_AT = 4;

function firstNonEmptyLine(text: string): string {
  const line = text
    .split('\n')
    .map((ln) => ln.trim())
    .find((ln) => ln.length > 0);
  return line || '';
}

/* ---------- Frameless disclosure row (work, summary and error rows) ---------- */

function DisclosureRow({
  icon,
  label,
  summary,
  expandable,
  expanded,
  onToggle,
  children,
}: {
  icon: React.ReactNode;
  label: React.ReactNode;
  summary?: React.ReactNode;
  expandable: boolean;
  expanded: boolean;
  onToggle: () => void;
  children?: React.ReactNode;
}) {
  const hasBody = expandable && children != null;
  return (
    <div className="ws-session-row">
      <button
        type="button"
        className="ws-session-row-head"
        onClick={() => hasBody && onToggle()}
        disabled={!hasBody}
        aria-expanded={hasBody ? expanded : undefined}
      >
        {icon && <span className="ws-session-row-icon" aria-hidden="true">{icon}</span>}
        {label ? (
          <span className="ws-session-row-label">{label}</span>
        ) : null}
        {summary != null && summary !== '' && (
          <span className="ws-session-row-summary" title={typeof summary === 'string' ? summary : undefined}>
            {summary}
          </span>
        )}
        {hasBody && (
          <span className="ws-session-row-chevron">
            <IconChevron open={expanded} />
          </span>
        )}
      </button>
      {hasBody && expanded && <div className="ws-session-row-body">{children}</div>}
    </div>
  );
}

/* ---------- Orchestrator / user messages and system lines ---------- */

const CLAMP_LINES = 5;

// Scan runs once so escaped ticks and multi-backtick spans stay literal.
function* inlineCodeSpans(line: string): Generator<[number, number]> {
  let opening = -1;
  let escapedAt = -1;
  let literalRun = 0;
  let escapedSingle = -1;
  for (const match of line.matchAll(/\\+|`+/g)) {
    const run = match[0];
    const at = match.index;
    if (run[0] === '\\') {
      escapedAt = run.length % 2 === 1 ? at + run.length : -1;
      continue;
    }
    if (at === escapedAt) {
      if (!literalRun && run.length === 1 && opening < 0) {
        escapedSingle = escapedSingle < 0 ? at : -1;
      }
      continue;
    }
    if (opening >= 0) {
      if (run.length === 1) {
        yield [opening, at];
        opening = -1;
      }
      continue;
    }
    if (run.length > 1 || literalRun) {
      if (!literalRun) literalRun = run.length;
      else if (run.length === literalRun) literalRun = 0;
      escapedSingle = -1;
      continue;
    }
    // A word with only its opening tick escaped ("\`literal` then `code`")
    // stays literal at a prose boundary. A path prefix like "./" isn't one.
    const literalCloser = escapedSingle >= 0 &&
      /^[\p{L}\p{N}_]+$/u.test(line.slice(escapedSingle + 1, at)) &&
      /^(?:\s|[，。！？、；：]|[.,!?;:]\s)/u.test(line.slice(at + 1, at + 3));
    escapedSingle = -1;
    if (!literalCloser) opening = at;
  }
}

// Prompts are literal text except for paired single backticks on one line.
// Keep fence state across paragraph breaks, including unclosed fences.
function promptParagraphs(text: string) {
  let fence = '';
  return text.split(/\r?\n(?:[ \t]*\r?\n)+/).map((paragraph) =>
    paragraph.split(/(\r?\n)/).map((line, index) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }
      const parts: React.ReactNode[] = [];
      let start = 0;
      for (const [from, to] of inlineCodeSpans(line)) {
        parts.push(line.slice(start, from));
        parts.push(<code className="ws-inline-code" key={from}>{line.slice(from + 1, to)}</code>);
        start = to + 1;
      }
      if (!start) return line;
      return <React.Fragment key={index}>{parts}{line.slice(start)}</React.Fragment>;
    })
  );
}

function PromptText({ text }: { text: string }) {
  return promptParagraphs(text).map((paragraph, i) => <p key={i}>{paragraph}</p>);
}

function ClampedText({ text }: { text: string }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  // Guess from the source text until the wrapped height can be measured.
  const [overflows, setOverflows] = useState(() => text.split('\n').length > CLAMP_LINES);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, open]);

  return (
    <>
      <div
        ref={ref}
        style={open ? undefined : { WebkitLineClamp: CLAMP_LINES }}
        className={`ws-msg-body${open ? '' : ' clamped'}${!open && overflows ? ' faded' : ''}`}
      >
        <PromptText text={text} />
      </div>
      {overflows && (
        <button type="button" className="ws-msg-toggle" onClick={() => setOpen((s) => !s)} aria-expanded={open}>
          {open ? t('session.showLess') : t('session.expand')}
        </button>
      )}
    </>
  );
}

function PromptMessage({ prompt }: { prompt: TranscriptRound['prompt'] }) {
  const { t, rawLocale } = useI18n();
  const time = prompt.ts ? formatTimeShort(prompt.ts, rawLocale) : '';

  if (prompt.kind === 'auto_retry') {
    return (
      <div className="ws-system-line">
        {t('session.autoRetry', { attempt: prompt.attempt ?? 1, limit: prompt.limit ?? 1 })}
        {time && ` · ${time}`}
      </div>
    );
  }
  if (!prompt.text) return null;

  const isUser = prompt.kind === 'user';
  return (
    <div className={`ws-msg ${isUser ? 'ws-msg-user' : 'ws-msg-orchestrator'}`}>
      <div className="ws-msg-head">
        <span className="ws-msg-icon" aria-hidden="true">
          {isUser ? <IconUser /> : <AgentBrandIcon provider="antigravity" size={14} />}
        </span>
        {isUser ? <span className="ws-msg-name">{t('session.you')}</span> : <RoleChip role="orchestrator" />}
        {time && <time className="ws-msg-time">{time}</time>}
      </div>
      {isUser ? (
        <div className="ws-msg-body"><PromptText text={prompt.text} /></div>
      ) : (
        <ClampedText text={prompt.text} />
      )}
    </div>
  );
}

/* ---------- Worker reply: chronological process + conclusion ---------- */

function actionLine(a: TranscriptAction, t: (key: MessageKey) => string): string {
  const verb =
    a.kind === 'create'
      ? t('session.created')
      : a.kind === 'edit'
        ? t('session.edited')
        : a.kind === 'command'
          ? t('session.ran')
          : a.kind === 'read'
            ? t('session.read')
            : a.kind === 'search'
              ? t('session.searched')
              : a.label;
  return a.detail ? `${verb} ${a.detail}` : `${verb} ${a.label}`;
}

function ErrorRow({
  text,
  kindKey,
}: {
  text: string;
  kindKey: 'session.status.failed' | 'session.status.interrupted' | 'session.status.error';
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const summary = firstNonEmptyLine(text);
  const expandable = text.length > 0;
  return (
    <DisclosureRow
      icon={<IconAlert />}
      label={t(kindKey)}
      summary={summary}
      expandable={expandable}
      expanded={open}
      onToggle={() => setOpen((s) => !s)}
    >
      <div className="ws-session-card ws-session-card-error">{text}</div>
    </DisclosureRow>
  );
}

const GROUP_KEYS: Record<TranscriptActionKind, MessageKey> = {
  read: 'session.group.read',
  search: 'session.group.search',
  command: 'session.group.command',
  edit: 'session.group.edit',
  create: 'session.group.create',
  other: 'session.group.other',
};

function ActivityRow({ steps }: { steps: TranscriptWorkStep[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { thinking, counts } = summarizeSteps(steps);
  const summary = [
    ...(thinking ? [t('session.group.thinking')] : []),
    ...counts.map(({ kind, count }) =>
      t((count === 1 ? `${GROUP_KEYS[kind]}_one` : GROUP_KEYS[kind]) as MessageKey, { count })
    ),
  ].join(' · ');
  const failed = steps.some((s) => s.kind === 'action' && s.action.isError);

  return (
    <DisclosureRow
      icon={failed ? <IconAlert /> : null}
      label={null}
      summary={summary}
      expandable
      expanded={open}
      onToggle={() => setOpen((s) => !s)}
    >
      <div className="ws-timeline">
        {steps.map((step, i) =>
          step.kind === 'thinking' ? (
            <div key={i} className="ws-tl-item ws-tl-thinking">
              {step.text}
            </div>
          ) : (
            <div
              key={i}
              className={`ws-tl-item ws-tl-action${step.action.isError ? ' error' : ''}`}
              title={step.action.outputPreview}
            >
              {actionLine(step.action, t)}
            </div>
          )
        )}
      </div>
    </DisclosureRow>
  );
}

function Timeline({
  segments,
  onOpenExternal,
  onJumpToTask,
}: {
  segments: TranscriptSegment[];
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  return (
    <div className="ws-process">
      {segments.map((segment, i) => {
        if (segment.kind === 'activity') return <ActivityRow key={i} steps={segment.steps} />;
        if (segment.kind === 'error') {
          return <ErrorRow key={i} text={segment.text} kindKey="session.status.error" />;
        }
        return (
          <div key={i} className="ws-commentary">
            <MarkdownView text={segment.text} onTaskClick={onJumpToTask} onLinkClick={onOpenExternal} />
          </div>
        );
      })}
    </div>
  );
}

function receiptStatusPill(handoff: HandoffRecord, t: (key: MessageKey, vars?: Record<string, string | number>) => string): { label: string; cls: string } {
  const checks = handoff.handoff.verification.commandsRun.length;
  const state = handoff.successState;
  const cls = state === 'success' ? 'ok' : state === 'partial' ? 'warn' : 'danger';
  const labelKey = state === 'success' ? 'session.receiptSuccess' : state === 'partial' ? 'session.receiptPartial' : 'session.receiptFailed';
  const label = t(labelKey);
  const checksKey = checks === 1 ? 'session.receiptChecks_one' : 'session.receiptChecks';
  return { label: t(checksKey, { label, count: checks }), cls };
}

function VerificationDetails({ handoff }: { handoff: HandoffRecord }) {
  const { verification, discoveredIssues } = handoff.handoff;
  return (
    <div className="ws-receipt-verify-body">
      {verification.commandsRun.length > 0 && (
        <div className="ws-receipt-commands">
          {verification.commandsRun.map((c, i) => (
            <div key={i} className="ws-receipt-command">
              <code className="ws-receipt-command-text">{c.command}</code>
              <span className={`ws-receipt-exit ${c.exitCode === 0 ? 'ok' : 'fail'}`}>exit {c.exitCode}</span>
              {c.observation && <div className="ws-receipt-observation">{c.observation}</div>}
            </div>
          ))}
        </div>
      )}
      {discoveredIssues.length > 0 && (
        <div className="ws-receipt-issues">
          {discoveredIssues.map((issue, i) => (
            <div key={i} className="ws-receipt-issue">
              <span
                className={`ws-badge ${issue.severity === 'blocking' ? 'danger' : issue.severity === 'suggestion' ? 'info' : 'warn'}`}
              >
                {issue.severity}
              </span>
              <span>{issue.description}</span>
              {issue.suggestedFix && <span className="ws-receipt-issue-fix">→ {issue.suggestedFix}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function WorkerReply({
  round,
  state,
  isLast,
  worker,
  handoff,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
}: {
  round: TranscriptRound;
  state: ReplyState;
  isLast: boolean;
  worker: WorkerRunMeta;
  handoff: HandoffRecord | null;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const { t } = useI18n();
  const [processOpen, setProcessOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const running = state === 'running';
  const { process, conclusion } = splitReply(round.segments, state);
  const receipt = running ? null : handoff;
  const prose = conclusion || receipt?.handoff.salientSummary || '';
  const files = running ? [] : round.producedFiles;

  if (!running && state === 'completed' && process.length === 0 && !prose && !receipt && files.length === 0) {
    return null;
  }

  const hasVerification =
    receipt != null &&
    (receipt.handoff.verification.commandsRun.length > 0 || receipt.handoff.discoveredIssues.length > 0);
  const pill = receipt ? receiptStatusPill(receipt, t) : null;
  const leftUndone = receipt && !conclusion ? receipt.handoff.whatWasLeftUndone?.trim() || '' : '';

  const durationMs = running ? null : roundDurationMs(round, state, isLast, worker, Date.now());
  const operations = countOperations(process);
  const summaryParts: string[] = [];
  if (state === 'interrupted') summaryParts.push(t('session.status.interrupted'));
  if (state === 'failed') summaryParts.push(t('session.status.failed'));
  if (durationMs != null) summaryParts.push(t('session.processed', { duration: formatDuration(durationMs) }));
  if (state === 'completed' && operations > 0) {
    summaryParts.push(
      t(operations === 1 ? 'session.operations_one' : 'session.operations', { count: operations })
    );
  }
  if (summaryParts.length === 0 && process.length > 0) summaryParts.push(t('session.processLog'));

  const errorSegment = [...process].reverse().find((s) => s.kind === 'error');
  const failureText =
    state === 'failed' && isLast && !prose
      ? (errorSegment?.kind === 'error' ? errorSegment.text : '') || worker.failureReason || ''
      : '';

  return (
    <div className="ws-reply">
      <div className="ws-reply-head">
        <span className="ws-msg-icon">
          <AgentBrandIcon provider={worker.provider} running={running} size={14} />
        </span>
        <RoleChip role={worker.role} />
        {pill && (
          <button
            type="button"
            className={`ws-badge ${pill.cls} ws-receipt-pill`}
            onClick={() => hasVerification && setVerifyOpen((s) => !s)}
            aria-expanded={hasVerification ? verifyOpen : undefined}
          >
            {pill.label}
            {hasVerification && (
              <span className="ws-receipt-pill-chevron">
                <IconChevron open={verifyOpen} />
              </span>
            )}
          </button>
        )}
      </div>
      {receipt && hasVerification && verifyOpen && <VerificationDetails handoff={receipt} />}

      {running ? (
        <Timeline segments={process} onOpenExternal={onOpenExternal} onJumpToTask={onJumpToTask} />
      ) : (
        summaryParts.length > 0 && (
          <div className="ws-reply-summary">
            <DisclosureRow
              icon={null}
              label={null}
              summary={summaryParts.join(' · ')}
              expandable={process.length > 0}
              expanded={processOpen}
              onToggle={() => setProcessOpen((s) => !s)}
            >
              <Timeline segments={process} onOpenExternal={onOpenExternal} onJumpToTask={onJumpToTask} />
            </DisclosureRow>
          </div>
        )
      )}

      {prose && (
        <div className="ws-conclusion">
          <MarkdownView text={prose} onTaskClick={onJumpToTask} onLinkClick={onOpenExternal} />
        </div>
      )}
      {leftUndone && (
        <div className="ws-receipt-undone">
          <span className="ws-receipt-undone-label">{t('session.leftUndone')}</span>
          <div className="ws-receipt-undone-text"><PromptText text={leftUndone} /></div>
        </div>
      )}
      {failureText && <ErrorRow text={failureText} kindKey="session.status.failed" />}
      {files.length > 0 && <ProducedFiles files={files} onOpenFile={onOpenFile} />}
    </div>
  );
}

export function SessionConversation({
  rounds,
  worker,
  handoff,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
}: {
  rounds: TranscriptRound[];
  worker: WorkerRunMeta;
  handoff: HandoffRecord | null;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const handoffAt = handoffRoundAt(rounds, handoff);
  return (
    <div className="ws-flow">
      {rounds.map((round, i) => {
        const isLast = i === rounds.length - 1;
        return (
          <div className="ws-round" key={round.index}>
            <PromptMessage prompt={round.prompt} />
            <WorkerReply
              round={round}
              state={replyState(round, isLast, worker.status)}
              isLast={isLast}
              worker={worker}
              handoff={i === handoffAt ? handoff : null}
              onOpenFile={onOpenFile}
              onOpenExternal={onOpenExternal}
              onJumpToTask={onJumpToTask}
            />
          </div>
        );
      })}
    </div>
  );
}

function ProcessingPill({ since }: { since: string }) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const elapsed = now - Date.parse(since);
  return (
    <div className="ws-processing" role="status">
      <span className="ws-processing-pill">
        <span className="ws-processing-dot" aria-hidden="true" />
        {t('session.processing', { duration: formatDuration(Number.isFinite(elapsed) ? elapsed : 0) })}
      </span>
    </div>
  );
}

function CliMissingCallout({
  worker,
  cliInfo,
  onOpenSettings,
  onInstallCli,
}: {
  worker: WorkerRunMeta;
  cliInfo?: { label: string; provider: WorkerRunMeta['provider']; installCommand?: string | null };
  onOpenSettings?: () => void;
  onInstallCli?: (provider: WorkerRunMeta['provider']) => void;
}) {
  const { t } = useI18n();
  const label = cliInfo?.label || worker.provider;
  const installable = Boolean(cliInfo?.installCommand) && worker.provider !== 'antigravity';
  return (
    <div className="ws-cli-missing-card">
      <div className="ws-cli-missing-title">{t('session.cliMissingTitle', { cli: label })}</div>
      <div className="ws-cli-missing-body">
        {t('session.cliMissingBody', { cli: label })}
      </div>
      <div className="ws-cli-missing-actions">
        {installable && onInstallCli && (
          <button
            type="button"
            className="ws-btn ws-btn-sm primary"
            onClick={() => onInstallCli(worker.provider)}
          >
            {t('session.installCli', { cli: label })}
          </button>
        )}
        {onOpenSettings && (
          <button type="button" className="ws-btn ws-btn-sm" onClick={onOpenSettings}>
            {t('session.openSettings')}
          </button>
        )}
      </div>
    </div>
  );
}

function ProducedFiles({
  files,
  onOpenFile,
}: {
  files: TranscriptRound['producedFiles'];
  onOpenFile: (absPath: string) => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? files : files.slice(0, PRODUCED_FILES_COLLAPSE_AT);
  const hiddenCount = files.length - PRODUCED_FILES_COLLAPSE_AT;
  return (
    <div className="ws-round-files">
      {visible.map((file) => (
        <div key={file.absPath} className="ws-file-card">
          <div className="ws-file-row" title={file.absPath}>
            <span className="ws-file-badge">{file.ext.slice(0, 3)}</span>
            <div className="ws-file-info">
              <div className="ws-file-name">{file.name}</div>
              <div className="ws-file-path">
                {file.kind === 'created' ? t('session.producedCreated') : t('session.producedEdited')} · <span className="ws-mono">{file.relativePath}</span>
              </div>
            </div>
          </div>
          <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(file.absPath)}>
            {t('session.producedOpen')}
          </button>
        </div>
      ))}
      {files.length > PRODUCED_FILES_COLLAPSE_AT && (
        <button
          type="button"
          className="ws-files-toggle"
          onClick={() => setExpanded((s) => !s)}
        >
          {expanded ? t('session.showLess') : t('session.showMore', { count: hiddenCount })}
        </button>
      )}
    </div>
  );
}

export function AgentSessionTab({
  workerId,
  snapshot,
  loadTranscript,
  onSendMessage,
  onInterrupt,
  onNotifyOrchestrator,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
  onOpenSettings,
  onInstallCli,
}: AgentSessionTabProps) {
  const { t } = useI18n();
  const initialWorker = snapshot.workers.find((w) => w.workerId === workerId) || null;
  const [worker, setWorker] = useState<WorkerRunMeta | null>(initialWorker);
  const [handoff, setHandoff] = useState<HandoffRecord | null>(snapshot.handoffs[workerId] || null);
  const [transcript, setTranscript] = useState<WorkerTranscript | null>(null);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [model, setModel] = useState(initialWorker?.model || '');
  const [effort, setEffort] = useState<ReasoningEffort>(initialWorker?.reasoningEffort || 'high');
  const [sendError, setSendError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    const res = await loadTranscript(workerId);
    if (res) {
      setWorker(res.worker);
      setHandoff(res.handoff);
      setTranscript(res.transcript);
      if (!model && res.worker.model) setModel(res.worker.model);
    }
    setLoading(false);
  }, [workerId, loadTranscript, model]);

  useEffect(() => {
    void refresh();
  }, [workerId]);

  useEffect(() => {
    if (worker?.status !== 'running') return;
    const id = setInterval(() => void refresh(), 2000);
    return () => clearInterval(id);
  }, [worker?.status, refresh]);

  const cliInfo = worker
    ? snapshot.detectedClis.find((c) => c.provider === worker.provider)
    : undefined;

  const modelChoices =
    cliInfo?.modelOptions && cliInfo.modelOptions.length > 0
      ? cliInfo.modelOptions
      : (cliInfo?.suggestedModels || []).map((id) => ({ id, label: id }));

  // Dynamic per-model reasoning effort ladder, passed through from the CLI
  // detection (60s server cache). Falls back to the classic four levels when
  // the model carries no ladder metadata.
  const effortChoices = (() => {
    const opt = cliInfo?.modelOptions?.find((m) => m.id === model);
    const levels =
      opt?.supportedReasoningEfforts && opt.supportedReasoningEfforts.length > 0
        ? opt.supportedReasoningEfforts
        : EFFORTS;
    const options = levels.map((lvl) => ({ value: lvl, label: lvl }));
    if (!options.some((o) => o.value === effort)) {
      options.push({ value: effort, label: effort });
    }
    return options;
  })();

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || !worker || sending) return;
    setSending(true);
    setSendError(null);
    setDraft('');
    try {
      await onSendMessage(worker.workerId, text, model || undefined, effort);
      await refresh();
      setTimeout(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
      }, 150);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const friendly = /cli_not_found|not available|ENOENT|not installed/i.test(raw)
        ? t('session.sendError.cli', { cli: cliInfo?.label || worker.provider })
        : t('session.sendError.generic');
      setSendError(/writing workers run one at a time/i.test(raw) ? t('session.sendError.busy') : friendly);
      setDraft(text);
    } finally {
      setSending(false);
    }
  };

  if (loading && !transcript) {
    return <div className="ws-empty">{t('session.loading')}</div>;
  }

  if (!worker) {
    return <div className="ws-empty">{t('session.notFound', { id: workerId })}</div>;
  }

  const durationLabel = transcript?.metrics.durationMs
    ? formatDuration(transcript.metrics.durationMs)
    : null;

  const turns = transcript?.metrics.numTurns;
  const metadata = [durationLabel, turns ? t('session.turns', { count: turns }) : null].filter(Boolean).join(' · ');
  const rounds = transcript?.rounds || [];
  const interruptible = worker.status === 'running' || worker.status === 'pending';
  const processingSince = interruptible
    ? processingStartedAt(rounds, worker.createdAt)
    : null;
  const hasDraft = draft.trim() !== '';
  const showStopButton = interruptible && !hasDraft;

  return (
    <div className="ws-session-wrap">
      <div className="ws-session-head">
        <div className="ws-session-info">
          <div className="ws-session-title-row">
            <span className="ws-session-brand" title={worker.provider}>
              <AgentBrandIcon
                provider={worker.provider}
                running={worker.status === 'running'}
                statusDot={worker.status === 'waiting' ? 'waiting' : worker.status === 'failed' ? 'failed' : null}
                size={16}
              />
            </span>
            <span className="ws-session-title" title={worker.title}>{worker.title}</span>
            <button className="ws-chip" title={worker.taskId} onClick={onJumpToTask}>{worker.taskId}</button>
          </div>
          {metadata && <div className="ws-session-meta-row">{metadata}</div>}
        </div>
        {(worker.status === 'completed' || worker.status === 'failed') && !worker.orchestratorNotified && (
          <button
            className="ws-btn ws-btn-sm primary ws-session-report"
            onClick={() => onNotifyOrchestrator(worker)}
          >
            {t('session.report')}
          </button>
        )}
      </div>

      {worker.failureReason === 'cli_not_found' && (
        <div style={{ padding: '10px 14px 0' }}>
          <CliMissingCallout
            worker={worker}
            cliInfo={cliInfo}
            onOpenSettings={onOpenSettings}
            onInstallCli={onInstallCli}
          />
        </div>
      )}

      <div className="ws-session-scroll" ref={scrollRef}>
        {rounds.length === 0 ? (
          <div className="ws-empty">{t('session.noEvents')}</div>
        ) : (
          <SessionConversation
            rounds={rounds}
            worker={worker}
            handoff={handoff}
            onOpenFile={onOpenFile}
            onOpenExternal={onOpenExternal}
            onJumpToTask={onJumpToTask}
          />
        )}
      </div>

      {processingSince && <ProcessingPill key={processingSince} since={processingSince} />}
      {sendError && (
        <div className="ws-send-error" role="alert">
          {sendError}
        </div>
      )}
      <div className="ws-composer">
        <div className="ws-composer-box">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              worker.status === 'running'
                ? t('session.steerPlaceholder')
                : t('session.messagePlaceholder')
            }
          />
          <div className="ws-composer-foot">
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, flex: 1 }}>
              <SelectMenu
                compact
                searchable
                placement="up"
                menuWidth={260}
                maxWidth={195}
                value={model}
                options={
                  model && !modelChoices.some((m) => m.id === model)
                    ? [{ value: model, label: model }, ...modelChoices.map((m) => ({ value: m.id, label: m.label, sublabel: m.id }))]
                    : modelChoices.map((m) => ({ value: m.id, label: m.label, sublabel: m.id }))
                }
                onChange={(val) => setModel(val)}
              />
              <SelectMenu
                compact
                placement="up"
                align="right"
                value={effort}
                options={effortChoices}
                onChange={(val) => setEffort(val as ReasoningEffort)}
              />
            </div>
            {showStopButton ? (
              <button
                className="ws-send-btn ws-stop-btn"
                onClick={() => onInterrupt(worker.workerId)}
                title={t('session.stop')}
                aria-label={t('session.stop')}
              >
                <IconStop />
              </button>
            ) : (
              <button
                className="ws-send-btn"
                disabled={!draft.trim() || sending}
                onClick={() => void handleSend()}
                title={interruptible ? t('session.sendSteer') : t('session.sendMessage')}
                aria-label={interruptible ? t('session.sendSteer') : t('session.sendMessage')}
              >
                <IconSend />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
