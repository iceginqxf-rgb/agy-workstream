/** Stands in for the Claude desktop app around an MCP App. `tests/claude-code.test.ts` serves it to a real browser. */
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

const post = async (url: string, body: unknown = {}) =>
  (await fetch(url, { method: 'POST', body: JSON.stringify(body) })).json();

const { html, result } = await post('/page');
const frame = document.querySelector('iframe')!;
const bridge = new AppBridge(null, { name: 'Claude', version: '0.0.0' }, { serverTools: {}, message: { text: {} } }, {
  hostContext: { displayMode: 'inline', availableDisplayModes: ['inline', 'fullscreen'], locale: 'en-US' },
});
bridge.oncalltool = (params) => post('/tool', params);
bridge.onmessage = (params) => post('/message', params);
bridge.onrequestdisplaymode = async ({ mode }) => ({ mode });
bridge.oninitialized = () => void bridge.sendToolResult(result);
await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
frame.srcdoc = html;
