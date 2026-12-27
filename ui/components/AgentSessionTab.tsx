import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  HandoffRecord,
  ReasoningEffort,
  TranscriptAction,
  TranscriptRound,
  TranscriptTimelineStep,
  WorkerRunMeta,
  WorkerTranscript,
  WorkstreamSnapshot,
} from '../types';
import { useI18n, type MessageKey } from '../i18n';
import { SelectMenu } from './Controls';
import { AgentBrandIcon, IconAlert, IconChevron, IconSend, IconUser } from './Icons';
import { MarkdownView } from './MarkdownView';
import { stripHandoffNotes, stripRawHandoffJson } from '../utils/handoff-display';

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

function workerRoleIdentity(role: WorkerRunMeta['role'] | undefined, t: (key: MessageKey) => string): string {
  switch (role) {
    case 'review':
      return t('session.role.reviewer');
    case 'research':
      return t('session.role.researcher');
    case 'verification':
      return t('session.role.verifier');
    default:
      return t('session.role.worker');
  }
}

function cleanAssistantText(text: string): string {
  return stripHandoffNotes(text);
}

function firstNonEmptyLine(text: string): string {
  const line = text
    .split('\n')
    .map((ln) => ln.trim())
    .find((ln) => ln.length > 0);
  return line || '';
}

/* ---------- Frameless disclosure row (prompt + work headers) ---------- */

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
        <span className="ws-session-row-icon" aria-hidden="true">
          {icon}
        </span>
        {label ? (
          <span className="ws-session-row-label">{label}</span>
        ) : null}
        {summary != null && summary !== '' && (
          <span className="ws-session-row-summary" title={typeof summary === 'string' ? summary : undefined}>
            {summary}
          </span>
        )}
        <span className={`ws-session-row-chevron${hasBody ? '' : ' static'}`}>
          <IconChevron open={expanded && hasBody} />
        </span>
      </button>
      {hasBody && expanded && <div className="ws-session-row-body">{children}</div>}
    </div>
  );
}

/* ---------- Prompt row ---------- */

function PromptRow({
  round,
}: {
  round: TranscriptRound;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const text = round.prompt.text;
  const isUser = round.prompt.kind === 'user';
  const isSteer = round.prompt.isSteer === true;

  let label: React.ReactNode;
  let icon: React.ReactNode;
  // Orchestrator prompts collapse behind the disclosure card with no inline
  // preview; short user follow-ups keep their text inline as the summary.
  let summary: string | null;

  if (isUser) {
    icon = <IconUser />;
    label = isSteer ? t('session.youSteered') : t('session.you');
    summary = firstNonEmptyLine(text);
  } else {
    icon = <AgentBrandIcon provider="antigravity" size={14} />;
    if (isSteer) {
      label = t('session.steeredDirection');
    } else if (round.index === 1) {
      label = t('session.fromOrchestrator');
    } else {
      label = t('session.followupFromOrchestrator');
    }
    summary = null;
  }

  const lineCount = text.split('\n').filter((ln) => ln.trim().length > 0).length;
  const shortMessage = text.length <= 160 && lineCount <= 2;
  // Short user messages render their text inline as the summary; orchestrator
  // prompts always collapse behind the disclosure card.
  const inlineText = isUser && shortMessage ? text.trim() : null;

  const expandable = text.length > 0 && !(isUser && shortMessage);

  return (
    <DisclosureRow
      icon={icon}
      label={label}
      summary={inlineText ?? summary}
      expandable={expandable}
      expanded={open}
      onToggle={() => setOpen((s) => !s)}
    >
      <div className="ws-session-card ws-session-card-scroll">{text}</div>
    </DisclosureRow>
  );
}

/* ---------- Work row + left-bordered timeline ---------- */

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

function TimelineStepView({ step }: { step: TranscriptTimelineStep }) {
  const { t } = useI18n();
  if (step.kind === 'note') {
    return (
      <div className="ws-tl-item ws-tl-note">
        {step.durationSec != null && (
          <div className="ws-tl-meta">{t('session.thoughtFor', { seconds: step.durationSec })}</div>
        )}
        <div className="ws-tl-note-text">{step.text}</div>
      </div>
    );
  }

  if (step.kind === 'explore') {
    return <ExploreStepView step={step} />;
  }

  const a = step.action;
  return (
    <div className={`ws-tl-item ws-tl-action${a.isError ? ' error' : ''}`}>
      <span className="ws-tl-action-verb">{actionLine(a, t)}</span>
    </div>
  );
}

function ExploreStepView({
  step,
}: {
  step: Extract<TranscriptTimelineStep, { kind: 'explore' }>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="ws-tl-item ws-tl-explore">
      <button
        type="button"
        className="ws-tl-explore-head"
        onClick={() => setOpen((s) => !s)}
        aria-expanded={open}
      >
        <span>{step.summary}</span>
        <IconChevron open={open} />
      </button>
      {open && (
        <div className="ws-tl-explore-list">
          {step.actions.map((a) => (
            <div
              key={a.id}
              className={`ws-tl-action${a.isError ? ' error' : ''}`}
            >
              <span className="ws-tl-action-verb">{actionLine(a, t)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function WorkRow({
  round,
  isLast,
  isRunning,
  provider,
}: {
  round: TranscriptRound;
  isLast: boolean;
  isRunning: boolean;
  provider: WorkerRunMeta['provider'];
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { execution } = round;
  const running = isLast && isRunning;
  const hasDetails =
    execution.timeline != null && execution.timeline.length > 0
      ? true
      : execution.actions.length > 0 || execution.intermediateNotes.length > 0;

  const summary =
    running && execution.actions.length === 0
      ? t('session.working')
      : execution.summary;

  const timeline = execution.timeline;

  return (
    <DisclosureRow
      icon={<AgentBrandIcon provider={provider} running={running} size={14} />}
      label={null}
      summary={summary}
      expandable={hasDetails}
      expanded={open}
      onToggle={() => setOpen((s) => !s)}
    >
      {timeline && timeline.length > 0 ? (
        <div className="ws-timeline">
          {timeline.map((step, i) => (
            <TimelineStepView key={i} step={step} />
          ))}
        </div>
      ) : (
        <div className="ws-timeline">
          {execution.intermediateNotes.map((note, i) => (
            <div key={`n-${i}`} className="ws-tl-item ws-tl-note">
              <div className="ws-tl-note-text">{note}</div>
            </div>
          ))}
          {execution.actions.map((a) => (
            <div key={a.id} className={`ws-tl-item ws-tl-action${a.isError ? ' error' : ''}`}>
              <span className="ws-tl-action-verb">{actionLine(a, t)}</span>
            </div>
          ))}
        </div>
      )}
    </DisclosureRow>
  );
}

/* ---------- Editorial receipt (default expanded) ---------- */

function receiptStatusPill(handoff: HandoffRecord, t: (key: MessageKey, vars?: Record<string, string | number>) => string): { label: string; cls: string } {
  const checks = handoff.handoff.verification.commandsRun.length;
  const state = handoff.successState;
  const cls = state === 'success' ? 'ok' : state === 'partial' ? 'warn' : 'danger';
  const labelKey = state === 'success' ? 'session.receiptSuccess' : state === 'partial' ? 'session.receiptPartial' : 'session.receiptFailed';
  const label = t(labelKey);
  const checksKey = checks === 1 ? 'session.receiptChecks_one' : 'session.receiptChecks';
  return { label: t(checksKey, { label, count: checks }), cls };
}

function ReceiptBlock({
  round,
  isLast,
  provider,
  role,
  handoff,
  scrollContainerRef,
  dockHostRef,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
}: {
  round: TranscriptRound;
  isLast: boolean;
  provider: WorkerRunMeta['provider'];
  role?: WorkerRunMeta['role'];
  handoff: HandoffRecord | null;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
  dockHostRef?: React.RefObject<HTMLDivElement | null>;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const { t } = useI18n();
  const humanProse = round.receipt.finalText
    ? stripRawHandoffJson(cleanAssistantText(round.receipt.finalText))
    : '';
  const activeHandoff = isLast ? handoff : null;
  const [verifyOpen, setVerifyOpen] = useState(false);
  const inlineHeadRef = useRef<HTMLDivElement | null>(null);
  const [isDocked, setIsDocked] = useState(false);
  const [scrollbarWidth, setScrollbarWidth] = useState(0);

  // Dock the last receipt header flush against the session title card while
  // its inline position scrolls above the scrollport top. The inline head
  // stays rendered at all times so document flow height never changes and no
  // layout jitter or scroll jump occurs on dock/undock transitions.
  useEffect(() => {
    if (!isLast) {
      setIsDocked(false);
      setScrollbarWidth(0);
      return;
    }
    const scrollEl = scrollContainerRef?.current;
    const inlineHeadEl = inlineHeadRef.current;
    if (!scrollEl || !inlineHeadEl) return;

    let rafId = 0;
    let pending = false;

    const measure = () => {
      pending = false;
      const shouldDock =
        inlineHeadEl.getBoundingClientRect().top < scrollEl.getBoundingClientRect().top;
      setIsDocked((prev) => (prev === shouldDock ? prev : shouldDock));
      const sbWidth = Math.max(0, scrollEl.offsetWidth - scrollEl.clientWidth);
      setScrollbarWidth((prev) => (prev === sbWidth ? prev : sbWidth));
    };

    const schedule = () => {
      if (pending) return;
      pending = true;
      rafId = requestAnimationFrame(measure);
    };

    scrollEl.addEventListener('scroll', schedule, { passive: true });

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(schedule);
      observer.observe(scrollEl);
      observer.observe(inlineHeadEl);
    }

    // Synchronous initial measurement so the dock state is correct on mount.
    measure();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      scrollEl.removeEventListener('scroll', schedule);
      observer?.disconnect();
    };
  }, [isLast, scrollContainerRef]);

  // Prefer human prose; when the receipt was pure machine JSON (historical
  // workers, codex --output-schema), synthesize a clean editorial receipt
  // from the parsed Handoff record instead.
  const prose =
    humanProse.length > 0
      ? humanProse
      : activeHandoff
        ? activeHandoff.handoff.salientSummary
        : '';

  const hasVerification =
    activeHandoff != null &&
    (activeHandoff.handoff.verification.commandsRun.length > 0 ||
      activeHandoff.handoff.discoveredIssues.length > 0);
  const commandCount =
    activeHandoff?.handoff.verification.commandsRun.length ?? 0;
  const pill = activeHandoff ? receiptStatusPill(activeHandoff, t) : null;
  const leftUndone =
    activeHandoff && humanProse.length === 0
      ? activeHandoff.handoff.whatWasLeftUndone?.trim() || ''
      : '';

  if (prose.length === 0 && !activeHandoff && round.receipt.producedFiles.length === 0) {
    return null;
  }

  const head = (
    <div className="ws-receipt-head">
      <span className="ws-receipt-brand">
        <AgentBrandIcon provider={provider} size={14} />
      </span>
      <span className="ws-receipt-role">{workerRoleIdentity(role, t)}</span>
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
  );

  const verifyBody = activeHandoff && hasVerification && verifyOpen ? (
    <div className="ws-receipt-verify-body">
      {commandCount > 0 && (
        <div className="ws-receipt-commands">
          {activeHandoff.handoff.verification.commandsRun.map((c, i) => (
            <div key={i} className="ws-receipt-command">
              <code className="ws-receipt-command-text">{c.command}</code>
              <span
                className={`ws-receipt-exit ${c.exitCode === 0 ? 'ok' : 'fail'}`}
              >
                exit {c.exitCode}
              </span>
              {c.observation && (
                <div className="ws-receipt-observation">{c.observation}</div>
              )}
            </div>
          ))}
        </div>
      )}
      {activeHandoff.handoff.discoveredIssues.length > 0 && (
        <div className="ws-receipt-issues">
          {activeHandoff.handoff.discoveredIssues.map((issue, i) => (
            <div key={i} className="ws-receipt-issue">
              <span
                className={`ws-badge ${issue.severity === 'blocking' ? 'danger' : issue.severity === 'suggestion' ? 'info' : 'warn'}`}
              >
                {issue.severity}
              </span>
              <span>{issue.description}</span>
              {issue.suggestedFix && (
                <span className="ws-receipt-issue-fix">→ {issue.suggestedFix}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  ) : null;

  const body = (
    <>
      {prose.length > 0 && (
        <MarkdownView
          text={prose}
          onTaskClick={onJumpToTask}
          onLinkClick={onOpenExternal}
        />
      )}
      {leftUndone && (
        <div className="ws-receipt-undone">
          <span className="ws-receipt-undone-label">{t('session.leftUndone')}</span>
          <span className="ws-receipt-undone-text">{leftUndone}</span>
        </div>
      )}
      {round.receipt.producedFiles.length > 0 && (
        <ProducedFiles files={round.receipt.producedFiles} onOpenFile={onOpenFile} />
      )}
    </>
  );

  // The final round keeps its header + expanded verification panel docked
  // flush against the session title card while scrolling through prose and
  // file cards; earlier rounds stay in normal static flow. The inline head
  // is always rendered so the document flow height stays constant and the
  // dock toggle never causes layout jitter or scroll jumps.
  if (isLast) {
    const dockedNode =
      isDocked && dockHostRef?.current
        ? createPortal(
            <div
              className="ws-receipt-docked"
              style={
                scrollbarWidth > 0 ? { right: `${scrollbarWidth}px` } : undefined
              }
            >
              {head}
              {verifyBody}
            </div>,
            dockHostRef.current
          )
        : null;

    return (
      <div className="ws-receipt">
        <div ref={inlineHeadRef} className="ws-receipt-inline-head">
          {head}
        </div>
        {!isDocked && verifyBody}
        {body}
        {dockedNode}
      </div>
    );
  }

  return (
    <div className="ws-receipt">
      {head}
      {body}
      {verifyBody}
    </div>
  );
}

function ReceiptFallbackBlock({
  text,
  provider,
  role,
  onOpenExternal,
  onJumpToTask,
}: {
  text: string;
  provider: WorkerRunMeta['provider'];
  role?: WorkerRunMeta['role'];
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const { t } = useI18n();
  const cleaned = stripRawHandoffJson(text);
  if (!cleaned) return null;
  return (
    <div className="ws-receipt">
      <div className="ws-receipt-head">
        <span className="ws-receipt-brand">
          <AgentBrandIcon provider={provider} size={14} />
        </span>
        <span className="ws-receipt-role">{workerRoleIdentity(role, t)}</span>
      </div>
      <MarkdownView
        text={cleaned}
        onTaskClick={onJumpToTask}
        onLinkClick={onOpenExternal}
      />
    </div>
  );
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
  files: NonNullable<TranscriptRound['receipt']['producedFiles']>;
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <span className="ws-file-badge">{file.ext.slice(0, 3)}</span>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 500,
                  fontSize: 12,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {file.name}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                {file.kind === 'created' ? t('session.producedCreated') : t('session.producedEdited')} · {file.relativePath}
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

function RoundBubbles({
  round,
  isLast,
  isRunning,
  worker,
  handoff,
  scrollContainerRef,
  dockHostRef,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
}: {
  round: TranscriptRound;
  isLast: boolean;
  isRunning: boolean;
  worker: WorkerRunMeta;
  handoff: HandoffRecord | null;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
  dockHostRef?: React.RefObject<HTMLDivElement | null>;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const failed = worker.status === 'failed' || worker.status === 'interrupted';
  const hasReceiptContent =
    (round.receipt.finalText != null && cleanAssistantText(round.receipt.finalText).length > 0) ||
    (isLast && handoff != null);

  return (
    <>
      <PromptRow round={round} />
      <WorkRow
        round={round}
        isLast={isLast}
        isRunning={isRunning}
        provider={worker.provider}
      />
      {hasReceiptContent ? (
        <ReceiptBlock
          round={round}
          isLast={isLast}
          provider={worker.provider}
          role={worker.role}
          handoff={handoff}
          scrollContainerRef={scrollContainerRef}
          dockHostRef={dockHostRef}
          onOpenFile={onOpenFile}
          onOpenExternal={onOpenExternal}
          onJumpToTask={onJumpToTask}
        />
      ) : failed && isLast ? (
        <ErrorRow
          text={worker.failureReason || `Worker ${worker.status}`}
          kindKey={worker.status === 'interrupted' ? 'session.status.interrupted' : 'session.status.failed'}
        />
      ) : null}
      {/* Produced files render inside ReceiptBlock when a receipt exists so
          the pinned header covers them; without a receipt they stay standalone. */}
      {!(hasReceiptContent) && round.receipt.producedFiles.length > 0 && (
        <ProducedFiles files={round.receipt.producedFiles} onOpenFile={onOpenFile} />
      )}
    </>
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
  const dockHostRef = useRef<HTMLDivElement | null>(null);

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
    ? `${Math.round(transcript.metrics.durationMs / 1000)}s`
    : null;

  const rounds = transcript?.rounds || [];
  const hasRounds = rounds.length > 0;
  const isRunning = worker.status === 'running';

  return (
    <div className="ws-session-wrap">
      <div className="ws-session-head">
        <div style={{ minWidth: 0 }}>
          <div className="ws-session-title-row">
            <span className="ws-session-brand" title={worker.provider}>
              <AgentBrandIcon
                provider={worker.provider}
                running={worker.status === 'running'}
                statusDot={worker.status === 'waiting' ? 'waiting' : worker.status === 'failed' ? 'failed' : null}
                size={16}
              />
            </span>
            <span className="ws-session-title">{worker.title}</span>
          </div>
          <div className="ws-session-meta-row">
            <button className="ws-chip" onClick={onJumpToTask}>{worker.taskId}</button>
            {durationLabel && <span className="ws-session-meta-sep">· {durationLabel}</span>}
            {transcript?.metrics.numTurns && (
              <span className="ws-session-meta-sep">· {t('session.turns', { count: transcript.metrics.numTurns })}</span>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
          {worker.status === 'running' && (
            <button className="ws-btn ws-btn-sm danger" onClick={() => onInterrupt(worker.workerId)}>
              {t('session.stop')}
            </button>
          )}
          {(worker.status === 'completed' || worker.status === 'failed') &&
            !worker.orchestratorNotified && (
              <button
                className="ws-btn ws-btn-sm primary"
                onClick={() => onNotifyOrchestrator(worker)}
              >
                {t('session.report')}
              </button>
            )}
        </div>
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

      <div className="ws-session-body">
        <div ref={dockHostRef} className="ws-receipt-dock-host" />
        <div className="ws-session-scroll" ref={scrollRef}>
          {(!transcript || (transcript.entries.length === 0 && rounds.length === 0)) && (
            <div className="ws-empty">{t('session.noEvents')}</div>
          )}

          {hasRounds ? (
            rounds.map((round, idx) => {
              const isLast = idx === rounds.length - 1;
              return (
                <div key={round.index} className="ws-round">
                  {rounds.length >= 2 && (
                    <div className="ws-round-divider">
                      <span className="ws-round-divider-line" />
                      <span className="ws-round-divider-label">{t('session.round', { index: round.index })}</span>
                      <span className="ws-round-divider-line" />
                    </div>
                  )}
                  <RoundBubbles
                    round={round}
                    isLast={isLast}
                    isRunning={isRunning}
                    worker={worker}
                    handoff={handoff}
                    scrollContainerRef={scrollRef}
                    dockHostRef={dockHostRef}
                    onOpenFile={onOpenFile}
                    onOpenExternal={onOpenExternal}
                    onJumpToTask={onJumpToTask}
                  />
                </div>
              );
            })
          ) : (
            // Fallback: render legacy entries if no rounds were built
            transcript?.entries.map((entry, idx) => {
            if (entry.type === 'orchestrator_brief') {
              return (
                <PromptRow
                  key={idx}
                  round={{
                    index: idx + 1,
                    prompt: { kind: 'orchestrator', text: entry.text, ts: entry.ts },
                    execution: { summary: '', counts: { created: 0, edited: 0, commands: 0, other: 0 }, actions: [], intermediateNotes: [] },
                    receipt: { finalText: null, producedFiles: [] },
                  }}
                />
              );
            }
            if (entry.type === 'user_followup') {
              return (
                <PromptRow
                  key={idx}
                  round={{
                    index: idx + 1,
                    prompt: { kind: 'user', text: entry.text, ts: entry.ts },
                    execution: { summary: '', counts: { created: 0, edited: 0, commands: 0, other: 0 }, actions: [], intermediateNotes: [] },
                    receipt: { finalText: null, producedFiles: [] },
                  }}
                />
              );
            }
            if (entry.type === 'action_group') {
              return (
                <WorkRow
                  key={idx}
                  round={{
                    index: idx + 1,
                    prompt: { kind: 'orchestrator', text: '' },
                    execution: {
                      summary: entry.summary,
                      counts: entry.counts,
                      actions: entry.actions,
                      intermediateNotes: [],
                    },
                    receipt: { finalText: null, producedFiles: [] },
                  }}
                  isLast={false}
                  isRunning={false}
                  provider={worker.provider}
                />
              );
            }
            if (entry.type === 'assistant_message') {
              return (
                <ReceiptFallbackBlock
                  key={idx}
                  text={entry.text}
                  provider={worker.provider}
                  role={worker.role}
                  onOpenExternal={onOpenExternal}
                  onJumpToTask={onJumpToTask}
                />
              );
            }
            return (
              <ErrorRow key={idx} text={entry.text} kindKey="session.status.error" />
            );
          })
        )}

        {/* Legacy fallback for producedFiles not attached to any round */}
        {transcript && transcript.producedFiles.length > 0 && rounds.length === 0 && (
          <div style={{ marginTop: 12 }}>
            <ProducedFiles files={transcript.producedFiles} onOpenFile={onOpenFile} />
          </div>
        )}
        </div>
      </div>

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
                menuWidth={110}
                value={effort}
                options={EFFORTS.map((e) => ({ value: e, label: e }))}
                onChange={(val) => setEffort(val as ReasoningEffort)}
              />
            </div>
            <button
              className="ws-send-btn"
              disabled={!draft.trim() || sending}
              onClick={() => void handleSend()}
              title={
                worker.status === 'running'
                  ? t('session.sendSteer')
                  : t('session.sendMessage')
              }
            >
              <IconSend />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
