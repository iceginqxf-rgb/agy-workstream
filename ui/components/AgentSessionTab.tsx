import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  HandoffRecord,
  ReasoningEffort,
  TranscriptRound,
  WorkerRunMeta,
  WorkerTranscript,
  WorkstreamSnapshot,
} from '../types';
import { SelectMenu } from './Controls';
import { AgentBrandIcon, IconAlert, IconChevron, IconSend, IconUser } from './Icons';
import { MarkdownView } from './MarkdownView';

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

type SessionBubbleKind = 'brief' | 'rework' | 'followup' | 'work' | 'receipt' | 'error';

function workerRoleIdentity(role?: WorkerRunMeta['role']): string {
  switch (role) {
    case 'review':
      return 'Reviewer';
    case 'research':
      return 'Researcher';
    case 'verification':
      return 'Verifier';
    default:
      return 'Worker';
  }
}

function cleanAssistantText(text: string): string {
  return text
    .split('\n')
    .filter((ln) => !/^\s*Handoff written to\s+`?\/.*handoffs\/.*\.json`?\.?\s*$/i.test(ln))
    .join('\n')
    .trim();
}

function firstNonEmptyLine(text: string): string {
  const line = text
    .split('\n')
    .map((ln) => ln.trim())
    .find((ln) => ln.length > 0);
  return line || '';
}

function extractPromptSummary(text: string): string {
  if (text.includes('# Workstream Task Assignment') && text.includes('## Task Brief')) {
    const idx = text.indexOf('## Task Brief');
    return firstNonEmptyLine(text.slice(idx + '## Task Brief'.length));
  }
  return firstNonEmptyLine(text);
}

interface BubbleStripSpec {
  kind: SessionBubbleKind;
  icon: React.ReactNode;
  actor: string;
  event: React.ReactNode;
  summary: React.ReactNode;
  summaryTitle?: string;
  expandable: boolean;
  failed?: boolean;
}

function SessionBubbleStrip({
  spec,
  expandedContent,
}: {
  spec: BubbleStripSpec;
  expandedContent: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const expandable = spec.expandable && expandedContent != null;

  return (
    <div className={`ws-bubble-strip ws-bubble-strip-${spec.kind}${spec.failed ? ' failed' : ''}`}>
      <button
        className="ws-bubble-strip-head"
        onClick={() => expandable && setOpen((s) => !s)}
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
      >
        <span className="ws-bubble-strip-icon" aria-hidden="true">
          {spec.icon}
        </span>
        <span className="ws-bubble-strip-actor">{spec.actor}</span>
        <span className="ws-bubble-strip-event">{spec.event}</span>
        <span
          className="ws-bubble-strip-summary"
          title={typeof spec.summary === 'string' ? spec.summary : spec.summaryTitle}
        >
          {typeof spec.summary === 'string' ? (
            <span className="ws-bubble-strip-pill-summary">{spec.summary}</span>
          ) : (
            spec.summary
          )}
        </span>
        <span className={`ws-bubble-strip-chevron${expandable ? '' : ' static'}`}>
          <IconChevron open={open && expandable} />
        </span>
      </button>
      {expandable && open && <div className="ws-bubble-strip-body">{expandedContent}</div>}
    </div>
  );
}

function PromptStrip({
  kind,
  text,
}: {
  kind: 'brief' | 'rework' | 'followup';
  text: string;
}) {
  const summary = kind === 'brief' ? extractPromptSummary(text) : firstNonEmptyLine(text);
  const spec: BubbleStripSpec =
    kind === 'followup'
      ? {
          kind,
          icon: <IconUser />,
          actor: 'You',
          event: 'Follow-up',
          summary,
          expandable: text.length > 0,
        }
      : {
          kind,
          icon: <AgentBrandIcon provider="antigravity" size={14} />,
          actor: 'Orchestrator',
          event: kind === 'brief' ? 'Task Brief' : 'Rework',
          summary,
          expandable: text.length > 0,
        };

  return (
    <SessionBubbleStrip
      spec={spec}
      expandedContent={<div className="ws-bubble-strip-text">{text}</div>}
    />
  );
}

function WorkStrip({
  round,
  isLast,
  isRunning,
  provider,
  role,
}: {
  round: TranscriptRound;
  isLast: boolean;
  isRunning: boolean;
  provider: WorkerRunMeta['provider'];
  role?: WorkerRunMeta['role'];
}) {
  const { execution } = round;
  const running = isLast && isRunning;
  const hasDetails = execution.actions.length > 0 || execution.intermediateNotes.length > 0;

  const spec: BubbleStripSpec = {
    kind: 'work',
    icon: <AgentBrandIcon provider={provider} running={running} size={14} />,
    actor: workerRoleIdentity(role),
    event: running ? 'Working' : 'Work',
    summary: execution.summary,
    expandable: hasDetails,
  };

  return (
    <SessionBubbleStrip
      spec={spec}
      expandedContent={
        hasDetails ? (
          <div className="ws-bubble-strip-details">
            {execution.intermediateNotes.length > 0 && (
              <div className="ws-bubble-strip-notes">
                {execution.intermediateNotes.map((note, i) => (
                  <div key={i} className="ws-bubble-strip-note">
                    {note}
                  </div>
                ))}
              </div>
            )}
            {execution.actions.length > 0 && (
              <div className="ws-bubble-strip-actions">
                {execution.actions.map((a) => (
                  <div
                    key={a.id}
                    className="ws-action-item"
                    style={a.isError ? { color: 'var(--danger)' } : undefined}
                  >
                    <strong>{a.label}</strong>
                    {a.detail ? ` — ${a.detail}` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null
      }
    />
  );
}

function receiptStatusPill(handoff: HandoffRecord): { label: string; cls: string } {
  const checks = handoff.handoff.verification.commandsRun.length;
  const state = handoff.successState;
  const cls = state === 'success' ? 'ok' : state === 'partial' ? 'warn' : 'danger';
  const label =
    state === 'success' ? 'Success' : state === 'partial' ? 'Partial' : 'Failed';
  return { label: `${label} · ${checks} check${checks === 1 ? '' : 's'}`, cls };
}

function ReceiptStrip({
  round,
  isLast,
  provider,
  role,
  handoff,
  onOpenExternal,
  onJumpToTask,
}: {
  round: TranscriptRound;
  isLast: boolean;
  provider: WorkerRunMeta['provider'];
  role?: WorkerRunMeta['role'];
  handoff: HandoffRecord | null;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const finalText = round.receipt.finalText ? cleanAssistantText(round.receipt.finalText) : '';
  const activeHandoff = isLast ? handoff : null;
  const pill = activeHandoff ? receiptStatusPill(activeHandoff) : null;

  const summaryBody = activeHandoff
    ? activeHandoff.handoff.salientSummary
    : finalText
      ? firstNonEmptyLine(finalText)
      : '';

  const hasContent = finalText.length > 0 || activeHandoff != null;
  if (!hasContent && summaryBody.length === 0) return null;

  const summary = pill ? (
    <>
      <span className={`ws-badge ${pill.cls} ws-bubble-strip-pill`}>{pill.label}</span>
      <span className="ws-bubble-strip-pill-summary">{summaryBody}</span>
    </>
  ) : (
    summaryBody
  );

  const spec: BubbleStripSpec = {
    kind: 'receipt',
    icon: <AgentBrandIcon provider={provider} size={14} />,
    actor: workerRoleIdentity(role),
    event: 'Receipt',
    summary,
    summaryTitle: summaryBody,
    expandable: finalText.length > 0 || activeHandoff != null,
  };

  return (
    <SessionBubbleStrip
      spec={spec}
      expandedContent={
        <div className="ws-bubble-strip-receipt">
          {finalText && (
            <MarkdownView
              text={finalText}
              onTaskClick={onJumpToTask}
              onLinkClick={onOpenExternal}
            />
          )}
          {activeHandoff && (
            <div className="ws-receipt-verification">
              <div className="ws-receipt-verification-title">Verification</div>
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
              {activeHandoff.handoff.discoveredIssues.length > 0 && (
                <div className="ws-receipt-issues">
                  <div className="ws-receipt-verification-title">Discovered issues</div>
                  {activeHandoff.handoff.discoveredIssues.map((issue, i) => (
                    <div key={i} className="ws-receipt-issue">
                      <span className={`ws-badge ${issue.severity === 'blocking' ? 'danger' : issue.severity === 'suggestion' ? 'info' : 'warn'}`}>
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
          )}
        </div>
      }
    />
  );
}

function ReceiptFallbackStrip({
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
  const spec: BubbleStripSpec = {
    kind: 'receipt',
    icon: <AgentBrandIcon provider={provider} size={14} />,
    actor: workerRoleIdentity(role),
    event: 'Receipt',
    summary: firstNonEmptyLine(text),
    expandable: text.length > 0,
  };

  return (
    <SessionBubbleStrip
      spec={spec}
      expandedContent={
        <MarkdownView
          text={text}
          onTaskClick={onJumpToTask}
          onLinkClick={onOpenExternal}
        />
      }
    />
  );
}

function ErrorStrip({
  text,
  kindLabel,
}: {
  text: string;
  kindLabel: 'Failed' | 'Interrupted' | 'Error';
}) {
  const summary = firstNonEmptyLine(text);
  const spec: BubbleStripSpec = {
    kind: 'error',
    icon: <IconAlert />,
    actor: 'System',
    event: kindLabel,
    summary,
    expandable: text.length > 0,
    failed: true,
  };

  return (
    <SessionBubbleStrip
      spec={spec}
      expandedContent={<div className="ws-bubble-strip-text ws-bubble-strip-error-text">{text}</div>}
    />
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
  const label = cliInfo?.label || worker.provider;
  const installable = Boolean(cliInfo?.installCommand) && worker.provider !== 'antigravity';
  return (
    <div className="ws-cli-missing-card">
      <div className="ws-cli-missing-title">{label} is not installed</div>
      <div className="ws-cli-missing-body">
        This agent ran on {label}, which may have been uninstalled or moved. Install it again or
        switch to another CLI in Settings to continue this session.
      </div>
      <div className="ws-cli-missing-actions">
        {installable && onInstallCli && (
          <button
            type="button"
            className="ws-btn ws-btn-sm primary"
            onClick={() => onInstallCli(worker.provider)}
          >
            Install {label}
          </button>
        )}
        {onOpenSettings && (
          <button type="button" className="ws-btn ws-btn-sm" onClick={onOpenSettings}>
            Open Settings
          </button>
        )}
      </div>
    </div>
  );
}

function RoundBubbles({
  round,
  isLast,
  isRunning,
  worker,
  handoff,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
}: {
  round: TranscriptRound;
  isLast: boolean;
  isRunning: boolean;
  worker: WorkerRunMeta;
  handoff: HandoffRecord | null;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const promptKind: 'brief' | 'rework' | 'followup' =
    round.prompt.kind === 'user'
      ? 'followup'
      : round.index === 1
        ? 'brief'
        : 'rework';

  const failed = worker.status === 'failed' || worker.status === 'interrupted';
  const hasReceiptContent =
    (round.receipt.finalText != null && cleanAssistantText(round.receipt.finalText).length > 0) ||
    (isLast && handoff != null);

  return (
    <>
      <PromptStrip kind={promptKind} text={round.prompt.text} />
      <WorkStrip
        round={round}
        isLast={isLast}
        isRunning={isRunning}
        provider={worker.provider}
        role={worker.role}
      />
      {hasReceiptContent ? (
        <ReceiptStrip
          round={round}
          isLast={isLast}
          provider={worker.provider}
          role={worker.role}
          handoff={handoff}
          onOpenExternal={onOpenExternal}
          onJumpToTask={onJumpToTask}
        />
      ) : failed && isLast ? (
        <ErrorStrip
          text={worker.failureReason || `Worker ${worker.status}`}
          kindLabel={worker.status === 'interrupted' ? 'Interrupted' : 'Failed'}
        />
      ) : null}
      {round.receipt.producedFiles.length > 0 && (
        <div className="ws-round-files">
          {round.receipt.producedFiles.map((file) => (
            <div key={file.absPath} className="ws-file-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                <span className="ws-file-badge">{file.ext.slice(0, 3)}</span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 500, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {file.name}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                    {file.kind === 'created' ? 'Created' : 'Edited'} · {file.relativePath}
                  </div>
                </div>
              </div>
              <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(file.absPath)}>
                Open
              </button>
            </div>
          ))}
        </div>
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
        ? `${cliInfo?.label || worker.provider} is not installed on this machine. Install it or switch CLI in Settings.`
        : 'Failed to send message. Please try again.';
      setSendError(friendly);
      setDraft(text);
    } finally {
      setSending(false);
    }
  };

  if (loading && !transcript) {
    return <div className="ws-empty">Loading session...</div>;
  }

  if (!worker) {
    return <div className="ws-empty">Worker {workerId} not found.</div>;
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
              <span className="ws-session-meta-sep">· {transcript.metrics.numTurns} turns</span>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
          {worker.status === 'running' && (
            <button className="ws-btn ws-btn-sm danger" onClick={() => onInterrupt(worker.workerId)}>
              Stop
            </button>
          )}
          {(worker.status === 'completed' || worker.status === 'failed') &&
            !worker.orchestratorNotified && (
              <button
                className="ws-btn ws-btn-sm primary"
                onClick={() => onNotifyOrchestrator(worker)}
              >
                Report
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

      <div className="ws-session-scroll" ref={scrollRef}>
        {(!transcript || (transcript.entries.length === 0 && rounds.length === 0)) && (
          <div className="ws-empty">No session events recorded yet.</div>
        )}

        {hasRounds ? (
          rounds.map((round, idx) => {
            const isLast = idx === rounds.length - 1;
            return (
              <div key={round.index} className="ws-round">
                {rounds.length >= 2 && (
                  <div className="ws-round-divider">
                    <span className="ws-round-divider-line" />
                    <span className="ws-round-divider-label">Round {round.index}</span>
                    <span className="ws-round-divider-line" />
                  </div>
                )}
                <RoundBubbles
                  round={round}
                  isLast={isLast}
                  isRunning={isRunning}
                  worker={worker}
                  handoff={handoff}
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
              return <PromptStrip key={idx} kind="brief" text={entry.text} />;
            }
            if (entry.type === 'user_followup') {
              return <PromptStrip key={idx} kind="followup" text={entry.text} />;
            }
            if (entry.type === 'action_group') {
              return (
                <WorkStrip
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
                  role={worker.role}
                />
              );
            }
            if (entry.type === 'assistant_message') {
              const cleaned = cleanAssistantText(entry.text);
              if (!cleaned) return null;
              return (
                <ReceiptFallbackStrip
                  key={idx}
                  text={cleaned}
                  provider={worker.provider}
                  role={worker.role}
                  onOpenExternal={onOpenExternal}
                  onJumpToTask={onJumpToTask}
                />
              );
            }
            return (
              <ErrorStrip key={idx} text={entry.text} kindLabel="Error" />
            );
          })
        )}

        {/* Legacy fallback for producedFiles not attached to any round */}
        {transcript && transcript.producedFiles.length > 0 && rounds.length === 0 && (
          <div style={{ marginTop: 12 }}>
            {transcript.producedFiles.map((file) => (
              <div key={file.absPath} className="ws-file-card">
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                  <span className="ws-file-badge">{file.ext.slice(0, 3)}</span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {file.name}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      {file.kind === 'created' ? 'Created' : 'Edited'} · {file.relativePath}
                    </div>
                  </div>
                </div>
                <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(file.absPath)}>
                  Open
                </button>
              </div>
            ))}
          </div>
        )}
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
                ? 'Worker is running... stop it to send follow-up'
                : 'Message this agent...'
            }
            disabled={worker.status === 'running'}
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
              disabled={!draft.trim() || sending || worker.status === 'running'}
              onClick={() => void handleSend()}
              title="Send follow-up message (resumes same CLI session)"
            >
              <IconSend />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
