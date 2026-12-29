import type { App as McpApp } from '@modelcontextprotocol/ext-apps';

/** The part of an MCP Apps host that the sidebar uses. */
export type SidebarHost = Pick<
  McpApp,
  'connect' | 'getHostContext' | 'callServerTool' | 'sendMessage' | 'openLink' | 'ontoolinput' | 'ontoolresult' | 'onhostcontextchanged'
>;

/** Whether the page runs in a browser, served by `server/page-server.ts`, and not inside an MCP Apps host. */
export const isLocalPage = () => document.documentElement.dataset.page === 'local';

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
