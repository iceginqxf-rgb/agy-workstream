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
import { AgentBrandIcon, IconChevron, IconSend } from './Icons';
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
}

const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];

function cleanAssistantText(text: string): string {
  return text
    .split('\n')
    .filter((ln) => !/^\s*Handoff written to\s+`?\/.*handoffs\/.*\.json`?\.?\s*$/i.test(ln))
    .join('\n')
    .trim();
}

function RoundPromptBubble({ round }: { round: TranscriptRound }) {
  const [open, setOpen] = useState(false);
  const label = round.prompt.kind === 'orchestrator'
    ? round.index === 1
      ? 'Orchestrator · Task Brief'
      : 'Orchestrator · Rework'
    : 'Follow-up';

  return (
    <div className="ws-round-prompt">
      <button className="ws-round-toggle" onClick={() => setOpen((s) => !s)}>
        <IconChevron open={open} />
        <span>{label}</span>
      </button>
      {open && <div className="ws-round-prompt-body">{round.prompt.text}</div>}
    </div>
  );
}

function RoundExecutionBubble({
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
  const [open, setOpen] = useState(false);
  const { execution } = round;
  const hasDetails = execution.actions.length > 0 || execution.intermediateNotes.length > 0;

  if (!hasDetails && !execution.summary) return null;

  return (
    <div className="ws-round-exec">
      <button className="ws-round-exec-toggle" onClick={() => setOpen((s) => !s)}>
        <AgentBrandIcon
          provider={provider}
          running={isLast && isRunning}
          size={14}
        />
        <span className="ws-round-exec-summary">{execution.summary}</span>
        {hasDetails && <IconChevron open={open} />}
      </button>
      {open && hasDetails && (
        <div className="ws-round-exec-body">
          {execution.intermediateNotes.length > 0 && (
            <div className="ws-round-notes">
              {execution.intermediateNotes.map((note, i) => (
                <div key={i} className="ws-round-note">{note}</div>
              ))}
            </div>
          )}
          {execution.actions.length > 0 && (
            <div className="ws-round-actions">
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
      )}
    </div>
  );
}

function RoundReceiptBubble({
  round,
  isLast,
  handoff,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
}: {
  round: TranscriptRound;
  isLast: boolean;
  handoff: HandoffRecord | null;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const finalText = round.receipt.finalText ? cleanAssistantText(round.receipt.finalText) : '';
  const hasContent = finalText || round.receipt.producedFiles.length > 0 || (isLast && handoff);
  if (!hasContent) return null;

  return (
    <div className="ws-round-receipt">
      {finalText && (
        <MarkdownView
          text={finalText}
          onTaskClick={onJumpToTask}
          onLinkClick={onOpenExternal}
        />
      )}
      {isLast && handoff && (
        <div className="ws-card" style={{ marginTop: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
            <span
              className={`ws-badge ${
                handoff.successState === 'success'
                  ? 'ok'
                  : handoff.successState === 'partial'
                    ? 'warn'
                    : 'danger'
              }`}
            >
              Handoff: {handoff.successState}
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              {handoff.handoff.verification.commandsRun.length} verification check(s)
            </span>
          </div>
          <div style={{ fontSize: 12 }}>{handoff.handoff.salientSummary}</div>
        </div>
      )}
      {round.receipt.producedFiles.length > 0 && (
        <div style={{ marginTop: 8 }}>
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
    setDraft('');
    try {
      await onSendMessage(worker.workerId, text, model || undefined, effort);
      await refresh();
      setTimeout(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
      }, 150);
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 12.5 }}>
            <AgentBrandIcon
              provider={worker.provider}
              running={worker.status === 'running'}
              statusDot={worker.status === 'waiting' ? 'waiting' : worker.status === 'failed' ? 'failed' : null}
              size={16}
            />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {worker.title}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 3, fontSize: 11, color: 'var(--text-tertiary)' }}>
            <button className="ws-chip" onClick={onJumpToTask}>
              {worker.taskId}
            </button>
            <span>{worker.provider}</span>
            {durationLabel && <span>· {durationLabel}</span>}
            {transcript?.metrics.numTurns && <span>· {transcript.metrics.numTurns} turns</span>}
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
                <RoundPromptBubble round={round} />
                <RoundExecutionBubble
                  round={round}
                  isLast={isLast}
                  isRunning={isRunning}
                  provider={worker.provider}
                />
                <RoundReceiptBubble
                  round={round}
                  isLast={isLast}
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
              return (
                <div key={idx} className="ws-brief-box">
                  <div className="ws-brief-body">{entry.text}</div>
                </div>
              );
            }
            if (entry.type === 'user_followup') {
              return (
                <div key={idx} className="ws-user-bubble">
                  {entry.text}
                </div>
              );
            }
            if (entry.type === 'action_group') {
              return (
                <div key={idx} className="ws-action-group">
                  <div className="ws-action-toggle" style={{ cursor: 'default' }}>
                    <span>{entry.summary}</span>
                  </div>
                </div>
              );
            }
            if (entry.type === 'assistant_message') {
              const cleaned = cleanAssistantText(entry.text);
              if (!cleaned) return null;
              return (
                <div key={idx} style={{ margin: '8px 0' }}>
                  <MarkdownView
                    text={cleaned}
                    onTaskClick={onJumpToTask}
                    onLinkClick={onOpenExternal}
                  />
                </div>
              );
            }
            return (
              <div key={idx} className="ws-notice" style={{ background: 'var(--danger-bg)', color: 'var(--danger)', margin: '8px 0' }}>
                {entry.text}
              </div>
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
