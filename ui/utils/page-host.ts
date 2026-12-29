import { App as McpApp } from '@modelcontextprotocol/ext-apps';

/** The part of an MCP Apps host that the sidebar uses. */
export type SidebarHost = Pick<
  McpApp,
  'connect' | 'getHostContext' | 'callServerTool' | 'sendMessage' | 'openLink' | 'ontoolinput' | 'ontoolresult' | 'onhostcontextchanged'
>;

/** Whether Claude shows the page. */
export const inClaude = () => document.documentElement.dataset.host === 'claude';

/** After this many failures in a row the page stops asking. Claude cuts off a page that goes on, for the whole conversation. */
const FAILURES = 2;

/** Whether the page makes this call by itself, again and again. */
const isPoll = ({ name, arguments: args }: Parameters<McpApp['callServerTool']>[0]) =>
  name === 'app_get_snapshot' ||
  name === 'app_get_worker_transcript' ||
  (name === 'app_trigger_github_sync' && args?.ifStaleMs !== undefined);

/** Claude as the MCP Apps host. Each call of the page passes Claude's permission check there. */
export class ClaudeAppHost extends McpApp implements SidebarHost {
  /** Told which tools the page has stopped polling, each time that changes. */
  onstopped: (tools: string[]) => void = () => {};
  private failures = new Map<string, number>();
  private pending = new Map<string, ReturnType<McpApp['callServerTool']>>();

  constructor() {
    // Claude moves a page beside the conversation by itself only if the page names no other place.
    super({ name: 'Workstream', version: '0.2.0' }, { availableDisplayModes: ['fullscreen'] });
  }

  /** Whether the page sits in the conversation and can move beside it. */
  canMoveBeside(): boolean {
    const { displayMode, availableDisplayModes } = this.getHostContext() ?? {};
    return displayMode === 'inline' && Boolean(availableDisplayModes?.includes('fullscreen'));
  }

  /** Claude allows this only right after a press on the page. */
  async moveBeside(): Promise<boolean> {
    try {
      return (await this.requestDisplayMode({ mode: 'fullscreen' })).mode === 'fullscreen';
    } catch {
      return false;
    }
  }

  /** Polls again, once the person has allowed it. */
  resume(): void {
    this.failures.clear();
    this.onstopped([]);
  }

  override callServerTool: McpApp['callServerTool'] = (params, options) => {
    if (!isPoll(params)) return super.callServerTool(params, options);
    // While Claude asks the person about a call, the same one must not ask again.
    const key = JSON.stringify([params.name, params.arguments]);
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.stopped().includes(params.name)) return Promise.reject(new Error(`The page has stopped calling ${params.name}`));
    const call = super.callServerTool(params, options)
      .then(
        (result) => {
          this.count(params.name, Boolean(result.isError));
          return result;
        },
        (err: unknown) => {
          this.count(params.name, true);
          throw err;
        }
      )
      .finally(() => this.pending.delete(key));
    this.pending.set(key, call);
    return call;
  };

  override sendMessage: McpApp['sendMessage'] = async (params, options) => {
    const result = await super.sendMessage(params, options);
    if (result.isError) throw new Error('Claude did not take the message');
    return result;
  };

  /** Claude has no file pane that a page can open. */
  async readFile(path: string, workspaceRoot: string | null): Promise<string> {
    const { isError, content, structuredContent } = await this.callServerTool({
      name: 'app_read_file',
      arguments: { path, ...(workspaceRoot && { workspaceRoot }) },
    });
    const said = content?.[0];
    if (isError) throw new Error(said?.type === 'text' ? said.text : 'Claude did not read the file');
    return String(structuredContent?.text ?? '');
  }

  private stopped(): string[] {
    return [...this.failures].filter(([, count]) => count >= FAILURES).map(([name]) => name);
  }

  private count(name: string, failed: boolean): void {
    const before = this.stopped().length;
    if (failed) this.failures.set(name, (this.failures.get(name) ?? 0) + 1);
    else this.failures.delete(name);
    const stopped = this.stopped();
    if (stopped.length !== before) this.onstopped(stopped);
  }
}
