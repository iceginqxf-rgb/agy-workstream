import React, { useState } from 'react';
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

  if (pending.length === 0 && attention.length === 0) {
    return (
      <div className="ws-empty">
        <p style={{ margin: '0 0 6px', fontWeight: 500 }}>Inbox is clear</p>
        <p style={{ margin: 0 }}>
          Non-blocking AskUser decisions and document review requests will appear here.
        </p>
      </div>
    );
  }

  const pickOption = (setId: string, qIdx: number, opt: string) => {
    setSelected((prev) => ({ ...prev, [setId]: { ...(prev[setId] || {}), [qIdx]: opt } }));
  };

  const setCustomText = (setId: string, qIdx: number, text: string) => {
    setCustom((prev) => ({ ...prev, [setId]: { ...(prev[setId] || {}), [qIdx]: text } }));
  };

  const submitSet = (set: PendingQuestionSet) => {
    const answers = set.questions.map((q, idx) => {
      const c = custom[set.id]?.[idx]?.trim();
      const s = selected[set.id]?.[idx];
      return { header: q.header, question: q.question, answer: c || s || q.options[0] || '' };
    });
    onAnswerQuestion(set, answers);
  };

  return (
    <div>
      {pending.length > 0 && (
        <div className="ws-section">
          <div className="ws-section-title">
            <span>Decisions Needed</span>
            <span>{pending.length}</span>
          </div>
          {pending.map((set) => (
            <div key={set.id} className="ws-card">
              <div className="ws-card-meta" style={{ marginTop: 0, marginBottom: 6 }}>
                <span className="ws-badge warn">Waiting on You</span>
                {set.taskId && <span className="ws-chip">{set.taskId}</span>}
                <span className="ws-mono">{set.id}</span>
              </div>
              {set.questions.map((q, idx) => {
                const currentPick = selected[set.id]?.[idx] ?? q.options[0];
                return (
                  <div key={idx} style={{ marginBottom: 10 }}>
                    <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 3 }}>
                      <span className="ws-badge" style={{ marginRight: 6 }}>{q.header}</span>
                      {q.question}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 6 }}>
                      {q.context}
                    </div>
                    {q.options.map((opt) => (
                      <label
                        key={opt}
                        className={`ws-option ${!custom[set.id]?.[idx] && currentPick === opt ? 'selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name={`${set.id}-${idx}`}
                          checked={!custom[set.id]?.[idx] && currentPick === opt}
                          onChange={() => {
                            setCustomText(set.id, idx, '');
                            pickOption(set.id, idx, opt);
                          }}
                        />
                        <span>{opt}</span>
                      </label>
                    ))}
                    <input
                      className="ws-input"
                      placeholder="Or write a custom answer..."
                      value={custom[set.id]?.[idx] || ''}
                      onChange={(e) => setCustomText(set.id, idx, e.target.value)}
                    />
                  </div>
                );
              })}
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button className="ws-btn primary" onClick={() => submitSet(set)}>
                  Submit Answer & Wake Orchestrator
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {attention.length > 0 && (
        <div className="ws-section">
          <div className="ws-section-title">
            <span>Review Requested</span>
            <span>{attention.length}</span>
          </div>
          {attention.map((item) => (
            <div key={item.id} className="ws-card">
              <div className="ws-card-row">
                <div>
                  <div style={{ fontWeight: 500 }}>{item.note}</div>
                  <div className="ws-card-meta">
                    <span className="ws-mono">{item.target}</span>
                    {item.taskId && <span className="ws-chip">{item.taskId}</span>}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(item.resolvedPath)}>
                    Open
                  </button>
                  <button className="ws-btn ws-btn-sm" onClick={() => onDismissAttention(item.id)}>
                    Done
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
