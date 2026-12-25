import React, { useEffect, useMemo, useState } from 'react';
import type { PendingQuestionSet, WorkstreamSnapshot } from '../types';
import { AgentBrandIcon } from './Icons';

interface InboxTabProps {
  snapshot: WorkstreamSnapshot;
  onAnswerQuestion: (
    set: PendingQuestionSet,
    answers: Array<{ header: string; question: string; answer: string | string[] }>
  ) => void;
  onDismissAttention: (id: string) => void;
  onOpenFile: (absPath: string) => void;
}

interface ParsedOption {
  raw: string;
  label: string;
  recommended: boolean;
  shortcut: number;
}

function parseOption(raw: string, idx: number): ParsedOption {
  const recommended = /\s*\(Recommended\)\s*$/i.test(raw);
  const label = raw.replace(/\s*\(Recommended\)\s*$/i, '').trim();
  return { raw, label, recommended, shortcut: idx + 1 };
}

function OptionCheck({ selected }: { selected: boolean }) {
  if (!selected) return <span className="ws-decision-radio" aria-hidden="true" />;
  return (
    <span className="ws-decision-radio selected" aria-hidden="true">
      <svg width="9" height="9" viewBox="0 0 9 9" fill="none">
        <path
          d="M1.5 4.7L3.6 6.6L7.6 2.4"
          stroke="var(--bg-primary)"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function InboxTab({
  snapshot,
  onAnswerQuestion,
  onDismissAttention,
  onOpenFile,
}: InboxTabProps) {
  const pending = snapshot.pendingQuestions.filter((q) => q.status === 'pending');
  const attention = snapshot.attentionItems.filter((a) => !a.dismissed);
  const [selected, setSelected] = useState<Record<string, Record<number, string>>>({});
  const [custom, setCustom] = useState<Record<string, Record<number, string>>>({});

  const firstPending = pending[0] ?? null;
  const firstQuestions = firstPending?.questions ?? [];
  const showSectionHeads = pending.length > 0 && attention.length > 0;

  const setCustomText = (setId: string, qIdx: number, text: string) => {
    setCustom((prev) => ({ ...prev, [setId]: { ...(prev[setId] || {}), [qIdx]: text } }));
  };

  const pickOption = (setId: string, qIdx: number, opt: string) => {
    setSelected((prev) => ({ ...prev, [setId]: { ...(prev[setId] || {}), [qIdx]: opt } }));
  };

  const submitSet = useMemo(
    () =>
      (set: PendingQuestionSet) => {
        const answers = set.questions.map((q, idx) => {
          const c = custom[set.id]?.[idx]?.trim();
          const s = selected[set.id]?.[idx];
          return { header: q.header, question: q.question, answer: c || s || q.options[0] || '' };
        });
        onAnswerQuestion(set, answers);
      },
    [custom, selected, onAnswerQuestion]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!firstPending) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isEditable =
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable;
      if (isEditable) return;

      if (e.key === 'Enter') {
        e.preventDefault();
        submitSet(firstPending);
        return;
      }

      const digit = Number.parseInt(e.key, 10);
      if (Number.isNaN(digit) || digit < 1) return;
      const qIdx = 0;
      const q = firstQuestions[qIdx];
      if (!q) return;
      const opt = q.options[digit - 1];
      if (!opt) return;
      setCustomText(firstPending.id, qIdx, '');
      pickOption(firstPending.id, qIdx, opt);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (pending.length === 0 && attention.length === 0) {
    return (
      <div className="ws-inbox-root">
        <div className="ws-empty">Inbox clear</div>
      </div>
    );
  }

  const renderSet = (set: PendingQuestionSet) => {
    const primary = set.questions[0];
    const optionCount = Math.max(1, ...(set.questions.map((q) => q.options.length)));

    return (
      <div key={set.id} className="ws-decision-card">
        {/* Card header row */}
        <div className="ws-decision-head">
          <div className="ws-decision-head-left">
            <AgentBrandIcon provider="antigravity" size={14} />
            <span className="ws-decision-author">Orchestrator</span>
            <span className="ws-decision-sep">·</span>
            {set.taskId && <span className="ws-decision-task">{set.taskId}</span>}
          </div>
          <div className="ws-decision-head-right">
            {primary?.header && (
              <span className="ws-decision-header-label">{primary.header}</span>
            )}
            <span className="ws-decision-await" aria-hidden="true" />
          </div>
        </div>

        {/* Decision title */}
        {set.questions.length > 1 ? (
          <div className="ws-decision-title">
            {set.questions.map((q, idx) => (
              <div key={idx} className="ws-decision-title-line">
                {set.questions.length > 1 && (
                  <span className="ws-decision-qheader">{q.header}</span>
                )}
                {q.question}
              </div>
            ))}
          </div>
        ) : (
          primary && <div className="ws-decision-title">{primary.question}</div>
        )}

        {/* Evidence / context block */}
        {set.questions.some((q) => q.context) && (
          <div className="ws-decision-evidence">
            {set.questions.map((q, idx) =>
              q.context ? (
                <div key={idx} className="ws-decision-evidence-line">
                  {set.questions.length > 1 && <span className="ws-decision-qheader">{q.header}</span>}
                  {q.context}
                </div>
              ) : null
            )}
          </div>
        )}

        {/* Unified hairline option group */}
        {set.questions.map((q, idx) => {
          const currentPick = selected[set.id]?.[idx] ?? q.options[0];
          const parsed = q.options.map((opt, i) => parseOption(opt, i));
          const hasCustom = !!custom[set.id]?.[idx]?.trim();
          return (
            <div key={idx} className="ws-decision-group">
              {parsed.map((opt) => {
                const isSelected = !hasCustom && currentPick === opt.raw;
                return (
                  <button
                    key={opt.raw}
                    type="button"
                    className={`ws-decision-option ${isSelected ? 'selected' : ''}`}
                    onClick={() => {
                      setCustomText(set.id, idx, '');
                      pickOption(set.id, idx, opt.raw);
                    }}
                  >
                    <OptionCheck selected={isSelected} />
                    <span className="ws-decision-option-body">
                      {opt.label}
                      {opt.recommended && (
                        <span className="ws-decision-tag">Recommended</span>
                      )}
                    </span>
                    <span className="ws-decision-keycap">{opt.shortcut}</span>
                  </button>
                );
              })}
              <div className={`ws-decision-custom ${hasCustom ? 'active' : ''}`}>
                {hasCustom ? (
                  <span className="ws-decision-custom-check" aria-hidden="true">
                    <svg width="13" height="13" viewBox="0 0 13 13" fill="none">
                      <circle cx="6.5" cy="6.5" r="6" fill="var(--text-primary)" />
                      <path
                        d="M4 6.6L5.9 8.4L9.2 4.7"
                        stroke="var(--bg-primary)"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                ) : (
                  <svg
                    className="ws-decision-custom-icon"
                    width="14"
                    height="14"
                    viewBox="0 0 14 14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M9.5 2.5l2 2L5 11l-2.6.6L3 9z" />
                  </svg>
                )}
                <input
                  className="ws-decision-input"
                  placeholder="Write a custom reply..."
                  value={custom[set.id]?.[idx] || ''}
                  onChange={(e) => setCustomText(set.id, idx, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      submitSet(set);
                    }
                  }}
                />
              </div>
            </div>
          );
        })}

        {/* Action footer */}
        <div className="ws-decision-footer">
          <span className="ws-decision-hint">1–{optionCount} select · ↵ confirm</span>
          <button
            className="ws-btn primary ws-decision-confirm"
            onClick={() => submitSet(set)}
          >
            Confirm <span className="ws-decision-confirm-hint">↵</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="ws-inbox-root">
      {pending.length > 0 && (
        <div className="ws-inbox-section ws-inbox-section-decisions">
          {showSectionHeads && (
            <div className="ws-hairline-head ws-inbox-head">
              <span>Decisions Needed</span>
              <span className="ws-hairline-rule" />
              <span className="ws-hairline-count">{pending.length}</span>
            </div>
          )}
          {pending.map((set) => renderSet(set))}
        </div>
      )}

      {attention.length > 0 && (
        <div className="ws-section ws-inbox-section">
          {showSectionHeads && (
            <div className="ws-hairline-head ws-inbox-head">
              <span>Review Requested</span>
              <span className="ws-hairline-rule" />
              <span className="ws-hairline-count">{attention.length}</span>
            </div>
          )}
          {attention.map((item) => (
            <div key={item.id} className="ws-inbox-item ws-inbox-attention">
              <div className="ws-inbox-attention-main">
                <div className="ws-inbox-attention-note">{item.note}</div>
                <div className="ws-inbox-attention-meta">
                  <span className="ws-mono">{item.target}</span>
                  {item.taskId && <span className="ws-inbox-attention-task">{item.taskId}</span>}
                </div>
              </div>
              <div className="ws-inbox-attention-actions">
                <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(item.resolvedPath)}>
                  Open
                </button>
                <button className="ws-btn ws-btn-sm" onClick={() => onDismissAttention(item.id)}>
                  Done
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
