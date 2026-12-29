/** The agent that runs the main conversation, for its icon. */
export const ORCHESTRATOR = typeof document !== 'undefined' && document.documentElement.dataset?.host === 'claude' ? 'claude' : 'antigravity';
