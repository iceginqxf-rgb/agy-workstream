import { HOST } from './data-dir.js';
import type { WorkerRunMeta } from './types.js';

export const KiB = 1024;
export const TOOL_FRAME_BYTES = 512 * KiB;
export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function jsonResult(text: string, data: unknown) {
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: data as Record<string, unknown>,
  };
}

// The detached worker host must check the same result the MCP server will send.
export interface NativeDispatch {
  label: string;
  validator: boolean;
  requestIdBytes: number;
}

export function nativeDispatchResult(worker: WorkerRunMeta, { label, validator }: NativeDispatch) {
  const intro = validator
    ? `Prepared validator brief ${worker.workerId} for ${label}.`
    : `Prepared native subagent brief for ${worker.workerId} (${label}).`;
  const tool = HOST === 'claude-code' ? 'the Agent tool' : 'invoke_subagent';
  return jsonResult(`${intro} Give the returned nativeSubagentBrief to ${tool}.`, { worker });
}

export function assertNativeDispatchFits(worker: WorkerRunMeta, dispatch: NativeDispatch) {
  const result = nativeDispatchResult(worker, dispatch);
  const envelope = jsonBytes({ jsonrpc: '2.0', id: 0, result }) - jsonBytes(0);
  if (envelope + dispatch.requestIdBytes + 1 >= TOOL_FRAME_BYTES) {
    const hint = dispatch.validator
      ? 'Shorten the review target, task title or plan.md.'
      : 'Shorten the prompt or plan.md, or pass includePlan: false.';
    throw new Error(`Native brief exceeds the MCP response limit (512 KiB). No worker was started. ${hint}`);
  }
}
