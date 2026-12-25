import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { AgentSessionTab } from './components/AgentSessionTab';
import { AgentsTab } from './components/AgentsTab';
import { FilesTab } from './components/FilesTab';
import { InboxTab } from './components/InboxTab';
import { MilestoneBar } from './components/MilestoneBar';
import { PrsTab } from './components/PrsTab';
import { ProjectBar } from './components/ProjectBar';
import { SettingsTab } from './components/SettingsTab';
import { TabBar } from './components/TabBar';
import { TasksTab } from './components/TasksTab';
import type {
  BuiltinTabKey,
  DiscoveredProjectItem,
  DynamicTab,
  HandoffRecord,
  MergeMethodUi,
  PendingQuestionSet,
  PullRequestSummary,
  ReasoningEffort,
  TaskStatus,
  WorkerProfileSelection,
  WorkerProvider,
  WorkerRunMeta,
  WorkerTranscript,
  WorkstreamSnapshot,
} from './types';

function createFallbackSnapshot(): WorkstreamSnapshot {
  return {
    state: {
      active: false,
      title: 'Workstream',
      workspaceRoot: '',
      workstreamDir: '',
      rail: { enabled: false, autoSyncOnTaskUpdate: true },
    },
    tasks: [],
    waitingTaskIds: [],
    ledger: {
      progressEstimate: 0,
      current: 'Connecting to Workstream MCP server...',
      history: [],
      updatedAt: new Date().toISOString(),
    },
    workers: [],
    handoffs: {},
    pendingQuestions: [],
    attentionItems: [],
    threads: [],
    sharedFiles: [],
    profiles: {
      defaultProfile: {
        provider: 'droid',
        model: 'custom:magpie/devin/swe-2-flash',
        reasoningEffort: 'high',
      },
      roleOverrides: {},
      autoNotifyOrchestrator: true,
      updatedAt: new Date().toISOString(),
    },
    detectedClis: [],
  };
}

type BufferedInboxAnswer = {
  setId: string;
  taskId?: string | null;
  answers: Array<{ header: string; question: string; answer: string | string[] }>;
};

const DEFAULT_TABS: DynamicTab[] = [
  { id: 'tasks', kind: 'builtin', title: 'Tasks' },
  { id: 'agents', kind: 'builtin', title: 'Agents' },
  { id: 'inbox', kind: 'builtin', title: 'Inbox' },
];

export function App() {
  const appRef = useRef<McpApp | null>(null);
  const boundWorkspaceRef = useRef<string | null>(null);
  const [snapshot, setSnapshot] = useState<WorkstreamSnapshot>(createFallbackSnapshot);
  const [tabs, setTabs] = useState<DynamicTab[]>(DEFAULT_TABS);
  const [activeTabId, setActiveTabId] = useState<string>('tasks');
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [bufferedAnswers, setBufferedAnswers] = useState<BufferedInboxAnswer[]>([]);
  const [discoveredProjects, setDiscoveredProjects] = useState<DiscoveredProjectItem[]>([]);
  const [projectFilter, setProjectFilter] = useState('');

  const wsArg = useCallback((): { workspaceRoot?: string } => {
    return boundWorkspaceRef.current ? { workspaceRoot: boundWorkspaceRef.current } : {};
  }, []);

  const resetProjectScopedUi = useCallback(() => {
    setTabs(DEFAULT_TABS);
    setActiveTabId('tasks');
    setBufferedAnswers([]);
  }, []);

  const applySnapshot = useCallback(
    (snap: WorkstreamSnapshot) => {
      const nextRoot = snap.state?.workspaceRoot || null;
      const prevRoot = boundWorkspaceRef.current;
      if (nextRoot && prevRoot && nextRoot !== prevRoot) {
        resetProjectScopedUi();
      }
      if (nextRoot) {
        boundWorkspaceRef.current = nextRoot;
      }
      setSnapshot(snap);
    },
    [resetProjectScopedUi]
  );

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 3500);
  }, []);

  const notifyOrchestratorForWorker = useCallback(
    async (worker: WorkerRunMeta) => {
      const app = appRef.current;
      if (!app) return;
      try {
        const text = `[Workstream Worker ${worker.status}] \`${worker.taskId}\` — ${worker.workerId} (${worker.provider}/${worker.model}): ${worker.latestActivity || worker.failureReason || 'Finished.'}. Review handoff via list_workers / get_worker_logs and update task status.`;
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text }],
        });
        await app.callServerTool({
          name: 'app_ack_worker_event',
          arguments: { workerId: worker.workerId, ...wsArg() },
        });
        flashNotice(`Sent ${worker.workerId} update to Orchestrator.`);
      } catch {
        // Surface may not support sendMessage
      }
    },
    [flashNotice, wsArg]
  );

  const refreshSnapshot = useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await app.callServerTool({
        name: 'app_get_snapshot',
        arguments: wsArg(),
      });
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        // Worker completion is surfaced to the Orchestrator via the AGY native
        // background task (`node scripts/watch-worker.mjs`), not via chat bubbles.
        // The manual "Report" button still calls notifyOrchestratorForWorker.
        applySnapshot(res.structuredContent as unknown as WorkstreamSnapshot);
      }
    } catch {
      // Ignore transient poll errors
    }
  }, [applySnapshot, wsArg]);

  useEffect(() => {
    const mcpApp = new McpApp({ name: 'Workstream', version: '0.2.0' }, {});
    appRef.current = mcpApp;

    mcpApp.ontoolinput = () => {};
    mcpApp.ontoolresult = (result) => {
      if (result.structuredContent && typeof result.structuredContent === 'object') {
        const candidate = result.structuredContent as Record<string, unknown>;
        if ('tasks' in candidate && 'workers' in candidate && 'state' in candidate) {
          applySnapshot(candidate as unknown as WorkstreamSnapshot);
        }
      }
    };
    mcpApp.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };

    let timer: ReturnType<typeof setInterval> | null = null;
    mcpApp
      .connect()
      .then(() => {
        const ctx = mcpApp.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        void refreshSnapshot();
        timer = setInterval(() => void refreshSnapshot(), 3000);
      })
      .catch(() => {
        // Standalone preview mode
      });

    return () => {
      if (timer) clearInterval(timer);
    };
  }, [refreshSnapshot, applySnapshot]);

  const openBuiltinTab = (key: BuiltinTabKey, title: string) => {
    setTabs((prev) =>
      prev.some((t) => t.id === key) ? prev : [...prev, { id: key, kind: 'builtin', title }]
    );
    setActiveTabId(key);
  };

  const openAgentSession = (worker: WorkerRunMeta) => {
    const tabId = `agent:${worker.workerId}`;
    setTabs((prev) =>
      prev.some((t) => t.id === tabId)
        ? prev
        : [...prev, { id: tabId, kind: 'agent_session', workerId: worker.workerId, title: worker.title }]
    );
    setActiveTabId(tabId);
  };

  const closeTab = (id: string) => {
    if (id === 'tasks' || id === 'agents' || id === 'inbox') return;
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      if (idx < 0) return prev;
      const next = prev.filter((t) => t.id !== id);
      if (activeTabId === id) {
        const fallback = next[Math.max(0, idx - 1)] || next[0];
        if (fallback) setActiveTabId(fallback.id);
      }
      return next;
    });
  };

  const handleOpenFile = async (absPath: string) => {
    const app = appRef.current;
    if (!app) return;
    const uri = absPath.startsWith('file://') ? absPath : `file://${absPath}`;
    try {
      await app.request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        } as unknown as Parameters<McpApp['request']>[0],
        z.object({ isError: z.boolean().optional() }).passthrough()
      );
    } catch {
      flashNotice(`File: ${absPath}`);
    }
  };

  const handleOpenExternal = async (url: string) => {
    const app = appRef.current;
    if (!app) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    try {
      await app.openLink({ url });
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const loadWorkerTranscript = useCallback(
    async (
      workerId: string
    ): Promise<{ worker: WorkerRunMeta; handoff: HandoffRecord | null; transcript: WorkerTranscript } | null> => {
      const app = appRef.current;
      if (!app) return null;
      try {
        const res = await app.callServerTool({
          name: 'app_get_worker_transcript',
          arguments: { workerId, ...wsArg() },
        });
        if (res.structuredContent && typeof res.structuredContent === 'object') {
          return res.structuredContent as unknown as {
            worker: WorkerRunMeta;
            handoff: HandoffRecord | null;
            transcript: WorkerTranscript;
          };
        }
      } catch {
        // Ignore
      }
      return null;
    },
    [wsArg]
  );

  const handleSendWorkerMessage = async (
    workerId: string,
    message: string,
    model?: string,
    reasoningEffort?: ReasoningEffort
  ) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({
      name: 'app_send_worker_message',
      arguments: { workerId, message, model, reasoningEffort, ...wsArg() },
    });
    await refreshSnapshot();
  };

  const loadPrs = useCallback(
    async (forceRefresh = false): Promise<{ repo: string | null; prs: PullRequestSummary[] }> => {
      const app = appRef.current;
      if (!app) return { repo: null, prs: [] };
      try {
        const res = await app.callServerTool({
          name: 'app_list_prs',
          arguments: { forceRefresh, ...wsArg() },
        });
        if (res.structuredContent && typeof res.structuredContent === 'object') {
          return res.structuredContent as unknown as { repo: string | null; prs: PullRequestSummary[] };
        }
      } catch {
        // Ignore
      }
      return { repo: null, prs: [] };
    },
    [wsArg]
  );

  const handleMergePr = useCallback(
    async (prNumber: number, method: MergeMethodUi, deleteBranch: boolean) => {
      const app = appRef.current;
      if (!app) return;
      const res = await app.callServerTool({
        name: 'app_merge_pr',
        arguments: { prNumber, method, deleteBranch, ...wsArg() },
      });
      await refreshSnapshot();
      return res.structuredContent;
    },
    [refreshSnapshot, wsArg]
  );

  const handleUpdateTaskStatus = async (taskId: string, status: TaskStatus) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({
      name: 'app_update_task_status',
      arguments: { taskId, status, ...wsArg() },
    });
    await refreshSnapshot();
  };

  const flushBufferedAnswers = useCallback(
    async (items: BufferedInboxAnswer[]) => {
      const app = appRef.current;
      if (!app) return;
      if (items.length === 0) return;
      try {
        if (items.length === 1) {
          const item = items[0];
          const formatted = item.answers
            .map((a) => `- ${a.header}: ${Array.isArray(a.answer) ? a.answer.join(', ') : a.answer}`)
            .join('\n');
          await app.sendMessage({
            role: 'user',
            content: [
              {
                type: 'text',
                text: `[Answered AskUser ${item.setId}${item.taskId ? ` for \`${item.taskId}\`` : ''}]\n${formatted}`,
              },
            ],
          });
        } else {
          const lines = items.map((item, idx) => {
            const parts = item.answers.map((a) =>
              `${a.header}: ${Array.isArray(a.answer) ? a.answer.join(', ') : a.answer}`
            );
            const head = item.taskId ? `\`${item.taskId}\` · ` : '';
            return `${idx + 1}. ${head}${parts.join('; ')}`;
          });
          await app.sendMessage({
            role: 'user',
            content: [
              {
                type: 'text',
                text: `[Answered ${items.length} Inbox Decisions]\n${lines.join('\n')}`,
              },
            ],
          });
        }
      } catch {
        // Surface may not support sendMessage
      }
      setBufferedAnswers([]);
      flashNotice(
        items.length === 1
          ? `Submitted answer for ${items[0].setId}.`
          : `Sent ${items.length} inbox answers to Orchestrator.`
      );
    },
    [flashNotice]
  );

  // Auto-flush: if all pending questions are gone (e.g. withdrawn externally)
  // while answers are still buffered, send them so they are not lost.
  useEffect(() => {
    if (bufferedAnswers.length === 0) return;
    const stillPending = snapshot.pendingQuestions.filter((q) => q.status === 'pending').length;
    if (stillPending === 0) {
      void flushBufferedAnswers(bufferedAnswers);
    }
  }, [bufferedAnswers, snapshot.pendingQuestions, flushBufferedAnswers]);

  const handleAnswerQuestion = async (
    set: PendingQuestionSet,
    answers: Array<{ header: string; question: string; answer: string | string[] }>
  ) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({
      name: 'app_answer_question',
      arguments: { questionSetId: set.id, answers, ...wsArg() },
    });
    const remainingPending = snapshot.pendingQuestions.filter(
      (q) => q.status === 'pending' && q.id !== set.id
    ).length;
    const nextBuffer = [...bufferedAnswers, { setId: set.id, taskId: set.taskId, answers }];
    if (remainingPending === 0) {
      await flushBufferedAnswers(nextBuffer);
    } else {
      setBufferedAnswers(nextBuffer);
      flashNotice(`Queued answer (${nextBuffer.length} ready).`);
    }
    await refreshSnapshot();
  };

  const handleDismissAttention = async (id: string) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_dismiss_attention', arguments: { id, ...wsArg() } });
    await refreshSnapshot();
  };

  const handleInterrupt = async (workerId: string) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_interrupt_worker', arguments: { workerId, ...wsArg() } });
    flashNotice(`Interrupted ${workerId}.`);
    await refreshSnapshot();
  };

  const handleArchiveWorker = async (workerId: string, archived: boolean) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_archive_worker', arguments: { workerId, archived, ...wsArg() } });
    await refreshSnapshot();
  };

  const handleSaveProfile = async (patch: {
    defaultProfile?: WorkerProfileSelection;
    autoNotifyOrchestrator?: boolean;
  }) => {
    const app = appRef.current;
    if (!app) return;
    setSaving(true);
    try {
      await app.callServerTool({ name: 'app_update_worker_profile', arguments: { ...patch, ...wsArg() } });
      flashNotice('Saved worker CLI settings.');
      await refreshSnapshot();
    } finally {
      setSaving(false);
    }
  };

  const handleTriggerRailSync = async () => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_trigger_rail_sync', arguments: wsArg() });
    flashNotice('GitHub Project sync completed.');
    await refreshSnapshot();
  };

  const handleListGitHubProjects = useCallback(async () => {
    const app = appRef.current;
    if (!app) return { owner: null, repo: null, projects: [] };
    try {
      const res = await app.callServerTool({
        name: 'app_list_github_projects',
        arguments: wsArg(),
      });
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        return res.structuredContent as unknown as {
          owner: string | null;
          repo: string | null;
          projects: Array<{ number: number; title: string; url: string; closed: boolean }>;
        };
      }
    } catch {
      // Ignore
    }
    return { owner: null, repo: null, projects: [] };
  }, []);

  const handleBindGitHubProject = useCallback(async (projectNumber: number) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({
      name: 'app_bind_github_project',
      arguments: { projectNumber, ...wsArg() },
    });
    flashNotice(`Bound GitHub Project #${projectNumber}.`);
    await refreshSnapshot();
  }, [flashNotice, refreshSnapshot]);

  const handleInitWorkstream = async (workspaceRoot: string) => {
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await app.callServerTool({
        name: 'app_init_workstream',
        arguments: { workspaceRoot },
      });
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        const snap = res.structuredContent as unknown as WorkstreamSnapshot;
        boundWorkspaceRef.current = snap.state?.workspaceRoot || workspaceRoot;
        setSnapshot(snap);
      }
      flashNotice('Workstream initialized.');
    } catch {
      flashNotice('Failed to initialize Workstream.');
    }
  };

  const handleSwitchProject = async (workspaceRoot: string) => {
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await app.callServerTool({
        name: 'app_switch_project',
        arguments: { workspaceRoot },
      });
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        const snap = res.structuredContent as unknown as WorkstreamSnapshot;
        boundWorkspaceRef.current = snap.state?.workspaceRoot || workspaceRoot;
        resetProjectScopedUi();
        setSnapshot(snap);
      }
      flashNotice('Switched project.');
    } catch {
      flashNotice('Failed to switch project.');
    }
  };

  const discoverProjects = useCallback(async (): Promise<{ projects: DiscoveredProjectItem[] }> => {
    const app = appRef.current;
    if (!app) return { projects: [] };
    try {
      const res = await app.callServerTool({
        name: 'app_discover_projects',
        arguments: {},
      });
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        const data = res.structuredContent as { projects?: DiscoveredProjectItem[] };
        return { projects: data.projects || [] };
      }
    } catch {
      // Ignore discovery errors
    }
    return { projects: [] };
  }, []);

  const handleRefreshClis = async () => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_detect_clis', arguments: {} });
    await refreshSnapshot();
    flashNotice('Re-scanned local CLIs.');
  };

  const handleInstallCli = async (provider: WorkerProvider) => {
    const app = appRef.current;
    if (!app) return;
    try {
      await app.callServerTool({
        name: 'app_install_cli',
        arguments: { provider, ...wsArg() },
      });
      flashNotice(`Started install for ${provider}.`);
    } catch {
      flashNotice(`Failed to start install for ${provider}.`);
    }
    await refreshSnapshot();
  };

  const inboxCount =
    snapshot.pendingQuestions.filter((q) => q.status === 'pending').length +
    snapshot.attentionItems.filter((a) => !a.dismissed).length;
  const runningCount = snapshot.workers.filter((w) => w.status === 'running').length;
  const waitingCount = snapshot.workers.filter(
    (w) =>
      w.status === 'waiting' ||
      ((w.status === 'completed' || w.status === 'failed') && !w.orchestratorNotified)
  ).length;

  const workerMetaById = new Map(
    snapshot.workers.map((w) => [w.workerId, { provider: w.provider, running: w.status === 'running' }])
  );

  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const knownProjects = snapshot.knownProjects || [];
  const showProjectGate =
    activeTab.kind !== 'agent_session' && activeTab.id !== 'settings' &&
    (!snapshot.state.workspaceRoot || snapshot.state.initialized === false);

  // Load discovered projects once when the no-project gate becomes visible.
  useEffect(() => {
    if (!snapshot.state.workspaceRoot) {
      void discoverProjects().then((res) => setDiscoveredProjects(res.projects));
    }
  }, [snapshot.state.workspaceRoot, discoverProjects]);

  const filteredDiscovered = useMemo(() => {
    const q = projectFilter.trim().toLowerCase();
    if (!q) return discoveredProjects;
    return discoveredProjects.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.workspaceRoot.toLowerCase().includes(q)
    );
  }, [discoveredProjects, projectFilter]);

  return (
    <div className="ws-shell">
      <ProjectBar
        snapshot={snapshot}
        onDiscoverProjects={discoverProjects}
        onSwitchProject={(root) => void handleSwitchProject(root)}
      />
      <TabBar
        tabs={tabs}
        activeTabId={activeTabId}
        runningCount={runningCount}
        waitingCount={waitingCount}
        inboxCount={inboxCount}
        workerMetaById={workerMetaById}
        onSelect={setActiveTabId}
        onOpenBuiltin={openBuiltinTab}
        onCloseTab={closeTab}
      />

      {notice && <div className="ws-notice">{notice}</div>}

      <main className="ws-content">
        {showProjectGate ? (
          <div className="ws-pane-pad">
            {!snapshot.state.workspaceRoot ? (
              <div className="ws-card" style={{ padding: 14 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>No Active Project</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
                  Open a folder in Antigravity or pick a project below.
                </div>
                <div className="ws-search-box" style={{ marginBottom: 10 }}>
                  <input
                    type="text"
                    placeholder="Filter projects or paste path..."
                    value={projectFilter}
                    onChange={(e) => setProjectFilter(e.target.value)}
                  />
                </div>
                {filteredDiscovered.length === 0 ? (
                  <div className="ws-empty" style={{ padding: '8px 0' }}>
                    No projects found. Open a workspace folder to get started.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {filteredDiscovered.filter((p) => p.initialized).length > 0 && (
                      <div>
                        <div className="ws-project-group-label" style={{ marginBottom: 4 }}>Workstream</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {filteredDiscovered.filter((p) => p.initialized).map((p) => (
                            <button
                              key={p.workspaceRoot}
                              type="button"
                              className="ws-select-item"
                              style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                              onClick={() => void handleSwitchProject(p.workspaceRoot)}
                            >
                              <span className="ws-select-item-text">
                                <span className="ws-select-item-label">{p.title}</span>
                                <span className="ws-select-item-sub ws-mono">{p.workspaceRoot}</span>
                              </span>
                              <span className="ws-badge">{p.taskCount} task{p.taskCount === 1 ? '' : 's'}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {filteredDiscovered.filter((p) => !p.initialized).length > 0 && (
                      <div>
                        <div className="ws-project-group-label" style={{ marginBottom: 4 }}>Local Repos</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {filteredDiscovered.filter((p) => !p.initialized).map((p) => (
                            <button
                              key={p.workspaceRoot}
                              type="button"
                              className="ws-select-item"
                              style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                              onClick={() => void handleSwitchProject(p.workspaceRoot)}
                            >
                              <span className="ws-select-item-text">
                                <span className="ws-select-item-label">{p.title}</span>
                                <span className="ws-select-item-sub ws-mono">{p.workspaceRoot}</span>
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="ws-card" style={{ padding: 14 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Initialize Workstream</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 4 }}>
                  {snapshot.state.title}
                </div>
                <div className="ws-mono" style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 10 }}>
                  {snapshot.state.workspaceRoot}
                </div>
                <button
                  type="button"
                  className="ws-btn primary"
                  onClick={() => void handleInitWorkstream(snapshot.state.workspaceRoot)}
                >
                  Initialize Workstream
                </button>
                {knownProjects.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 6 }}>
                      Or switch to a known project
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {knownProjects.slice(0, 4).map((p) => (
                        <button
                          key={p.workspaceRoot}
                          type="button"
                          className="ws-select-item"
                          style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                          onClick={() => void handleSwitchProject(p.workspaceRoot)}
                        >
                          <span className="ws-select-item-text">
                            <span className="ws-select-item-label">{p.title}</span>
                            <span className="ws-select-item-sub ws-mono">{p.workspaceRoot}</span>
                          </span>
                          <span className="ws-badge">{p.taskCount} task{p.taskCount === 1 ? '' : 's'}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : activeTab.kind === 'agent_session' ? (
          <AgentSessionTab
            workerId={activeTab.workerId}
            snapshot={snapshot}
            loadTranscript={loadWorkerTranscript}
            onSendMessage={handleSendWorkerMessage}
            onInterrupt={handleInterrupt}
            onNotifyOrchestrator={notifyOrchestratorForWorker}
            onOpenFile={handleOpenFile}
            onOpenExternal={handleOpenExternal}
            onJumpToTask={() => openBuiltinTab('tasks', 'Tasks')}
          />
        ) : activeTab.id === 'tasks' ? (
          <TasksTab
            snapshot={snapshot}
            onOpenFile={handleOpenFile}
            onOpenExternal={handleOpenExternal}
            onOpenAgentSession={openAgentSession}
            onUpdateTaskStatus={handleUpdateTaskStatus}
            onSyncTasks={handleTriggerRailSync}
          />
        ) : activeTab.id === 'agents' ? (
          <AgentsTab
            snapshot={snapshot}
            onOpenSession={openAgentSession}
            onInterrupt={handleInterrupt}
            onNotifyOrchestrator={notifyOrchestratorForWorker}
            onArchiveWorker={handleArchiveWorker}
          />
        ) : activeTab.id === 'prs' ? (
          <PrsTab loadPrs={loadPrs} onOpenExternal={handleOpenExternal} onMergePr={handleMergePr} />
        ) : activeTab.id === 'files' ? (
          <FilesTab snapshot={snapshot} onOpenFile={handleOpenFile} />
        ) : activeTab.id === 'inbox' ? (
          <InboxTab
            snapshot={snapshot}
            onAnswerQuestion={handleAnswerQuestion}
            onDismissAttention={handleDismissAttention}
            onOpenFile={handleOpenFile}
            bufferedCount={bufferedAnswers.length}
            onFlushBuffered={() => void flushBufferedAnswers(bufferedAnswers)}
          />
        ) : (
          <div className="ws-pane-pad">
            <SettingsTab
              snapshot={snapshot}
              onSaveProfile={handleSaveProfile}
              onTriggerRailSync={handleTriggerRailSync}
              onRefreshClis={handleRefreshClis}
              onInstallCli={handleInstallCli}
              onListGitHubProjects={handleListGitHubProjects}
              onBindGitHubProject={handleBindGitHubProject}
              onSwitchProject={(root) => void handleSwitchProject(root)}
              saving={saving}
            />
          </div>
        )}
      </main>

      <MilestoneBar snapshot={snapshot} onOpenAgentSession={openAgentSession} />
    </div>
  );
}
