/**
 * The Workstream sidebar for Claude Code, drawn by a mod. The desktop app can also show the web page
 * of `ui/` beside the conversation, but only after a tool call, and other apps cannot. This is the only file that touches the mods API: every call on `$`
 * is written out in full, because Claude Code reads the calls from the source before it loads it.
 */
import { drawBroken, drawLauncher, drawSidebar } from './draw';
import { errorText, type Host } from './host';
import type { Elements } from './kit';
import { POLL_MS, Sidebar } from './sidebar';

const PANE = 'workstream';
const CLOSED_BEATS = 5;
const SERVER = 'plugin:harness-workstream:workstream';
const OPEN_TOOL = 'mcp__plugin_harness-workstream_workstream__open_workstream';

const sidebar = new Sidebar();

// The mods API is typed by Claude Code itself, which this repository's typecheck does not have.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Api = any;
type On = any;

function hostOf($: Api): Host {
  return {
    call: (tool, args) => $.mcp.call(SERVER, tool, args, { asApp: true }),
    say: async (text, from) => {
      const result = await $.prompt.submit(from === 'user' ? { text, asUser: true } : { text });
      return result.drop ?? null;
    },
    toast: (text) => {
      if (text) $.ui.toast(text);
    },
    redraw: () => $.ui.invalidate('ui.render'),
    scrollToEnd: () => {
      $.ui.scroll({ in: PANE, to: 'end' }).catch(() => undefined);
    },
    readFile: (path) => $.fs.read(path),
    copy: async (text) => (await $.ui.copy({ text })).isCopied,
  };
}

/** Opens the pane and answers why it is not on screen, or null when it is. */
async function openPane($: Api, asked: boolean): Promise<string | null> {
  sidebar.host = hostOf($);
  let reason: string | null = null;
  try {
    const opened = await $.ui.open(asked ? { id: PANE, title: 'Workstream', focus: true } : { id: PANE, title: 'Workstream' });
    if (opened.isPlaced === false) reason = opened.reason || 'unknown';
  } catch (err) {
    reason = errorText(err);
  }
  sidebar.setPlaced(reason === null);
  if (reason === null) return null;
  $.ui.log(`Workstream sidebar not shown: ${reason}`, { to: 'debug' });
  return sidebar.t('app.sidebarNotShown', { reason });
}

let beats = 0;

/** The open pane is read on every beat. While it is closed, the launcher needs its counts far less often. */
async function poll($: Api): Promise<void> {
  const panes: Array<{ id: string; isPlaced?: boolean }> = await $.ui.panes();
  const pane = panes.find(({ id }) => id === PANE);
  sidebar.host = hostOf($);
  sidebar.setPlaced(pane !== undefined && pane.isPlaced !== false);
  if (sidebar.placed) {
    await sidebar.tick(await $.clock.now());
  } else if (!sidebar.launcherDismissed && beats++ % CLOSED_BEATS === 0) {
    await sidebar.refresh();
  }
}

export function register(on: On) {
  on('session.start', async ($: Api, e: Api, next: Api) => {
    // A worker is a session of its own, with nobody there to look at a sidebar.
    if (await $.env.get('WORKSTREAM_WORKER_ID')) return next(e);
    sidebar.hostLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    await $.command.register({
      name: 'workstream-sidebar',
      description: 'Open the Workstream sidebar: tasks, agents, inbox, PRs, files and settings',
      immediate: true,
    });
    $.clock.every(POLL_MS, () => {
      poll($).catch(() => undefined);
    });
    return next(e);
  });

  on('command.run', { command: 'workstream-sidebar' }, async ($: Api) => {
    const problem = await openPane($, true);
    await sidebar.refresh();
    return problem ? { text: problem } : {};
  });

  // The tool that opens the panel in Antigravity opens this one too, on the project it was given.
  on('tool.call', { tool: OPEN_TOOL }, async ($: Api, e: Api, next: Api) => {
    const result = await next(e);
    if (e.agentId !== undefined || result.isError || result.deny !== undefined) return result;
    sidebar.launcherDismissed = false;
    // The desktop app may show the web page of this tool beside the conversation, and does not when
    // something else is there already. Elsewhere, and while a narrow window hides the pane, the launcher shows.
    const surfaces: string[] = await $.session.surfaces().catch(() => []);
    if (!surfaces.includes('desktop')) await openPane($, false);
    await (typeof e.workspaceRoot === 'string' ? sidebar.bind(e.workspaceRoot) : sidebar.connect()).catch(() => undefined);
    return result;
  }).catch(($: Api, e: Api, next: Api) => next(e));

  on('ui.render', { component: 'Pane' }, async ($: Api, e: Api, next: Api) => {
    if (e.requestId !== PANE) return next(e);
    sidebar.host = hostOf($);
    return drawSidebar({ sb: sidebar, el: $.ui.resolve(e) as Elements, surface: e.surface });
  }).catch(($: Api, e: Api, next: Api) => {
    // Also runs when Claude Code refuses the tree. It would leave the whole pane blank.
    if (e.requestId !== PANE) return next(e);
    sidebar.host = hostOf($);
    const reason = next.error?.message ?? next.error?.kind ?? 'unknown';
    return drawBroken({ sb: sidebar, el: $.ui.resolve(e) as Elements, surface: e.surface }, reason);
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($: Api, e: Api, next: Api) => {
    if (e.props.hasSurvey || !sidebar.launcherShown) return next(e);
    sidebar.host = hostOf($);
    const open = () => {
      openPane($, true)
        .then((problem) => {
          if (problem) sidebar.host.toast(problem);
          return sidebar.refresh();
        })
        .catch(() => undefined);
    };
    // Before 2.1.323 all mods share this row, and what the others drew arrives through `next`.
    return drawLauncher({ sb: sidebar, el: $.ui.resolve(e) as Elements, surface: e.surface }, open, await next(e));
  });
}
