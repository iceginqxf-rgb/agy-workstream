import React, { useEffect, useMemo, useState } from 'react';
import type { MergeMethodUi, PullRequestSummary } from '../types';
import { IconChevronDown, IconPr, IconRefresh, IconSearch } from './Icons';
import { SelectMenu } from './Controls';

interface PrsTabProps {
  loadPrs: (forceRefresh?: boolean) => Promise<{ repo: string | null; prs: PullRequestSummary[] }>;
  onOpenExternal: (url: string) => void;
  onMergePr: (prNumber: number, method: MergeMethodUi, deleteBranch: boolean) => Promise<unknown>;
}

function relativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 14) return `${day}d`;
  return `${Math.floor(day / 7)}w`;
}

const MERGE_METHOD_OPTIONS = [
  { value: 'squash', label: 'Squash', sublabel: 'Squash and merge' },
  { value: 'merge', label: 'Merge', sublabel: 'Create a merge commit' },
  { value: 'rebase', label: 'Rebase', sublabel: 'Rebase and merge' },
];

interface MergeState {
  method: MergeMethodUi;
  confirming: boolean;
  busy: boolean;
}

export function PrsTab({ loadPrs, onOpenExternal, onMergePr }: PrsTabProps) {
  const [prs, setPrs] = useState<PullRequestSummary[]>([]);
  const [repo, setRepo] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [mergeState, setMergeState] = useState<Record<number, MergeState>>({});
  const [mergeError, setMergeError] = useState<string | null>(null);

  const refresh = async (force = false) => {
    setLoading(true);
    try {
      const res = await loadPrs(force);
      setRepo(res.repo);
      setPrs(res.prs);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh(false);
  }, []);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = prs.filter((p) => {
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        String(p.number).includes(q) ||
        p.headRefName.toLowerCase().includes(q)
      );
    });
    return [
      { key: 'OPEN', label: 'Open', items: filtered.filter((p) => p.state === 'OPEN') },
      { key: 'CLOSED', label: 'Closed', items: filtered.filter((p) => p.state === 'CLOSED') },
      { key: 'MERGED', label: 'Merged', items: filtered.filter((p) => p.state === 'MERGED') },
    ].filter((g) => g.items.length > 0);
  }, [prs, query]);

  const canMerge = (pr: PullRequestSummary) => pr.state === 'OPEN' && !pr.isDraft;

  const mergeFor = (prNumber: number): MergeState =>
    mergeState[prNumber] ?? { method: 'squash', confirming: false, busy: false };

  const setMergeFor = (prNumber: number, patch: Partial<MergeState>) => {
    setMergeState((prev) => ({
      ...prev,
      [prNumber]: { ...(prev[prNumber] ?? { method: 'squash', confirming: false, busy: false }), ...patch },
    }));
  };

  const handleMergeClick = async (pr: PullRequestSummary) => {
    const st = mergeFor(pr.number);
    if (st.busy) return;
    if (!st.confirming) {
      setMergeFor(pr.number, { confirming: true });
      return;
    }
    setMergeError(null);
    setMergeFor(pr.number, { busy: true });
    try {
      await onMergePr(pr.number, st.method, true);
      setMergeFor(pr.number, { confirming: false, busy: false });
      await refresh(true);
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : String(err));
      setMergeFor(pr.number, { confirming: false, busy: false });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="ws-toolbar">
        <div className="ws-search-box">
          <IconSearch />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search pull requests..."
          />
        </div>
        <button className="ws-icon-btn" onClick={() => void refresh(true)} title="Refresh PRs">
          <IconRefresh spin={loading} />
        </button>
      </div>

      {mergeError && <div className="ws-notice" style={{ color: 'var(--danger)' }}>{mergeError}</div>}

      {loading && prs.length === 0 ? (
        <div className="ws-empty">Loading pull requests...</div>
      ) : groups.length === 0 ? (
        <div className="ws-empty">
          {repo ? `No pull requests found in ${repo}.` : 'No GitHub repository detected.'}
        </div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 20 }}>
          {groups.map((group) => {
            const isCollapsed = Boolean(collapsed[group.key]);
            return (
              <div key={group.key} style={{ marginBottom: 4 }}>
                <button
                  className="ws-hairline-head"
                  onClick={() => setCollapsed((p) => ({ ...p, [group.key]: !p[group.key] }))}
                >
                  <span>{group.label}</span>
                  <IconChevronDown collapsed={isCollapsed} />
                  <span className="ws-hairline-rule" />
                  <span className="ws-hairline-count">{group.items.length}</span>
                </button>
                {!isCollapsed &&
                  group.items.map((pr) => {
                    const st = mergeFor(pr.number);
                    return (
                      <div
                        key={pr.number}
                        className="ws-pr-row"
                        onClick={() => onOpenExternal(pr.url)}
                        title={`Open PR #${pr.number} on GitHub`}
                      >
                        <span style={{ marginTop: 2, flexShrink: 0 }}>
                          <IconPr state={pr.state} />
                        </span>
                        <div className="ws-pr-main">
                          <div className="ws-pr-title">{pr.title}</div>
                          <div className="ws-pr-sub">
                            {pr.repo} #{pr.number} · {relativeTime(pr.updatedAt)}
                            {pr.isDraft ? ' · Draft' : ''}
                          </div>
                          {canMerge(pr) && (
                            <div
                              className="ws-pr-merge"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <SelectMenu
                                compact
                                value={st.method}
                                options={MERGE_METHOD_OPTIONS}
                                onChange={(v) =>
                                  setMergeFor(pr.number, {
                                    method: v as MergeMethodUi,
                                    confirming: false,
                                  })
                                }
                              />
                              <button
                                type="button"
                                className={`ws-btn ws-btn-sm ${st.confirming ? 'danger' : ''}`}
                                disabled={st.busy}
                                onClick={() => void handleMergeClick(pr)}
                              >
                                {st.busy ? 'Merging…' : st.confirming ? 'Confirm' : 'Merge'}
                              </button>
                              {st.confirming && !st.busy && (
                                <button
                                  type="button"
                                  className="ws-btn ws-btn-sm"
                                  onClick={() => setMergeFor(pr.number, { confirming: false })}
                                >
                                  Cancel
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="ws-pr-side">
                          {(pr.additions > 0 || pr.deletions > 0) && (
                            <span className="ws-pr-diff">
                              <span className="ws-diff-add">+{pr.additions}</span>{' '}
                              <span className="ws-diff-del">-{pr.deletions}</span>
                            </span>
                          )}
                          {pr.ciStatus === 'pass' && <span className="ws-pr-ci pass">✓</span>}
                          {pr.ciStatus === 'fail' && <span className="ws-pr-ci fail">✕</span>}
                          {pr.ciStatus === 'pending' && <span className="ws-pr-ci pending">●</span>}
                        </div>
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
