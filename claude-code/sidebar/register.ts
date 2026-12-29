/**
 * The Workstream sidebar for Claude Code, drawn by a mod because Claude Code does not show an MCP
 * App that comes from a plugin. This is the only file that touches the mods API: every call on `$`
 * is written out in full, because Claude Code reads the calls from the source before it loads it.
 */
import { drawSidebar } from './draw';
import type { Host } from './host';
import type { Elements } from './kit';
import { POLL_MS, Sidebar } from './sidebar';

const PANE = 'workstream';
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

async function openPane($: Api, asked: boolean): Promise<void> {
  sidebar.host = hostOf($);
  await $.ui.open(asked ? { id: PANE, title: 'Workstream', focus: true } : { id: PANE, title: 'Workstream' });
}

async function poll($: Api): Promise<void> {
  const panes = await $.ui.panes();
  if (!panes.some((pane: { id: string }) => pane.id === PANE)) return;
  sidebar.host = hostOf($);
  await sidebar.tick(await $.clock.now());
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
    await openPane($, true);
    await sidebar.refresh();
    return {};
  });

  // The tool that opens the panel in Antigravity opens this one too, on the project it was given.
  on('tool.call', { tool: OPEN_TOOL }, async ($: Api, e: Api, next: Api) => {
    const result = await next(e);
    if (e.agentId !== undefined || result.isError || result.deny !== undefined) return result;
    await openPane($, false)
      .then(() => (typeof e.workspaceRoot === 'string' ? sidebar.bind(e.workspaceRoot) : sidebar.connect()))
      .catch(() => undefined);
    return result;
  }).catch(($: Api, e: Api, next: Api) => next(e));

  on('ui.render', { component: 'Pane' }, async ($: Api, e: Api, next: Api) => {
    if (e.requestId !== PANE) return next(e);
    sidebar.host = hostOf($);
    return drawSidebar({ sb: sidebar, el: $.ui.resolve(e) as Elements, surface: e.surface });
  });
}
