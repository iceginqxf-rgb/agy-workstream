import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { AgentsTab } from './components/AgentsTab';
import { InboxTab } from './components/InboxTab';
import { SettingsTab } from './components/SettingsTab';
import { TasksTab } from './components/TasksTab';
import { ThreadsLedgerTab } from './components/ThreadsLedgerTab';
import type {
  PendingQuestionSet,
  WorkerProfileSelection,
  WorkerRunMeta,
  WorkstreamSnapshot,
} from './types';

type TabKey = 'tasks' | 'agents' | 'inbox' | 'threads' | 'settings';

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
    detectedClis: [
      {
        provider: 'codex',
        label: 'Codex CLI',
        binary: 'codex',
        available: true,
        path: 'codex',
        suggestedModels: ['gpt-5-codex', 'gpt-5', 'o3'],
        supportsResume: true,
        supportsOutputSchema: true,
      },
      {
        provider: 'droid',
        label: 'Factory Droid CLI',
        binary: 'droid',
        available: true,
        path: 'droid',
        suggestedModels: ['claude-opus-5-5', 'claude-sonnet-4-5'],
        supportsResume: true,
        supportsOutputSchema: false,
      },
      {
        provider: 'pi',
        label: 'Pi CLI',
        binary: 'pi',
        available: false,
        path: null,
        suggestedModels: ['deepseek/deepseek-reasoner', 'deepseek/deepseek-chat'],
        supportsResume: true,
        supportsOutputSchema: false,
      },
      {
        provider: 'claude',
        label: 'Claude Code CLI',
        binary: 'claude',
        available: false,
        path: null,
        suggestedModels: ['sonnet', 'opus'],
        supportsResume: true,
        supportsOutputSchema: false,
      },
      {
        provider: 'antigravity',
        label: 'Antigravity Subagent',
        binary: null,
        available: true,
        path: 'builtin',
        suggestedModels: ['inherit', 'flash', 'pro'],
        supportsResume: true,
        supportsOutputSchema: false,
      },
    ],
  };
}

export function App() {
  const appRef = useRef<McpApp | null>(null);
  const notifiedRef = useRef<Set<string>>(new Set());
  const [snapshot, setSnapshot] = useState<WorkstreamSnapshot>(createFallbackSnapshot);
  const [tab, setTab] = useState<TabKey>('tasks');
  const [notice, setNotice] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [saving, setSaving] = useState(false);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 3500);
  }, []);

  const notifyOrchestratorForWorker = useCallback(async (worker: WorkerRunMeta) => {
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
        arguments: { workerId: worker.workerId },
      });
      flashNotice(`Sent ${worker.workerId} update to Orchestrator.`);
    } catch {
      // Host may not advertise message capability on global surface
    }
  }, [flashNotice]);

  const refreshSnapshot = useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await app.callServerTool({
        name: 'app_get_snapshot',
        arguments: {},
      });
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        const next = res.structuredContent as unknown as WorkstreamSnapshot;
        setSnapshot(next);

        if (next.profiles.autoNotifyOrchestrator) {
          for (const w of next.workers) {
            if (
              (w.status === 'completed' || w.status === 'failed') &&
              !w.orchestratorNotified &&
              !notifiedRef.current.has(w.workerId)
            ) {
              notifiedRef.current.add(w.workerId);
              void notifyOrchestratorForWorker(w);
            }
          }
        }
      }
    } catch {
      // Ignore transient polling error
    }
  }, [notifyOrchestratorForWorker]);

  useEffect(() => {
    const mcpApp = new McpApp({ name: 'Workstream', version: '0.1.0' }, {});
    appRef.current = mcpApp;

    // Register handlers BEFORE connecting so no notification is missed.
    mcpApp.ontoolinput = () => {};
    mcpApp.ontoolresult = (result) => {
      if (result.structuredContent && typeof result.structuredContent === 'object') {
        const candidate = result.structuredContent as Record<string, unknown>;
        if ('tasks' in candidate && 'workers' in candidate && 'state' in candidate) {
          setSnapshot(candidate as unknown as WorkstreamSnapshot);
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
        setConnected(true);
        const ctx = mcpApp.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        void refreshSnapshot();
        timer = setInterval(() => void refreshSnapshot(), 3000);
      })
      .catch(() => {
        setConnected(false);
      });

    return () => {
      if (timer) clearInterval(timer);
    };
  }, [refreshSnapshot]);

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
      flashNotice(`File path: ${absPath}`);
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

  const handleAnswerQuestion = async (
    set: PendingQuestionSet,
    answers: Array<{ header: string; question: string; answer: string | string[] }>
  ) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({
      name: 'app_answer_question',
      arguments: { questionSetId: set.id, answers },
    });
    try {
      const formatted = answers.map((a) => `- ${a.header}: ${Array.isArray(a.answer) ? a.answer.join(', ') : a.answer}`).join('\n');
      await app.sendMessage({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `[Answered AskUser ${set.id}${set.taskId ? ` for \`${set.taskId}\`` : ''}]\n${formatted}`,
          },
        ],
      });
    } catch {
      // Surface may not support sendMessage (e.g. global view)
    }
    flashNotice(`Submitted answer for ${set.id}.`);
    await refreshSnapshot();
  };

  const handleDismissAttention = async (id: string) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_dismiss_attention', arguments: { id } });
    await refreshSnapshot();
  };

  const handleInterrupt = async (workerId: string) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_interrupt_worker', arguments: { workerId } });
    flashNotice(`Interrupted ${workerId}.`);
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
      await app.callServerTool({ name: 'app_update_worker_profile', arguments: patch });
      flashNotice('Saved worker CLI settings.');
      await refreshSnapshot();
    } finally {
      setSaving(false);
    }
  };

  const handleTriggerRailSync = async () => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_trigger_rail_sync', arguments: {} });
    flashNotice('Rail GitHub Project sync completed.');
    await refreshSnapshot();
  };

  const handleRefreshClis = async () => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_detect_clis', arguments: {} });
    await refreshSnapshot();
    flashNotice('Re-scanned local CLIs.');
  };

  const inboxCount =
    snapshot.pendingQuestions.filter((q) => q.status === 'pending').length +
    snapshot.attentionItems.filter((a) => !a.dismissed).length;
  const runningCount = snapshot.workers.filter((w) => w.status === 'running').length;

  return (
    <div className="ws-shell">
      <header className="ws-header">
        <div className="ws-title-group">
          <h1 className="ws-title">{snapshot.state.title}</h1>
          <div className="ws-subtitle">
            <span className={`ws-live-dot ${connected ? '' : 'idle'}`} />
            <span>
              {connected ? (runningCount > 0 ? `${runningCount} running` : 'Live') : 'Standalone'}
            </span>
            <span>· {snapshot.tasks.length} tasks</span>
            <span>· {snapshot.profiles.defaultProfile.provider}</span>
          </div>
        </div>
        <button className="ws-btn ws-btn-sm" onClick={() => void refreshSnapshot()}>
          Refresh
        </button>
      </header>

      <nav className="ws-tabs" role="tablist">
        <button
          className={`ws-tab ${tab === 'tasks' ? 'active' : ''}`}
          onClick={() => setTab('tasks')}
        >
          Tasks <span className="ws-badge">{snapshot.tasks.length}</span>
        </button>
        <button
          className={`ws-tab ${tab === 'agents' ? 'active' : ''}`}
          onClick={() => setTab('agents')}
        >
          Agents{' '}
          <span className={`ws-badge ${runningCount > 0 ? 'ok' : ''}`}>
            {snapshot.workers.length}
          </span>
        </button>
        <button
          className={`ws-tab ${tab === 'inbox' ? 'active' : ''}`}
          onClick={() => setTab('inbox')}
        >
          Inbox{' '}
          {inboxCount > 0 && <span className="ws-badge warn">{inboxCount}</span>}
        </button>
        <button
          className={`ws-tab ${tab === 'threads' ? 'active' : ''}`}
          onClick={() => setTab('threads')}
        >
          Threads
        </button>
        <button
          className={`ws-tab ${tab === 'settings' ? 'active' : ''}`}
          onClick={() => setTab('settings')}
        >
          Settings
        </button>
      </nav>

      <main className="ws-content">
        {notice && <div className="ws-notice">{notice}</div>}
        {tab === 'tasks' && (
          <TasksTab
            snapshot={snapshot}
            onOpenFile={handleOpenFile}
            onOpenExternal={handleOpenExternal}
          />
        )}
        {tab === 'agents' && (
          <AgentsTab
            snapshot={snapshot}
            onInterrupt={handleInterrupt}
            onNotifyOrchestrator={notifyOrchestratorForWorker}
          />
        )}
        {tab === 'inbox' && (
          <InboxTab
            snapshot={snapshot}
            onAnswerQuestion={handleAnswerQuestion}
            onDismissAttention={handleDismissAttention}
            onOpenFile={handleOpenFile}
          />
        )}
        {tab === 'threads' && (
          <ThreadsLedgerTab
            snapshot={snapshot}
            onOpenFile={handleOpenFile}
            onJumpToTasks={() => setTab('tasks')}
          />
        )}
        {tab === 'settings' && (
          <SettingsTab
            snapshot={snapshot}
            onSaveProfile={handleSaveProfile}
            onTriggerRailSync={handleTriggerRailSync}
            onRefreshClis={handleRefreshClis}
            saving={saving}
          />
        )}
      </main>
    </div>
  );
}
