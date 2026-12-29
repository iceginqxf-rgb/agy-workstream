import path from 'node:path';

// Keep standalone hooks aligned with pluginDataDir() in server/index.ts.
export function pluginDataDir() {
  return (
    process.env.WORKSTREAM_DATA_DIR ||
    process.env.PLUGIN_DATA ||
    path.join(process.env.HOME || '/tmp', '.gemini', 'config', 'plugin-data', 'harness-workstream')
  );
}
