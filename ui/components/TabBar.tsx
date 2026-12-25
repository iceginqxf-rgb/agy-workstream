import React, { useEffect, useRef, useState } from 'react';
import type { BuiltinTabKey, DynamicTab, WorkerProvider } from '../types';
import {
  AgentBrandIcon,
  IconAgents,
  IconClose,
  IconFile,
  IconInbox,
  IconPlus,
  IconPr,
  IconSettings,
  IconTasks,
  IconThreads,
} from './Icons';

interface TabBarProps {
  tabs: DynamicTab[];
  activeTabId: string;
  runningCount: number;
  waitingCount: number;
  inboxCount: number;
  workerMetaById?: Map<string, { provider: WorkerProvider; running: boolean }>;
  onSelect: (id: string) => void;
  onOpenBuiltin: (key: BuiltinTabKey, title: string) => void;
  onCloseTab: (id: string) => void;
}

const MENU_ITEMS: Array<{
  key: BuiltinTabKey;
  title: string;
  description: string;
  icon: React.ReactNode;
}> = [
  { key: 'tasks', title: 'Tasks', description: 'What the workstream is working on', icon: <IconTasks /> },
  { key: 'agents', title: 'Agents', description: 'Agents the orchestrator delegated', icon: <IconAgents /> },
  { key: 'prs', title: 'PRs', description: 'Every PR opened by the repository', icon: <IconPr /> },
  { key: 'files', title: 'Files', description: 'Workstream files, plans, and outputs', icon: <IconFile /> },
  { key: 'inbox', title: 'Inbox', description: 'Decisions and reviews waiting on you', icon: <IconInbox /> },
  { key: 'threads', title: 'Threads', description: 'Orchestrator updates and ledger progress', icon: <IconThreads /> },
  { key: 'settings', title: 'Settings', description: 'Worker CLI, model, effort, and Rail sync', icon: <IconSettings /> },
];

export function TabBar({
  tabs,
  activeTabId,
  runningCount,
  waitingCount,
  inboxCount,
  workerMetaById,
  onSelect,
  onOpenBuiltin,
  onCloseTab,
}: TabBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  const openIds = new Set(tabs.map((t) => t.id));

  const renderIcon = (tab: DynamicTab) => {
    if (tab.kind === 'agent_session') {
      const meta = workerMetaById?.get(tab.workerId);
      if (meta) {
        return <AgentBrandIcon provider={meta.provider} running={meta.running} size={14} />;
      }
      return <IconAgents />;
    }
    switch (tab.id) {
      case 'tasks': return <IconTasks />;
      case 'agents': return <IconAgents />;
      case 'prs': return <IconPr />;
      case 'files': return <IconFile />;
      case 'inbox': return <IconInbox />;
      case 'threads': return <IconThreads />;
      case 'settings': return <IconSettings />;
    }
  };

  return (
    <div className="ws-topbar">
      <div className="ws-tabstrip" role="tablist">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const canClose = tab.id !== 'tasks' && tab.id !== 'agents' && tab.id !== 'inbox';
          const badge =
            tab.id === 'agents' && waitingCount > 0
              ? { count: waitingCount, tone: 'warn' }
              : tab.id === 'agents' && runningCount > 0
                ? { count: runningCount, tone: 'ok' }
                : tab.id === 'inbox' && inboxCount > 0
                  ? { count: inboxCount, tone: 'warn' }
                  : null;
          return (
            <div
              key={tab.id}
              className={`ws-dtab ${isActive ? 'active' : ''}`}
              onClick={() => onSelect(tab.id)}
              role="tab"
              aria-selected={isActive}
              title={tab.title}
            >
              <span className="ws-dtab-icon">{renderIcon(tab)}</span>
              <span className="ws-dtab-label">{tab.title}</span>
              {badge && <span className={`ws-badge ${badge.tone}`}>{badge.count}</span>}
              {canClose && (
                <button
                  className="ws-dtab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  title="Close tab"
                >
                  <IconClose />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="ws-plus-wrap" ref={menuRef}>
        <button
          className={`ws-icon-btn ${menuOpen ? 'active' : ''}`}
          onClick={() => setMenuOpen((o) => !o)}
          title="Open view"
        >
          <IconPlus />
        </button>

        {menuOpen && (
          <div className="ws-popover">
            {MENU_ITEMS.map((item) => {
              const isOpen = openIds.has(item.key);
              return (
                <button
                  key={item.key}
                  className="ws-popover-item"
                  onClick={() => {
                    onOpenBuiltin(item.key, item.title);
                    setMenuOpen(false);
                  }}
                >
                  <span className="ws-popover-icon">{item.icon}</span>
                  <span className="ws-popover-text">
                    <span className="ws-popover-title">
                      {item.title}
                      {item.key === 'inbox' && inboxCount > 0 && (
                        <span className="ws-badge warn" style={{ marginLeft: 5 }}>{inboxCount}</span>
                      )}
                    </span>
                    <span className="ws-popover-desc">{item.description}</span>
                  </span>
                  {isOpen && <span className="ws-popover-open">OPEN</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
