import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MergeMethodUi, PullRequestSummary } from '../types';
import { useI18n, type MessageKey } from '../i18n';
import { IconCheck, IconChevronDown, IconPr, IconRefresh, IconSearch } from './Icons';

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

const MERGE_METHOD_KEYS: Record<MergeMethodUi, { labelKey: MessageKey; subKey: MessageKey }> = {
  squash: { labelKey: 'prs.method.squash', subKey: 'prs.method.squashSub' },
  merge: { labelKey: 'prs.method.merge', subKey: 'prs.method.mergeSub' },
  rebase: { labelKey: 'prs.method.rebase', subKey: 'prs.method.rebaseSub' },
};

interface MergeState {
  method: MergeMethodUi;
  busy: boolean;
}

const DEFAULT_MERGE: MergeState = { method: 'squash', busy: false };

interface MergeSplitButtonProps {
  state?: MergeState;
  onSelect: (method: MergeMethodUi) => void;
  onMerge: (method: MergeMethodUi) => void;
}

export function MergeMethodOptions({ method, onSelect }: {
  method: MergeMethodUi;
  onSelect: (method: MergeMethodUi) => void;
}) {
  const { t } = useI18n();
  return (Object.keys(MERGE_METHOD_KEYS) as MergeMethodUi[]).map((value) => {
    const { labelKey, subKey } = MERGE_METHOD_KEYS[value];
    const selected = method === value;
    return (
      <button
        key={value}
        type="button"
        className={`ws-select-item${selected ? ' selected' : ''}`}
        title={t(subKey)}
        aria-pressed={selected}
        onClick={() => onSelect(value)}
      >
        <span className="ws-select-item-text">
          <span className="ws-select-item-label">{t(labelKey)}</span>
          <span className="ws-select-item-sub">{t(subKey)}</span>
        </span>
        {selected && <span className="ws-select-check"><IconCheck /></span>}
      </button>
    );
  });
}

export function MergeSplitButton({ state = DEFAULT_MERGE, onSelect, onMerge }: MergeSplitButtonProps) {
  const { t } = useI18n();
  const { method, busy } = state;
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<'down' | 'up'>('down');
  const split = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = t(MERGE_METHOD_KEYS[method].labelKey);
  const chooseMethod = t('prs.chooseMethod', { method: current });

  useLayoutEffect(() => {
    if (!open || !menu.current || !split.current) return;
    const { top, bottom } = split.current.getBoundingClientRect();
    const below = window.innerHeight - bottom;
    setPlacement(below < menu.current.offsetHeight + 4 && top > below ? 'up' : 'down');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (e: Event) => {
      const target = e.target as Node;
      if (!split.current?.contains(target) && !menu.current?.contains(target)) setOpen(false);
    };
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', dismiss);
    };
  }, [open]);

  return (
    <div className="ws-pr-merge">
      <div className="ws-pr-split" ref={split} aria-busy={busy} onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          title={current}
          disabled={busy}
          onClick={() => {
            setOpen(false);
            onMerge(method);
          }}
        >
          {busy && <IconRefresh spin />}
          {busy ? t('prs.merging') : t('prs.merge')}
        </button>
        <button
          type="button"
          ref={toggle}
          className="ws-pr-toggle"
          aria-label={chooseMethod}
          title={chooseMethod}
          aria-expanded={open}
          disabled={busy}
          onClick={() => setOpen(!open)}
        >
          <IconChevronDown />
        </button>
      </div>
      {open && (
        <div
          className={`ws-select-menu ${placement}`}
          ref={menu}
          role="group"
          aria-label={chooseMethod}
          onClick={(e) => e.stopPropagation()}
        >
          <MergeMethodOptions
            method={method}
            onSelect={(value) => {
              onSelect(value);
              setOpen(false);
              toggle.current?.focus();
            }}
          />
        </div>
      )}
    </div>
  );
}

export function PrsTab({ loadPrs, onOpenExternal, onMergePr }: PrsTabProps) {
  const { t } = useI18n();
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
      { key: 'OPEN', label: t('prs.group.open'), items: filtered.filter((p) => p.state === 'OPEN') },
      { key: 'CLOSED', label: t('prs.group.closed'), items: filtered.filter((p) => p.state === 'CLOSED') },
      { key: 'MERGED', label: t('prs.group.merged'), items: filtered.filter((p) => p.state === 'MERGED') },
    ].filter((g) => g.items.length > 0);
  }, [prs, query, t]);

  const canMerge = (pr: PullRequestSummary) => pr.state === 'OPEN' && !pr.isDraft;

  const setMergeFor = (prNumber: number, patch: Partial<MergeState>) => {
    setMergeState((prev) => ({
      ...prev,
      [prNumber]: { ...(prev[prNumber] ?? DEFAULT_MERGE), ...patch },
    }));
  };

  const handleMergeClick = async (prNumber: number, method: MergeMethodUi) => {
    if (mergeState[prNumber]?.busy) return;
    setMergeError(null);
    setMergeFor(prNumber, { busy: true });
    try {
      await onMergePr(prNumber, method, true);
      await refresh(true);
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : String(err));
    } finally {
      setMergeFor(prNumber, { busy: false });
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
            placeholder={t('prs.searchPlaceholder')}
          />
        </div>
        <button className="ws-icon-btn" onClick={() => void refresh(true)} title={t('prs.refresh')}>
          <IconRefresh spin={loading} />
        </button>
      </div>

      {mergeError && <div className="ws-notice" style={{ color: 'var(--danger)', overflowWrap: 'anywhere' }}>{mergeError}</div>}

      {loading && prs.length === 0 ? (
        <div className="ws-empty">{t('prs.loading')}</div>
      ) : groups.length === 0 ? (
        <div className="ws-empty">
          {repo ? t('prs.emptyRepo', { repo }) : t('prs.empty')}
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
                    return (
                      <div
                        key={pr.number}
                        className="ws-pr-row"
                        onClick={() => onOpenExternal(pr.url)}
                        title={t('prs.openPr', { number: pr.number })}
                      >
                        <span style={{ marginTop: 2, flexShrink: 0 }}>
                          <IconPr state={pr.state} />
                        </span>
                        <div className="ws-pr-main">
                          <div className="ws-pr-title">{pr.title}</div>
                          <div className="ws-pr-sub">
                            {pr.repo} #{pr.number} · {relativeTime(pr.updatedAt)}
                            {pr.isDraft ? ` · ${t('prs.draft')}` : ''}
                          </div>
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
                        {canMerge(pr) && (
                          <MergeSplitButton
                            state={mergeState[pr.number]}
                            onSelect={(method) => setMergeFor(pr.number, { method })}
                            onMerge={(method) => void handleMergeClick(pr.number, method)}
                          />
                        )}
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
