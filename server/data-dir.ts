import type { OrchestratorHost } from './host-types.js';
export type { OrchestratorHost };

/** The folder in a project that holds its workstream. Every host works on the same one. */
export const DATA_DIR = '.workstream';

/** The host this process serves. `claude-code/` names itself before it loads the server and the hooks. */
export const HOST: OrchestratorHost = process.env.WORKSTREAM_HOST === 'claude-code' ? 'claude-code' : 'antigravity';

/** The provider that is the host itself. Its workers are subagents of the conversation. The other host's is a CLI. */
export const NATIVE_PROVIDER = HOST === 'claude-code' ? 'claude' : 'antigravity';

/** Worker settings are the only project data a host keeps to itself: each has other CLIs to choose from. */
export const PROFILES_FILE = HOST === 'claude-code' ? 'profiles.claude-code.json' : 'profiles.json';
