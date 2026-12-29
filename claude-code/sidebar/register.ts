/**
 * The Workstream sidebar for Claude Code. The desktop app gets the web page of `ui/`, the same as
 * Antigravity, in its Browser pane. Where that is missing, a mod draws the sidebar from Claude Code's
 * own elements. This is the only file that touches the mods API: every call on `$` is written out in full, because Claude Code reads the calls from the source before it loads it.
 */
import { drawBroken, drawLauncher, drawSidebar } from './draw';
import { errorText, resultData, resultText, type Host, type ToolResult } from './host';
import type { Elements } from './kit';
import { POLL_MS, Sidebar } from './sidebar';

const PANE = 'workstream';
const CLOSED_BEATS = 5;
const SERVER = 'plugin:harness-workstream:workstream';
/** The desktop app's own server for its Browser pane, absent when the person turned that off. */
const BROWSER = 'Claude Browser';
/** The desktop app's server for its own panes. The Browser tools leave a hidden pane hidden. */
const PANES = 'ccd_view';
const OPEN_TOOL = 'mcp__plugin_harness-workstream_workstream__open_workstream';
/** Shows the page as an MCP App. Only a call by Claude itself can show one, so a press costs a turn. */
const EMBED_TOOL = 'mcp__plugin_harness-workstream_workstream__workstream';

interface PageMessage {
  id: string;
  text: string;
  from: 'user' | 'sidebar';
}

const sidebar = new Sidebar();
/** Whether this session shows the page as an MCP App. The Browser pane would take its place on the screen. */
let embedded = false;
/** A request for the embedded page that has not shown it yet. Another one would cost another turn. */
let request: { started: boolean } | null = null;
const REQUEST_MS = 30_000;
const QUEUED_MS = 1_500;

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

async function onDesktop($: Api): Promise<boolean> {
  const surfaces: string[] = await $.session.surfaces().catch(() => []);
  return surfaces.includes('desktop');
}

/** Shows the web page in the Browser pane, in the tab that has it already if there is one. Answers why it could not. */
async function openPage($: Api): Promise<string | null> {
  // Any of these texts can name the address with the token, which must not reach the log.
  const safe = (text: string) => text.replace(/#[\w-]{20,}/g, '');
  try {
    const page: ToolResult = await $.mcp.call(SERVER, 'app_open_page', {}, { asApp: true });
    const url = resultData<{ url?: string }>(page)?.url;
    if (page.isError || !url) return resultText(page) || 'The Workstream server sent no page';
    if (!(await selectTab($, url))) {
      const opened: ToolResult = await $.mcp.call(BROWSER, 'preview_start', { url });
      // A page that was denied is no error to the app, only `navOk: false` in the text.
      if (opened.isError || /"navOk":\s*false/.test(resultText(opened))) {
        return safe(resultText(opened)) || 'The Browser pane did not open';
      }
    }
  } catch (err) {
    return safe(errorText(err));
  }
  // The page is open by now, so a failure here only leaves it for the person to bring forward.
  const hidden = await $.mcp.call(PANES, 'show_pane', { pane: 'preview' })
    .then((shown: ToolResult) => (shown.isError ? resultText(shown) : null), errorText);
  if (hidden !== null) sidebar.host.toast(sidebar.t('app.sidebarNotShown', { reason: hidden }));
  return null;
}

/** The tab that shows the page already. A second one would not know what the first still has to send. */
async function selectTab($: Api, url: string): Promise<boolean> {
  const listed: ToolResult = await $.mcp.call(BROWSER, 'tabs_context', {});
  for (const [, tabId, origin] of resultText(listed).matchAll(/"tabId":\s*"([^"]+)",\s*"origin":\s*"([^"]+)"/g)) {
    if (!url.startsWith(`${origin}/`)) continue;
    const selected: ToolResult = await $.mcp.call(BROWSER, 'tabs_select', { tabId });
    if (!selected.isError) return true;
  }
  return false;
}

/** Opens the best sidebar this app has, and answers why none is on screen, or null when one is. */
async function openSidebar($: Api, asked: boolean): Promise<string | null> {
  sidebar.host = hostOf($);
  if (await onDesktop($)) {
    const reason = await openPage($);
    if (reason === null) return null;
    $.ui.log(`Workstream page not shown: ${reason}`, { to: 'debug' });
  }
  return openPane($, asked);
}

/** Has Claude show the page beside the conversation, which waits until that is idle. Says so, and why it could not. */
function askForPage($: Api): void {
  if (request) return;
  const mine = { started: false };
  request = mine;
  const done = () => {
    if (request === mine) request = null;
  };
  sidebar.host = hostOf($);
  $.clock.after(QUEUED_MS, () => {
    if (request === mine && !mine.started) sidebar.host.toast(sidebar.t('app.askQueued'));
  });
  sidebar.host.say(sidebar.t('app.askEmbedded'), 'user').catch(errorText).then((refused) => {
    if (refused) {
      done();
      sidebar.host.toast(refused);
      return;
    }
    mine.started = true;
    // Claude may end the turn without the call.
    $.clock.after(REQUEST_MS, done);
  });
}

/** How the page's messages ended, until the server knows. Without that the page would wait for good. */
const outcomes = new Map<string, string | null>();

async function settleMessages(): Promise<void> {
  for (const [id, refused] of outcomes) {
    outcomes.delete(id);
    const res = await sidebar.host.call('app_settle_page_message', { id, refused }).catch(() => null);
    if (!res || res.isError) {
      outcomes.set(id, refused);
      return;
    }
  }
}

/** What the page wants said in the conversation. Only a mod can start a turn there. */
async function passMessages($: Api): Promise<void> {
  sidebar.host = hostOf($);
  // Those that failed on an earlier beat.
  await settleMessages();
  const res: ToolResult = await $.mcp.call(SERVER, 'app_take_page_messages', {}, { asApp: true });
  for (const { id, text, from } of resultData<{ messages?: PageMessage[] }>(res)?.messages ?? []) {
    // This can wait for minutes, until the conversation is idle. The page keeps what was refused.
    sidebar.host.say(text, from).catch(errorText).then((refused) => {
      outcomes.set(id, refused);
      if (refused) sidebar.host.toast(refused);
      return settleMessages();
    }).catch(() => undefined);
  }
}

let beats = 0;

/** The open pane is read on every beat. While it is closed, the launcher needs its counts far less often. */
async function poll($: Api): Promise<void> {
  if (await onDesktop($)) await passMessages($).catch(() => undefined);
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
      argumentHint: '[browser]',
      immediate: true,
    });
    $.clock.every(POLL_MS, () => {
      poll($).catch(() => undefined);
    });
    return next(e);
  });

  on('command.run', { command: 'workstream-sidebar' }, async ($: Api, e: Api) => {
    if (e.args?.trim() !== 'browser' && await onDesktop($)) {
      askForPage($);
      return {};
    }
    const problem = await openSidebar($, true);
    await sidebar.refresh();
    return problem ? { text: problem } : {};
  });

  // The tool that opens the panel in Antigravity opens the sidebar here too, on the project it was given.
  on('tool.call', { tool: OPEN_TOOL }, async ($: Api, e: Api, next: Api) => {
    const result = await next(e);
    if (e.agentId !== undefined || result.isError || result.deny !== undefined) return result;
    sidebar.launcherDismissed = false;
    if (!embedded) await openSidebar($, false);
    await (typeof e.workspaceRoot === 'string' ? sidebar.bind(e.workspaceRoot) : sidebar.connect()).catch(() => undefined);
    return result;
  }).catch(($: Api, e: Api, next: Api) => next(e));

  on('tool.call', { tool: EMBED_TOOL }, async ($: Api, e: Api, next: Api) => {
    const result = await next(e);
    if (e.agentId === undefined && !result.isError && result.deny === undefined) embedded = true;
    if (e.agentId === undefined) request = null;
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
      onDesktop($)
        .then(async (desktop) => {
          if (desktop) return askForPage($);
          const problem = await openSidebar($, true);
          if (problem) sidebar.host.toast(problem);
          await sidebar.refresh();
        })
        .catch((err) => sidebar.host.toast(errorText(err)));
    };
    // Before 2.1.323 all mods share this row, and what the others drew arrives through `next`.
    return drawLauncher({ sb: sidebar, el: $.ui.resolve(e) as Elements, surface: e.surface }, open, await next(e));
  });
}
