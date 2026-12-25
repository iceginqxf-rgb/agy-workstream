import React, { useEffect, useMemo, useState } from 'react';
import type { PullRequestSummary } from '../types';
import { IconChevronDown, IconPr, IconRefresh, IconSearch } from './Icons';

interface PrsTabProps {
  loadPrs: (forceRefresh?: boolean) => Promise<{ repo: string | null; prs: PullRequestSummary[] }>;
  onOpenExternal: (url: string) => void;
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

export function PrsTab({ loadPrs, onOpenExternal }: PrsTabProps) {
  const [prs, setPrs] = useState<PullRequestSummary[]>([]);
  const [repo, setRepo] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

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
                  className="ws-group-header"
                  onClick={() => setCollapsed((p) => ({ ...p, [group.key]: !p[group.key] }))}
                >
                  <span style={{ opacity: 0.7 }}>
                    <IconChevronDown />
                  </span>
                  <span>{group.label}</span>
                  <span className="ws-group-count">{group.items.length}</span>
                </button>
                {!isCollapsed &&
                  group.items.map((pr) => (
                    <div
                      key={pr.number}
                      className="ws-pr-row"
                      onClick={() => onOpenExternal(pr.url)}
                      title={`Open PR #${pr.number} on GitHub`}
                    >
                      <span style={{ marginTop: 2 }}>
                        <IconPr state={pr.state} />
                      </span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {pr.title}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
                          {pr.repo} #{pr.number} · {relativeTime(pr.updatedAt)}
                          {pr.isDraft ? ' · Draft' : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, marginTop: 2 }}>
                        {(pr.additions > 0 || pr.deletions > 0) && (
                          <span>
                            <span className="ws-diff-add">+{pr.additions}</span>{' '}
                            <span className="ws-diff-del">-{pr.deletions}</span>
                          </span>
                        )}
                        {pr.ciStatus === 'pass' && <span style={{ color: 'var(--success)', fontSize: 11 }}>✓</span>}
                        {pr.ciStatus === 'fail' && <span style={{ color: 'var(--danger)', fontSize: 11 }}>✕</span>}
                        {pr.ciStatus === 'pending' && <span style={{ color: 'var(--warning)', fontSize: 11 }}>●</span>}
                      </div>
                    </div>
                  ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
