import React, { useEffect, useState } from 'react';
import type { PendingQuestionSet, WorkstreamSnapshot } from '../types';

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

  const setCustomText = (setId: string, qIdx: number, text: string) => {
    setCustom((prev) => ({ ...prev, [setId]: { ...(prev[setId] || {}), [qIdx]: text } }));
  };

  const pickOption = (setId: string, qIdx: number, opt: string) => {
    setSelected((prev) => ({ ...prev, [setId]: { ...(prev[setId] || {}), [qIdx]: opt } }));
  };

  const submitSet = (set: PendingQuestionSet) => {
    const answers = set.questions.map((q, idx) => {
      const c = custom[set.id]?.[idx]?.trim();
      const s = selected[set.id]?.[idx];
      return { header: q.header, question: q.question, answer: c || s || q.options[0] || '' };
    });
    onAnswerQuestion(set, answers);
  };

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
      if (Number.isNaN(digit) || digit < 1 || digit > 4) return;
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
    return <div className="ws-empty">Inbox clear</div>;
  }

  const renderSet = (set: PendingQuestionSet) => {
    // Single-line meta: amber dot + mono taskId + separator + first question header.
    // When a set carries multiple questions, only the first is shown here; each
    // question renders its own full-width title below.
    const metaHeader = set.questions[0]?.header;
    return (
      <div key={set.id} className="ws-inbox-item">
        <div className="ws-inbox-meta">
          <span className="ws-inbox-dot" aria-hidden="true" />
          {set.taskId && <span className="ws-inbox-task">{set.taskId}</span>}
          {set.taskId && metaHeader && <span className="ws-inbox-sep">·</span>}
          {metaHeader && <span className="ws-inbox-meta-label">{metaHeader}</span>}
        </div>
        {set.questions.map((q, idx) => {
          const currentPick = selected[set.id]?.[idx] ?? q.options[0];
          const parsed = q.options.map((opt, i) => parseOption(opt, i));
          const hasCustom = !!custom[set.id]?.[idx]?.trim();
          return (
            <div key={idx} className="ws-inbox-question">
              <div className="ws-inbox-question-title">
                {set.questions.length > 1 && (
                  <span className="ws-inbox-qheader">{q.header}</span>
                )}
                {q.question}
              </div>
              {q.context && <div className="ws-inbox-context">{q.context}</div>}
              <div className="ws-inbox-options" role="radiogroup" aria-label={q.question}>
                {parsed.map((opt) => {
                  const isSelected = !hasCustom && currentPick === opt.raw;
                  return (
                    <button
                      key={opt.raw}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      className={`ws-inbox-option ${isSelected ? 'selected' : ''}`}
                      onClick={() => {
                        setCustomText(set.id, idx, '');
                        pickOption(set.id, idx, opt.raw);
                      }}
                    >
                      <span
                        className={`ws-inbox-option-dot ${isSelected ? 'selected' : ''}`}
                      />
                      <span className="ws-inbox-option-body">
                        {opt.label}
                        {opt.recommended && (
                          <span className="ws-inbox-pill">Recommended</span>
                        )}
                      </span>
                      <span className="ws-inbox-option-key">{opt.shortcut}</span>
                    </button>
                  );
                })}
              </div>
              <input
                className="ws-input ws-inbox-custom"
                placeholder="Custom answer..."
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
          );
        })}
        <div className="ws-inbox-actions">
          <button className="ws-btn primary ws-inbox-confirm" onClick={() => submitSet(set)}>
            Confirm <span className="ws-inbox-confirm-hint">↵</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="ws-inbox-root">
      {pending.length > 0 && (
        <div className="ws-inbox-section ws-inbox-section-decisions">
          <div className="ws-section-title">
            <span>Decisions Needed</span>
            <span>{pending.length}</span>
          </div>
          {pending.map((set) => renderSet(set))}
        </div>
      )}

      {attention.length > 0 && (
        <div className="ws-section ws-inbox-section">
          <div className="ws-section-title">
            <span>Review Requested</span>
            <span>{attention.length}</span>
          </div>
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
