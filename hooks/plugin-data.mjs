import path from 'node:path';

// Keep aligned with server/data-dir.ts.
export const DATA_DIR = '.workstream';
export const HOST = process.env.WORKSTREAM_HOST === 'claude-code' ? 'claude-code' : 'antigravity';
export const PROFILES_FILE = HOST === 'claude-code' ? 'profiles.claude-code.json' : 'profiles.json';

/** Whether this conversation plans and delegates in the project of `state`. */
export const isOrchestrator = (state, conversationId) =>
  state?.active === true && state.orchestratorConversationId === conversationId &&
  (state.orchestratorHost ?? HOST) === HOST;

// Keep standalone hooks aligned with pluginDataDir() in server/index.ts.
export function pluginDataDir() {
  return (
    process.env.WORKSTREAM_DATA_DIR ||
    process.env.PLUGIN_DATA ||
    path.join(process.env.HOME || '/tmp', '.gemini', 'config', 'plugin-data', 'harness-workstream')
  );
}
