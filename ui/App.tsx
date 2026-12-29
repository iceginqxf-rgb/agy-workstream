import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { I18nProvider, resolveEffectiveLocale, translate, type UiLanguagePreference } from './i18n';
import { AgentSessionTab } from './components/AgentSessionTab';
import { AgentsTab } from './components/AgentsTab';
import { FilesTab } from './components/FilesTab';
import { InboxTab } from './components/InboxTab';
import { IconCheck } from './components/Icons';
import { KnownProjectList } from './components/KnownProjectList';
import { FileDialog } from './components/FileDialog';
import { MilestoneBar } from './components/MilestoneBar';
import { PrsTab } from './components/PrsTab';
import { SettingsTab } from './components/SettingsTab';
import { TabBar } from './components/TabBar';
import { TasksTab } from './components/TasksTab';
import type {
  BuiltinTabKey,
  DelegationMode,
  DynamicTab,
  HandoffRecord,
  MergeAndVerifyResult,
  MergeMethodUi,
  PendingQuestionSet,
  PullRequestSummary,
  ReasoningEffort,
  TaskStatus,
  WorkerProfileSelection,
  WorkerProvider,
  WorkerRole,
  WorkerRunMeta,
  WorkerTranscript,
  WorkstreamSnapshot,
} from './types';
import { countActiveAgents, getWaveState } from './utils/agent-groups';
import { ClaudeAppHost, inClaude, isLocalPage, LocalPageHost, type SidebarHost } from './utils/page-host';
import { createFallbackSnapshot } from './utils/fallback-snapshot';
import { resolveBackendAction, unhandledAnswers, type BackendAction } from './utils/inbox-actions';
import {
  answersMessage,
  mergeAndVerifyTarget,
  mergeFailureSummary,
  workerReportMessage,
  type BufferedInboxAnswer,
} from './utils/orchestrator-messages';

// Merging and then running typecheck/build/test outlasts the SDK's 60s default.
const MERGE_AND_VERIFY_TIMEOUT_MS = 15 * 60_000;

type WorkerSettingsPatch = {
  defaultProfile?: WorkerProfileSelection;
  roleOverrides?: Partial<Record<Exclude<WorkerRole, 'default'>, WorkerProfileSelection | null>>;
  autoNotifyOrchestrator?: boolean;
};

type SettingsChange =
  | { kind: 'language'; patch: { uiLanguage: UiLanguagePreference } }
  | { kind: 'mode'; patch: { delegationMode: DelegationMode } }
  | { kind: 'worker'; patch: WorkerSettingsPatch };

const DEFAULT_TABS: DynamicTab[] = [
  { id: 'tasks', kind: 'builtin', title: 'Tasks' },
  { id: 'agents', kind: 'builtin', title: 'Agents' },
  { id: 'inbox', kind: 'builtin', title: 'Inbox' },
];

export function App() {
  useEffect(() => {
    const timers = new Map<HTMLElement, number>();
    const onScroll = ({ target }: Event) => {
      const el = target === document ? document.scrollingElement : target;
      if (!(el instanceof HTMLElement)) return;
      if (!timers.has(el)) el.dataset.scrolling = '';
      window.clearTimeout(timers.get(el));
      timers.set(el, window.setTimeout(() => {
        delete el.dataset.scrolling;
        timers.delete(el);
      }, 800));
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      for (const [el, timer] of timers) {
        window.clearTimeout(timer);
        delete el.dataset.scrolling;
      }
      timers.clear();
    };
  }, []);

  const appRef = useRef<SidebarHost | null>(null);
  const boundWorkspaceRef = useRef<string | null>(null);
  /** Set by Disconnect in Claude, whose session would bind its own project again on the next poll. */
  const detachedRef = useRef(false);
  const bindingRef = useRef(0);
  const [binding, setBinding] = useState(0);
  const initializedRef = useRef(false);
  const confirmationRef = useRef(false);
  const selectingRef = useRef<number | null>(null);
  const pollRef = useRef(0);
  const appliedPollRef = useRef(0);
  const saveRef = useRef({ language: 0, mode: 0, worker: 0 });
  // Timestamp gate for the server-side active-context.json fallback: only a
  // context written after this panel mounted (or the user clicked connect /
  // disconnect) may self-heal the binding, so a stale context left by a
  // previous conversation never hijacks this panel.
  const acceptAfterRef = useRef<string>(new Date().toISOString());
  const taskSourceRef = useRef<WorkstreamSnapshot['state']['taskSource'] | null>(null);
  const blockedReasonRef = useRef<WorkstreamSnapshot['workspaceBlockedReason']>(undefined);
  const hydratedRef = useRef(false);
  const connectClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectInitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hostRawLocale, setHostRawLocale] = useState<string>(
    typeof navigator !== 'undefined' ? (navigator.language || 'en') : 'en'
  );
  const [uiLanguageOverride, setUiLanguageOverride] = useState<UiLanguagePreference | null>(null);
  const [delegationModeOverride, setDelegationModeOverride] = useState<DelegationMode | null>(null);
  const [snapshot, setSnapshot] = useState<WorkstreamSnapshot>(createFallbackSnapshot);
  const [tabs, setTabs] = useState<DynamicTab[]>(DEFAULT_TABS);
  const [activeTabId, setActiveTabId] = useState<string>('tasks');
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [bufferedAnswers, setBufferedAnswers] = useState<BufferedInboxAnswer[]>([]);
  const [mergingSetId, setMergingSetId] = useState<string | null>(null);
  const mergeInFlightRef = useRef(false);
  const flushRefusedRef = useRef(false);
  const reportingRef = useRef(new Set<string>());
  const [connecting, setConnecting] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [reachable, setReachable] = useState(true);
  /** In the conversation the page is a card with one button, which opens it beside. The card asks for no data. */
  const [card, setCard] = useState(false);
  const cardRef = useRef(false);
  const showCard = useCallback((on: boolean) => {
    cardRef.current = on;
    setCard(on);
  }, []);
  const [stoppedTools, setStoppedTools] = useState<string[]>([]);
  const [openFile, setOpenFile] = useState<{ path: string; text: string } | null>(null);

  const savedUiLanguage: UiLanguagePreference = snapshot.profiles.uiLanguage ?? 'auto';
  const effectivePreference: UiLanguagePreference = uiLanguageOverride ?? savedUiLanguage;
  const { locale, rawLocale: effectiveRawLocale } = resolveEffectiveLocale(
    effectivePreference,
    hostRawLocale
  );
  const effectiveDelegationMode: DelegationMode =
    delegationModeOverride ?? snapshot.profiles.delegationMode ?? 'default';
  const t = useCallback(
    (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
      translate(locale, key, vars),
    [locale]
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const markHydrated = useCallback(() => {
    hydratedRef.current = true;
    setHydrated(true);
  }, []);

  const wsArg = useCallback((): { workspaceRoot?: string } => {
    return boundWorkspaceRef.current ? { workspaceRoot: boundWorkspaceRef.current } : {};
  }, []);

  const resetProjectScopedUi = useCallback(() => {
    setTabs(DEFAULT_TABS);
    setActiveTabId('tasks');
    setBufferedAnswers([]);
  }, []);

  // A root may be disconnected and reconnected before an old response arrives.
  const advanceBinding = useCallback(() => {
    selectingRef.current = null;
    setBinding(++bindingRef.current);
    setDelegationModeOverride(null);
    setUiLanguageOverride(null);
    setSaving(false);
    setNotice(null);
    return bindingRef.current;
  }, []);

  const applySnapshot = useCallback(
    (snap: WorkstreamSnapshot, poll = false) => {
      const nextRoot = snap.state?.workspaceRoot || null;
      const prevRoot = boundWorkspaceRef.current;
      if (nextRoot && prevRoot && nextRoot !== prevRoot) {
        resetProjectScopedUi();
      }
      if (nextRoot) {
        boundWorkspaceRef.current = nextRoot;
        // Open sessions belong to workers that the new task source hides.
        const nextSource = snap.state.taskSource;
        if (nextRoot === prevRoot && taskSourceRef.current && taskSourceRef.current !== nextSource) {
          setTabs((prev) => prev.filter((tab) => tab.kind !== 'agent_session'));
        }
        taskSourceRef.current = nextSource;
      }
      // A bound project's snapshot arriving with no root means this response
      // belongs to a different/unbound project (e.g. an empty
      // app_get_snapshot racing the real open_workstream result). Keep the
      // bound project view instead of flashing the connect gate.
      if (!nextRoot && prevRoot) {
        hydratedRef.current = true;
        setHydrated(true);
        return;
      }
      const initialized = snap.state.initialized === true;
      const requiresConfirmation = Boolean(snap.requiresProjectConfirmation ||
        (poll && nextRoot === prevRoot && confirmationRef.current));
      if (nextRoot !== prevRoot || initialized !== initializedRef.current ||
          requiresConfirmation !== confirmationRef.current) {
        advanceBinding();
      }
      initializedRef.current = initialized;
      confirmationRef.current = requiresConfirmation;
      // A later rootless poll only says "unbound", which must not replace an
      // earlier rejection with the connect card.
      blockedReasonRef.current = nextRoot
        ? undefined
        : (snap.workspaceBlockedReason ?? blockedReasonRef.current);
      markHydrated();
      setSnapshot({ ...snap, requiresProjectConfirmation: requiresConfirmation, workspaceBlockedReason: blockedReasonRef.current });
    },
    [resetProjectScopedUi, markHydrated, advanceBinding]
  );

  const flashNotice = useCallback((msg: string) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice(msg);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const notifyOrchestratorForWorker = useCallback(
    async (worker: WorkerRunMeta) => {
      const app = appRef.current;
      if (!app || reportingRef.current.has(worker.workerId)) return;
      reportingRef.current.add(worker.workerId);
      // There the report waits until the conversation is idle.
      if (inClaude()) flashNotice(t('app.updateSent'));
      try {
        const text = workerReportMessage(worker);
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text }],
        });
        await app.callServerTool({
          name: 'app_ack_worker_event',
          arguments: { workerId: worker.workerId, finishedAt: worker.finishedAt ?? null, ...wsArg() },
        });
        if (!inClaude()) flashNotice(t('app.updateSent'));
      } catch (err) {
        // Surface may not support sendMessage
        if (inClaude()) flashNotice(err instanceof Error ? err.message : String(err));
      } finally {
        reportingRef.current.delete(worker.workerId);
      }
    },
    [flashNotice, t, wsArg]
  );

  const refreshSnapshot = useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    try {
      if (selectingRef.current !== null || detachedRef.current || cardRef.current) return;
      const generation = bindingRef.current;
      const poll = ++pollRef.current;
      const args: { workspaceRoot?: string; acceptActiveContextAfter?: string } = wsArg();
      if (!args.workspaceRoot) {
        args.acceptActiveContextAfter = acceptAfterRef.current;
      }
      const res = await app.callServerTool({
        name: 'app_get_snapshot',
        arguments: args,
      });
      // A poll sent before the panel (re)bound may name another project.
      if (res.isError || generation !== bindingRef.current || poll <= appliedPollRef.current) return;
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        // Worker completion is surfaced to the Orchestrator via the AGY native
        // background task (`node scripts/watch-worker.mjs`), not via chat bubbles.
        // The manual "Report" button still calls notifyOrchestratorForWorker.
        const snap = res.structuredContent as unknown as WorkstreamSnapshot;
        if (args.workspaceRoot && snap.state.workspaceRoot !== args.workspaceRoot) return;
        appliedPollRef.current = poll;
        applySnapshot(snap, true);
      }
    } catch {
      // Ignore transient poll errors
    } finally {
      markHydrated();
    }
  }, [applySnapshot, wsArg, markHydrated]);

  useEffect(() => {
    const mcpApp: SidebarHost = isLocalPage()
      ? new LocalPageHost()
      : inClaude() ? new ClaudeAppHost() : new McpApp({ name: 'Workstream', version: '0.2.0' }, {});
    if (mcpApp instanceof LocalPageHost) mcpApp.onreachable = setReachable;
    if (mcpApp instanceof ClaudeAppHost) mcpApp.onstopped = setStoppedTools;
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
    const showDisplayMode = (mode?: string) => {
      if (!mode || mode === document.documentElement.dataset.displayMode) return;
      const wasCard = cardRef.current;
      // Drawn before the page reports its height, so the conversation never makes room for the whole page.
      flushSync(() => showCard(mcpApp instanceof ClaudeAppHost && mcpApp.canMoveBeside()));
      document.documentElement.dataset.displayMode = mode;
      if (wasCard && !cardRef.current) void refreshSnapshot();
    };
    const showLocale = (hostLocale?: string) => {
      // The language of the system comes first. Claude's own can differ from it.
      const locale = document.documentElement.dataset.locale ?? hostLocale;
      if (locale) setHostRawLocale(locale);
    };
    mcpApp.onhostcontextchanged = (ctx) => {
      showDisplayMode(ctx.displayMode);
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      // In Claude the page keeps the colors it has in Antigravity.
      if (ctx.styles?.variables && !inClaude()) applyHostStyleVariables(ctx.styles.variables);
      showLocale(ctx.locale);
    };

    let timer: ReturnType<typeof setInterval> | null = null;
    mcpApp
      .connect()
      .then(() => {
        const ctx = mcpApp.getHostContext();
        showDisplayMode(ctx?.displayMode);
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables && !inClaude()) applyHostStyleVariables(ctx.styles.variables);
        showLocale(ctx?.locale);
        // Delay the first refresh so the open_workstream tool result
        // (delivered via ontoolresult) can bind the workspace first; a
        // premature app_get_snapshot could otherwise clobber it.
        connectInitTimerRef.current = setTimeout(() => {
          connectInitTimerRef.current = null;
          if (!hydratedRef.current) void refreshSnapshot();
        }, 150);
        timer = setInterval(() => void refreshSnapshot(), 3000);
      })
      .catch(() => {
        // Standalone preview mode — never stall on the loading state.
        markHydrated();
      });

    return () => {
      if (timer) clearInterval(timer);
      if (connectClearTimerRef.current) clearTimeout(connectClearTimerRef.current);
      if (connectInitTimerRef.current) clearTimeout(connectInitTimerRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, [refreshSnapshot, applySnapshot, markHydrated]);

  // Once the owning project's workspaceRoot arrives (via /workstream ->
  // open_workstream -> snapshot), clear the connecting spinner.
  useEffect(() => {
    if (connecting && snapshot.state.workspaceRoot) {
      setConnecting(false);
      if (connectClearTimerRef.current) {
        clearTimeout(connectClearTimerRef.current);
        connectClearTimerRef.current = null;
      }
    }
  }, [connecting, snapshot.state.workspaceRoot]);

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
    if (app instanceof LocalPageHost) {
      try {
        const path = absPath.replace(/^file:\/\//, '');
        setOpenFile({ path, text: await app.readFile(path, boundWorkspaceRef.current) });
      } catch (err) {
        flashNotice(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    const uri = absPath.startsWith('file://') ? absPath : `file://${absPath}`;
    try {
      await (app as McpApp).request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        } as unknown as Parameters<McpApp['request']>[0],
        z.looseObject({ isError: z.boolean().optional() })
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
    const res = await app.callServerTool({
      name: 'app_send_worker_message',
      arguments: { workerId, message, model, reasoningEffort, ...wsArg() },
    });
    // Tool errors resolve normally; throwing keeps the draft and shows the reason.
    if (res.isError) {
      throw new Error(res.content?.map((c) => (c.type === 'text' ? c.text : '')).join(' '));
    }
    await refreshSnapshot();
  };

  const loadPrs = useCallback(
    async (forceRefresh = false): Promise<{ repo: string | null; prs: PullRequestSummary[] }> => {
      const app = appRef.current;
      if (!app) return { repo: null, prs: [] };
      const res = await app.callServerTool({
        name: 'app_list_prs',
        arguments: { forceRefresh, ...wsArg() },
      });
      if (res.isError || !Array.isArray(res.structuredContent?.prs)) {
        throw new Error(res.content?.map((c) => c.type === 'text' ? c.text : '').join(' ') || 'PR list unavailable');
      }
      return res.structuredContent as unknown as { repo: string | null; prs: PullRequestSummary[] };
    },
    [wsArg]
  );

  const handleMergePr = useCallback(
    async (prNumber: number, method: MergeMethodUi, deleteBranch: boolean, expectedRepo: string) => {
      const app = appRef.current;
      if (!app) return;
      const res = await app.callServerTool({
        name: 'app_merge_pr',
        arguments: { prNumber, method, deleteBranch, expectedRepo, ...wsArg() },
      });
      if (res.isError || res.structuredContent?.merged !== true) {
        throw new Error(res.content?.map((c) => c.type === 'text' ? c.text : '').join(' ') || 'Merge not confirmed');
      }
      await refreshSnapshot();
      return res.structuredContent;
    },
    [refreshSnapshot, wsArg]
  );

  const handleUpdateTaskStatus = async (taskId: string, status: TaskStatus) => {
    const app = appRef.current;
    if (!app) return;
    try {
      const response = await app.callServerTool({
        name: 'app_update_task_status',
        arguments: { taskId, status, ...wsArg() },
      });
      if (response.isError || response.structuredContent?.syncError) throw new Error(t('tasks.status.failed'));
    } finally {
      await refreshSnapshot();
    }
  };

  const flushBufferedAnswers = useCallback(
    async (items: BufferedInboxAnswer[]) => {
      const app = appRef.current;
      if (!app) return;
      if (items.length === 0) return;
      // Emptied first: Claude takes the message only once it is idle, and a poll meanwhile must not send it again.
      setBufferedAnswers([]);
      flushRefusedRef.current = false;
      flashNotice(
        items.length === 1 ? t('app.decisionSent') : t('app.decisionsSent', { count: items.length })
      );
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: answersMessage(items) }],
        });
      } catch (err) {
        // Surface may not support sendMessage. In Claude the page keeps the answers for "Send now".
        if (!inClaude()) return;
        flushRefusedRef.current = true;
        setBufferedAnswers((prev) => [...items, ...prev]);
        flashNotice(err instanceof Error ? err.message : String(err));
      }
    },
    [flashNotice, t]
  );

  // Auto-flush: if all pending questions are gone (e.g. withdrawn externally)
  // while answers are still buffered, send them so they are not lost.
  useEffect(() => {
    if (bufferedAnswers.length === 0 || flushRefusedRef.current) return;
    const stillPending = snapshot.pendingQuestions.filter((q) => q.status === 'pending').length;
    if (stillPending === 0) {
      void flushBufferedAnswers(bufferedAnswers);
    }
  }, [bufferedAnswers, snapshot.pendingQuestions, flushBufferedAnswers]);

  const runBackendMerge = async (
    set: PendingQuestionSet,
    answers: BufferedInboxAnswer['answers'],
    action: BackendAction
  ) => {
    const app = appRef.current;
    if (!app || mergeInFlightRef.current) return;
    mergeInFlightRef.current = true;
    setMergingSetId(set.id);
    const ws = wsArg();
    const accept = action.kind === 'accept';
    const prs = action.kind === 'pr' ? action.prNumbers.map((n) => '#' + n).join(', ') : action.taskId;
    const target = mergeAndVerifyTarget(action);
    // Computed before the pipeline runs, while the snapshot still matches the decision.
    const rest = unhandledAnswers(action, set, answers, snapshot?.capabilities);
    const tellOrchestrator = async (text: string) => {
      try {
        await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
      } catch {
        // Surface may not support sendMessage
      }
    };
    try {
      let res: MergeAndVerifyResult | undefined;
      let failure: string | null = null;
      try {
        const out = await app.callServerTool(
          {
            name: 'app_merge_and_verify',
            arguments: {
              ...target,
              method: 'squash',
              deleteBranch: true,
              verify: true,
              questionSetId: set.id,
              answers,
              ...ws,
            },
          },
          { timeout: MERGE_AND_VERIFY_TIMEOUT_MS }
        );
        res = out.structuredContent as unknown as MergeAndVerifyResult | undefined;
        if (out.isError || res?.ok !== true) {
          const text = out.content?.map((c) => (c.type === 'text' ? c.text : '')).join(' ');
          failure = mergeFailureSummary(res, text || 'unknown error');
        }
      } catch (err) {
        failure = mergeFailureSummary(undefined, err instanceof Error ? err.message : String(err));
      }

      if (rest.length > 0) {
        setBufferedAnswers((prev) => [...prev, { setId: set.id, taskId: set.taskId, answers: rest }]);
      }

      if (failure !== null) {
        // The pipeline may fail before persisting the answer, which would leave the card
        // approvable a second time. Re-writing the same answer is harmless.
        try {
          await app.callServerTool({
            name: 'app_answer_question',
            arguments: { questionSetId: set.id, answers, ...ws },
          });
        } catch {
          // The next snapshot shows the card again if nothing was persisted.
        }
        await tellOrchestrator(
          `[Workstream] ${accept ? 'Auto-accept' : 'Auto-merge'} failed for ${prs}: ${failure}. Please inspect and resolve.`
        );
        flashNotice(t(accept ? 'app.acceptFailedFallback' : 'app.mergeFailedFallback'));
      } else if (res?.needsPluginReload) {
        const commit = res.headCommit ? ` (${res.headCommit})` : '';
        await tellOrchestrator(
          `[Workstream] ${accept ? 'Accepted' : 'Merged & verified'} ${prs}${commit}. Please reload plugin (RefreshMcpServers).`
        );
        flashNotice(accept ? t('app.accepted', { taskId: prs }) : t('app.mergeVerifiedReload', { prs }));
      } else {
        flashNotice(accept ? t('app.accepted', { taskId: prs }) : t('app.mergeVerified', { prs }));
      }
      await refreshSnapshot();
    } finally {
      mergeInFlightRef.current = false;
      setMergingSetId(null);
    }
  };

  const handleAnswerQuestion = async (
    set: PendingQuestionSet,
    answers: Array<{ header: string; question: string; answer: string | string[] }>
  ) => {
    const app = appRef.current;
    if (!app) return;
    const action = resolveBackendAction(set, answers, snapshot);
    if (action) {
      await runBackendMerge(set, answers, action);
      return;
    }
    const result = await app.callServerTool({
      name: 'app_answer_question',
      arguments: { questionSetId: set.id, answers, ...wsArg() },
    });
    if (result.isError) {
      flashNotice(result.content?.map(c => c.type === 'text' ? c.text : '').join(' ') || 'Answer rejected');
      await refreshSnapshot();
      return;
    }
    const remainingPending = snapshot.pendingQuestions.filter(
      (q) => q.status === 'pending' && q.id !== set.id
    ).length;
    const nextBuffer = [...bufferedAnswers, { setId: set.id, taskId: set.taskId, answers }];
    if (remainingPending === 0) {
      void flushBufferedAnswers(nextBuffer);
    } else {
      setBufferedAnswers(nextBuffer);
      flashNotice(t('app.queuedReady', { count: nextBuffer.length }));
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
    flashNotice(t('app.workerStopped'));
    await refreshSnapshot();
  };

  const handleArchiveWorker = async (workerId: string, archived: boolean) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_archive_worker', arguments: { workerId, archived, ...wsArg() } });
    await refreshSnapshot();
  };

  const saveSettings = async (
    { kind, patch }: SettingsChange,
    success = t('app.settingsSaved')
  ) => {
    const workspaceRoot = snapshot.state.workspaceRoot || undefined;
    const matchesBinding = () => binding === bindingRef.current &&
      (workspaceRoot ?? null) === boundWorkspaceRef.current;
    if (!matchesBinding()) return;
    if (kind !== 'language' && (!workspaceRoot || !snapshot.state.initialized || snapshot.requiresProjectConfirmation)) return;

    const request = ++saveRef.current[kind];
    const current = () => matchesBinding() && request === saveRef.current[kind];
    if (kind === 'language') setUiLanguageOverride(patch.uiLanguage);
    if (kind === 'mode') setDelegationModeOverride(patch.delegationMode);
    if (kind === 'worker') setSaving(true);
    try {
      const res = await appRef.current?.callServerTool({
        name: 'app_update_worker_profile',
        arguments: { ...patch, workspaceRoot },
      });
      if (!current()) return;
      if (!res || res.isError) throw new Error('Settings not saved');
      // Confirm immediately, even if the follow-up poll fails. Worker selections
      // are projected against available CLIs by the snapshot endpoint.
      if (kind !== 'worker') {
        setSnapshot((prev) => ({ ...prev, profiles: { ...prev.profiles, ...patch } }));
      }
      appliedPollRef.current = pollRef.current;
      flashNotice(success);
      void refreshSnapshot();
    } catch {
      if (current()) flashNotice(t('settings.saveFailed'));
    } finally {
      if (current()) {
        if (kind === 'language') setUiLanguageOverride(null);
        if (kind === 'mode') setDelegationModeOverride(null);
        if (kind === 'worker') setSaving(false);
      }
    }
  };

  const handleChangeLanguage = async (next: UiLanguagePreference) => {
    if (next === effectivePreference) return;
    const nextLocale = resolveEffectiveLocale(next, hostRawLocale).locale;
    await saveSettings(
      { kind: 'language', patch: { uiLanguage: next } },
      translate(nextLocale, 'app.settingsSaved')
    );
  };

  const handleChangeDelegationMode = async (mode: DelegationMode) => {
    if (mode !== effectiveDelegationMode) await saveSettings({ kind: 'mode', patch: { delegationMode: mode } });
  };

  const handleSaveProfile = async (patch: WorkerSettingsPatch) => {
    await saveSettings({ kind: 'worker', patch });
  };

  const handleTriggerGitHubSync = async (opts?: { silent?: boolean; ifStaleMs?: number }) => {
    const app = appRef.current;
    if (!app) return;
    const args: { workspaceRoot?: string; ifStaleMs?: number } = { ...wsArg() };
    if (opts?.ifStaleMs !== undefined) args.ifStaleMs = opts.ifStaleMs;
    await app.callServerTool({ name: 'app_trigger_github_sync', arguments: args });
    if (!opts?.silent) flashNotice(t('app.githubSyncDone'));
    await refreshSnapshot();
  };

  useEffect(() => {
    const { taskSource, githubProject } = snapshot.state;
    if (card || activeTabId !== 'tasks' || taskSource !== 'github_project' || !githubProject.enabled) return;
    const timer = setInterval(() => {
      if (!document.hidden) {
        void appRef.current?.callServerTool({
          name: 'app_trigger_github_sync',
          arguments: { ...wsArg(), ifStaleMs: 60_000 },
        }).catch(() => undefined);
      }
    }, 60_000);
    return () => clearInterval(timer);
  }, [card, activeTabId, snapshot.state.taskSource, snapshot.state.githubProject.enabled, wsArg]);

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

  const switchTaskSource = useCallback(
    async (name: string, args: Record<string, unknown>, done: string) => {
      const app = appRef.current;
      if (!app) return;
      const res = await app.callServerTool({ name, arguments: { ...args, ...wsArg() } });
      // Tool errors resolve normally, e.g. a worker started after the dialog opened.
      flashNotice(
        res.isError ? (res.content?.map((c) => (c.type === 'text' ? c.text : '')).join(' ') ?? '') : done
      );
      await refreshSnapshot();
    },
    [flashNotice, refreshSnapshot, wsArg]
  );

  const handleBindGitHubProject = useCallback(
    (projectNumber: number) =>
      switchTaskSource(
        'app_bind_github_project',
        { projectNumber },
        t('app.projectConnected', { number: projectNumber })
      ),
    [switchTaskSource, t]
  );

  const handleUnbindGitHubProject = useCallback(
    () => switchTaskSource('app_unbind_github_project', {}, t('app.projectDisconnected')),
    [switchTaskSource, t]
  );

  const handleInitWorkstream = async (workspaceRoot: string) => {
    const app = appRef.current;
    if (!app) return;
    const generation = advanceBinding();
    try {
      const res = await app.callServerTool({
        name: 'app_init_workstream',
        arguments: { workspaceRoot },
      });
      if (generation !== bindingRef.current) return;
      if (res.isError) throw new Error('Initialization failed');
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        const snap = res.structuredContent as unknown as WorkstreamSnapshot;
        applySnapshot(snap);
        if (snap.workspaceBlockedReason) return;
      }
      flashNotice(t('app.initDone'));
    } catch {
      if (generation === bindingRef.current) flashNotice(t('app.initFailed'));
    }
  };

  const handleConnectCurrentProject = useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    if (inClaude()) {
      detachedRef.current = false;
      await refreshSnapshot();
      return;
    }
    if (!(app as McpApp).getHostCapabilities()?.message) {
      flashNotice(t('app.connectHint'));
      return;
    }
    // The gate moves to now so only an active-context.json written by the
    // /workstream turn (or a later message) can bind this panel.
    acceptAfterRef.current = new Date().toISOString();
    const generation = advanceBinding();
    setConnecting(true);
    try {
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: '/workstream' }],
      });
    } catch {
      if (generation !== bindingRef.current) return;
      setConnecting(false);
      flashNotice(t('app.connectHint'));
      return;
    }
    if (generation !== bindingRef.current) return;
    // Clear `connecting` once the owning project's workspaceRoot arrives, or
    // after a fallback timeout so the button does not stay disabled forever.
    const clearTimer = setTimeout(() => setConnecting(false), 6000);
    connectClearTimerRef.current = clearTimer;
  }, [advanceBinding, flashNotice, refreshSnapshot, t]);

  const handleBindKnownProject = useCallback(
    async (workspaceRoot: string) => {
      const app = appRef.current;
      if (!app) return;
      const generation = advanceBinding();
      selectingRef.current = generation;
      try {
        const res = await app.callServerTool({
          name: 'app_get_snapshot',
          arguments: { workspaceRoot },
        });
        if (generation !== bindingRef.current) return;
        const snap = res.structuredContent as unknown as WorkstreamSnapshot;
        if (res.isError || snap?.state.workspaceRoot !== workspaceRoot) throw new Error('Snapshot not loaded');
        detachedRef.current = false;
        applySnapshot(snap);
      } catch {
        if (generation === bindingRef.current) flashNotice(t('app.bindProjectFailed'));
      } finally {
        if (selectingRef.current === generation) selectingRef.current = null;
      }
    },
    [advanceBinding, applySnapshot, flashNotice, t]
  );

  const handleDisconnectProject = useCallback(() => {
    // Panel-side only: clear the lock so the connect card returns, and move
    // the acceptance gate to now so neither the previous project's snapshots
    // nor its pre-existing active-context.json can rebind the panel.
    advanceBinding();
    detachedRef.current = inClaude();
    initializedRef.current = false;
    confirmationRef.current = false;
    boundWorkspaceRef.current = null;
    taskSourceRef.current = null;
    blockedReasonRef.current = undefined;
    acceptAfterRef.current = new Date().toISOString();
    resetProjectScopedUi();
    setSnapshot((prev) => {
      const next = createFallbackSnapshot();
      next.profiles.uiLanguage = prev.profiles.uiLanguage;
      if (detachedRef.current) next.knownProjects = prev.knownProjects;
      return next;
    });
    void refreshSnapshot();
  }, [advanceBinding, resetProjectScopedUi, refreshSnapshot]);

  const handleRefreshClis = async (opts?: { silent?: boolean }) => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_detect_clis', arguments: {} });
    await refreshSnapshot();
    if (!opts?.silent) flashNotice(t('app.clisRescanned'));
  };

  const handleRefreshCliStatus = async () => {
    const app = appRef.current;
    if (!app) return;
    await app.callServerTool({ name: 'app_refresh_cli_status', arguments: {} });
    await refreshSnapshot();
    flashNotice(t('app.cliStatusRefreshed'));
  };

  const handleInstallCli = async (provider: WorkerProvider) => {
    const app = appRef.current;
    if (!app) return;
    try {
      await app.callServerTool({
        name: 'app_install_cli',
        arguments: { provider, ...wsArg() },
      });
      flashNotice(t('app.cliInstalling', { cli: provider }));
    } catch {
      flashNotice(t('app.cliInstallFailed', { cli: provider }));
    }
    await refreshSnapshot();
  };

  const inboxCount =
    snapshot.pendingQuestions.filter((q) => q.status === 'pending').length +
    snapshot.attentionItems.filter((a) => !a.dismissed).length;
  const { runningCount, waitingCount } = useMemo(() => countActiveAgents(snapshot), [snapshot]);

  const workerMetaById = new Map(
    snapshot.workers.map((w) => [w.workerId, { provider: w.provider, running: w.status === 'running' }])
  );

  const wave = useMemo(() => getWaveState(snapshot), [snapshot]);
  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const showWave = activeTab.kind !== 'agent_session' && wave.visible;
  const showProjectGate =
    hydrated &&
    activeTab.kind !== 'agent_session' && activeTab.id !== 'settings' &&
    (!snapshot.state.workspaceRoot || snapshot.state.initialized === false);

  if (card) {
    return (
      <div className="ws-open-card">
        <strong>Workstream</strong>
        <button
          type="button"
          className="ws-btn primary"
          onClick={async () => {
            const app = appRef.current;
            // If Claude refuses, the page works where it is.
            if (app instanceof ClaudeAppHost && (await app.moveBeside())) {
              document.documentElement.dataset.displayMode = 'fullscreen';
            }
            showCard(false);
            void refreshSnapshot();
          }}
        >
          {t('app.openSidebar')}
        </button>
      </div>
    );
  }

  return (
    <I18nProvider rawLocale={effectiveRawLocale}>
    <div className="ws-shell" data-wave={showWave ? 'on' : undefined}>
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

      {!reachable && <div className="ws-lost" role="alert">{t('app.pageLost')}</div>}
      {stoppedTools.length > 0 && (
        <div className="ws-lost" role="alert">
          {t('app.refreshStopped', { tools: stoppedTools.join(', ') })}{' '}
          <button
            type="button"
            className="ws-btn ws-btn-sm"
            onClick={() => {
              if (appRef.current instanceof ClaudeAppHost) appRef.current.resume();
              void refreshSnapshot();
            }}
          >
            {t('settings.retry')}
          </button>
        </div>
      )}
      {openFile && <FileDialog {...openFile} onClose={() => setOpenFile(null)} />}

      {notice && (
        <div className={`ws-toast-layer${showWave ? ' above-dock' : ''}`}>
          <div className="ws-toast" role="status" aria-live="polite">
            <span className="ws-toast-icon">
              <IconCheck />
            </span>
            <span>{notice}</span>
          </div>
        </div>
      )}

      <main key={activeTab.id} className="ws-content">
        {!hydrated && activeTab.kind !== 'agent_session' ? (
          <div className="ws-empty">{t('app.loading')}</div>
        ) : showProjectGate ? (
          <div className="ws-pane-pad">
            {snapshot.workspaceBlockedReason ? (
              <div className="ws-card ws-gate-center">
                <div className="ws-card-title">
                  {t('app.nonProjectTitle')}
                </div>
                <div className="ws-description">
                  {t('app.nonProjectDesc')}
                </div>
                <button
                  type="button"
                  className="ws-btn"
                  onClick={() => openBuiltinTab('settings', t('tab.settings'))}
                >
                  {t('session.openSettings')}
                </button>
              </div>
            ) : !snapshot.state.workspaceRoot ? (
              <>
                <div className="ws-card">
                  <div className="ws-card-title">
                    {t('app.connectTitle')}
                  </div>
                  <div className="ws-description">
                    {t('app.connectDesc')}
                  </div>
                  <button
                    type="button"
                    className="ws-btn primary"
                    disabled={connecting}
                    onClick={() => void handleConnectCurrentProject()}
                  >
                    {connecting ? t('app.connecting') : t('app.connect')}
                  </button>
                </div>
                <KnownProjectList
                  title={t('app.knownProjects')}
                  projects={snapshot.knownProjects ?? []}
                  onSelect={(workspaceRoot) => void handleBindKnownProject(workspaceRoot)}
                />
              </>
            ) : (
              <div className="ws-card">
                <div className="ws-card-title">
                  {t('app.initTitle')}
                </div>
                <div className="ws-description">
                  {snapshot.state.title}
                </div>
                <div className="ws-mono ws-gate-path">
                  {snapshot.state.workspaceRoot}
                </div>
                <button
                  type="button"
                  className="ws-btn primary"
                  onClick={() => void handleInitWorkstream(snapshot.state.workspaceRoot)}
                >
                  {t('app.init')}
                </button>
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
            onJumpToTask={() => openBuiltinTab('tasks', t('tab.tasks'))}
            onOpenSettings={() => openBuiltinTab('settings', t('tab.settings'))}
            onInstallCli={handleInstallCli}
          />
        ) : activeTab.id === 'tasks' ? (
          <TasksTab
            key={JSON.stringify([snapshot.state.workspaceRoot, snapshot.state.taskSource, snapshot.state.githubProject.projectId])}
            snapshot={snapshot}
            onOpenFile={handleOpenFile}
            onOpenExternal={handleOpenExternal}
            onOpenAgentSession={openAgentSession}
            onUpdateTaskStatus={handleUpdateTaskStatus}
            githubSyncing={Boolean(snapshot.state.githubProject.syncing)}
          />
        ) : activeTab.id === 'agents' ? (
          <AgentsTab
            snapshot={snapshot}
            onOpenSession={openAgentSession}
            onInterrupt={handleInterrupt}
            onNotifyOrchestrator={notifyOrchestratorForWorker}
            onArchiveWorker={handleArchiveWorker}
            onOpenSettings={() => openBuiltinTab('settings', t('tab.settings'))}
          />
        ) : activeTab.id === 'prs' ? (
          <PrsTab
            key={JSON.stringify([binding, snapshot.state.workspaceRoot, snapshot.state.githubProject.owner,
              snapshot.state.githubProject.repo, snapshot.state.githubProject.projectId, snapshot.capabilities?.githubOrigin])}
            loadPrs={loadPrs}
            onOpenExternal={handleOpenExternal}
            onMergePr={handleMergePr}
          />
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
            mergingSetId={mergingSetId}
          />
        ) : (
          <div className="ws-pane-pad">
            <SettingsTab
              key={binding}
              snapshot={snapshot}
              hostLocale={hostRawLocale}
              uiLanguage={effectivePreference}
              onChangeLanguage={handleChangeLanguage}
              delegationMode={effectiveDelegationMode}
              onChangeDelegationMode={handleChangeDelegationMode}
              onSaveProfile={handleSaveProfile}
              onTriggerGitHubSync={handleTriggerGitHubSync}
              onRefreshClis={handleRefreshClis}
              onRefreshCliStatus={handleRefreshCliStatus}
              onInstallCli={handleInstallCli}
              onListGitHubProjects={handleListGitHubProjects}
              onBindGitHubProject={handleBindGitHubProject}
              onUnbindGitHubProject={handleUnbindGitHubProject}
              onDisconnectProject={handleDisconnectProject}
              onSelectKnownProject={(root) => void handleBindKnownProject(root)}
              saving={saving}
            />
          </div>
        )}
      </main>

      {showWave && <MilestoneBar wave={wave} onOpenAgentSession={openAgentSession} />}
    </div>
    </I18nProvider>
  );
}
