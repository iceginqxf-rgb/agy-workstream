import { App as McpApp } from '@modelcontextprotocol/ext-apps';

/** The part of an MCP Apps host that the sidebar uses. */
export type SidebarHost = Pick<
  McpApp,
  'connect' | 'getHostContext' | 'callServerTool' | 'sendMessage' | 'openLink' | 'ontoolinput' | 'ontoolresult' | 'onhostcontextchanged'
>;

/** Whether the page runs in a browser, served by `server/page-server.ts`, and not inside an MCP Apps host. */
export const isLocalPage = () => document.documentElement.dataset.page === 'local';

/** Whether Claude shows the page, in its Browser pane or as an MCP App. */
export const inClaude = () => document.documentElement.dataset.host === 'claude';

const OUTCOME_POLL_MS = 1_000;

/** Moves the token out of the address bar, where a screenshot would show it. A reload finds it in this tab's storage. */
function takeToken(): string {
  const token = window.location.hash.slice(1);
  if (!token) return window.sessionStorage.getItem('token') ?? '';
  window.sessionStorage.setItem('token', token);
  window.history.replaceState(null, '', '/');
  return token;
}

/** Stands in for the MCP Apps host when the page runs in Claude's Browser pane. */
export class LocalPageHost implements SidebarHost {
  ontoolinput: McpApp['ontoolinput'];
  ontoolresult: McpApp['ontoolresult'];
  onhostcontextchanged: McpApp['onhostcontextchanged'];
  /** Told when the session behind the page stops or starts to answer. */
  onreachable: (reachable: boolean) => void = () => {};

  private readonly token = takeToken();
  private readonly pending = new Map<string, { resolve: () => void; reject: (err: Error) => void }>();

  async connect(): Promise<void> {}

  getHostContext(): ReturnType<McpApp['getHostContext']> {
    const { locale } = document.documentElement.dataset;
    return { displayMode: 'fullscreen', ...(locale && { locale }) };
  }

  callServerTool: McpApp['callServerTool'] = ({ name, arguments: args }) => this.post('/tool', { name, arguments: args });

  sendMessage: McpApp['sendMessage'] = async ({ content }) => {
    const text = content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
    if (text.startsWith('[Workstream] ')) {
      // A merge result, reported by the page and not said by the person. The page does not wait for the turn.
      void this.post('/message', { text, from: 'sidebar' }).catch(() => undefined);
    } else {
      const { id } = await this.post<{ id: string }>('/message', { text, from: 'user' });
      await this.outcome(id);
    }
    return {};
  };

  openLink: McpApp['openLink'] = async ({ url }) => {
    window.open(url, '_blank', 'noopener,noreferrer');
    return {};
  };

  async readFile(path: string, workspaceRoot: string | null): Promise<string> {
    return (await this.post<{ text: string }>('/file', { path, workspaceRoot })).text;
  }

  /** Settles once the turn has started, or was refused. One request asks for all that wait. */
  private outcome(id: string): Promise<void> {
    if (this.pending.size === 0) window.setTimeout(this.askOutcomes, OUTCOME_POLL_MS);
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  private readonly askOutcomes = async (): Promise<void> => {
    try {
      const { outcomes } = await this.post<{ outcomes: Array<{ id: string; refused: string | null }> }>('/outcomes', { ids: [...this.pending.keys()] });
      for (const { id, refused } of outcomes) {
        const waiting = this.pending.get(id);
        this.pending.delete(id);
        if (refused === null) waiting?.resolve();
        else waiting?.reject(new Error(refused));
      }
    } catch {
      // Asked again below. The page already says when its session does not answer.
    }
    if (this.pending.size > 0) window.setTimeout(this.askOutcomes, OUTCOME_POLL_MS);
  };

  private async post<T>(url: string, body: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
        body: JSON.stringify(body),
      });
    } catch (err) {
      this.onreachable(false);
      throw err;
    }
    // Another session's server may have taken over the port, and does not know this page.
    this.onreachable(res.status !== 403);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data as T;
  }
}

/** After this many refusals in a row the page stops asking. Claude cuts off a page that goes on, for the whole conversation. */
const REFUSALS = 2;

/** Claude as the MCP Apps host. Each call of the page passes Claude's permission check there. */
export class ClaudeAppHost extends McpApp implements SidebarHost {
  /** Told when Claude refuses to refresh the page, and when it does so again. */
  onreachable: (reachable: boolean) => void = () => {};
  private refused = 0;

  constructor() {
    super({ name: 'Workstream', version: '0.2.0' }, { availableDisplayModes: ['inline', 'fullscreen'] });
  }

  /** Asks again, once the person has allowed it. */
  resume(): void {
    this.refused = 0;
  }

  override callServerTool: McpApp['callServerTool'] = async (params, options) => {
    if (params.name !== 'app_get_snapshot') return super.callServerTool(params, options);
    if (this.refused >= REFUSALS) throw new Error('Claude refuses to refresh this page');
    const failed = () => {
      this.refused += 1;
      if (this.refused >= REFUSALS) this.onreachable(false);
    };
    try {
      const result = await super.callServerTool(params, options);
      if (result.isError) {
        failed();
      } else {
        this.refused = 0;
        this.onreachable(true);
      }
      return result;
    } catch (err) {
      failed();
      throw err;
    }
  };

  override sendMessage: McpApp['sendMessage'] = async (params, options) => {
    const result = await super.sendMessage(params, options);
    if (result.isError) throw new Error('Claude did not take the message');
    return result;
  };
}
