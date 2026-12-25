import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DiscoveredProjectItem, WorkstreamSnapshot } from '../types';
import { IconCheck, IconChevronDown, IconSearch } from './Icons';

interface ProjectBarProps {
  snapshot: WorkstreamSnapshot;
  onDiscoverProjects: () => Promise<{ projects: DiscoveredProjectItem[] }>;
  onSwitchProject: (workspaceRoot: string) => void;
}

function shortenPath(p: string): string {
  if (!p) return '';
  const home = typeof process !== 'undefined' && process.env?.HOME ? process.env.HOME : '';
  if (home && p.startsWith(home)) return `~${p.slice(home.length)}`;
  const parts = p.split('/').filter(Boolean);
  if (parts.length <= 3) return p;
  return `…/${parts.slice(-2).join('/')}`;
}

function isPathLike(value: string): boolean {
  const v = value.trim();
  return v.startsWith('/') || v.startsWith('~');
}

export function ProjectBar({ snapshot, onDiscoverProjects, onSwitchProject }: ProjectBarProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [projects, setProjects] = useState<DiscoveredProjectItem[]>([]);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const workspaceRoot = snapshot.state?.workspaceRoot || '';
  const title = snapshot.state?.title || 'Workstream';
  const initialized = snapshot.state?.initialized !== false && Boolean(workspaceRoot);
  const displayName = workspaceRoot ? title : 'Select project';

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const res = await onDiscoverProjects();
      setProjects(res.projects || []);
    } catch {
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }, [onDiscoverProjects]);

  useEffect(() => {
    if (!open) return;
    void loadProjects();
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    setTimeout(() => searchRef.current?.focus(), 20);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, loadProjects]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.workspaceRoot.toLowerCase().includes(q)
    );
  }, [projects, query]);

  const workstreamProjects = filtered.filter((p) => p.initialized);
  const localRepos = filtered.filter((p) => !p.initialized);

  const handleSelect = useCallback(
    (root: string) => {
      onSwitchProject(root);
      setOpen(false);
      setQuery('');
    },
    [onSwitchProject]
  );

  const handleSearchSubmit = useCallback(() => {
    const v = query.trim();
    if (!v) return;
    if (isPathLike(v)) {
      handleSelect(v);
      return;
    }
    if (filtered.length === 1) {
      handleSelect(filtered[0].workspaceRoot);
    }
  }, [query, filtered, handleSelect]);

  return (
    <div className="ws-projectbar" ref={wrapRef}>
      <button
        type="button"
        className="ws-project-trigger"
        onClick={() => setOpen((o) => !o)}
        title={workspaceRoot || undefined}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.75 }}>
          <path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.4 1.6H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.5z" />
        </svg>
        <span className="ws-project-name">{displayName}</span>
        <IconChevronDown collapsed={!open} />
      </button>

      {workspaceRoot && !initialized && (
        <span className="ws-project-tag">Not initialized</span>
      )}

      {open && (
        <div className="ws-project-popover">
          <div className="ws-project-search">
            <IconSearch />
            <input
              ref={searchRef}
              type="text"
              placeholder="Filter projects or paste path..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSearchSubmit();
              }}
            />
          </div>

          <div className="ws-project-list">
            {loading && projects.length === 0 ? (
              <div className="ws-project-empty">Scanning…</div>
            ) : filtered.length === 0 ? (
              <div className="ws-project-empty">No projects found</div>
            ) : (
              <>
                {workstreamProjects.length > 0 && (
                  <div className="ws-project-group">
                    <div className="ws-project-group-label">Workstream</div>
                    {workstreamProjects.map((p) => {
                      const isActive = p.workspaceRoot === workspaceRoot;
                      return (
                        <button
                          key={p.workspaceRoot}
                          type="button"
                          className={`ws-project-item ${isActive ? 'active' : ''}`}
                          onClick={() => handleSelect(p.workspaceRoot)}
                          title={p.workspaceRoot}
                        >
                          <span className="ws-project-item-text">
                            <span className="ws-project-item-label">{p.title}</span>
                            <span className="ws-project-item-sub">{shortenPath(p.workspaceRoot)}</span>
                          </span>
                          {p.taskCount > 0 && (
                            <span className="ws-project-item-badge">{p.taskCount}</span>
                          )}
                          {isActive && <IconCheck />}
                        </button>
                      );
                    })}
                  </div>
                )}

                {localRepos.length > 0 && (
                  <div className="ws-project-group">
                    <div className="ws-project-group-label">Local Repos</div>
                    {localRepos.map((p) => (
                      <button
                        key={p.workspaceRoot}
                        type="button"
                        className="ws-project-item"
                        onClick={() => handleSelect(p.workspaceRoot)}
                        title={p.workspaceRoot}
                      >
                        <span className="ws-project-item-text">
                          <span className="ws-project-item-label">{p.title}</span>
                          <span className="ws-project-item-sub">{shortenPath(p.workspaceRoot)}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
