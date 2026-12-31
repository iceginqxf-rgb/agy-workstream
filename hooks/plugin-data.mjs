import path from 'node:path';

// Hooks run directly under Node. Fail open if the plugin has not been built yet.
export const { DATA_DIR, HOST, PROFILES_FILE, isDisallowedWorkspaceRoot } = await import('../dist/server/data-dir.js').catch(() => {
  process.stdout.write('{}');
  process.exit(0);
});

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
