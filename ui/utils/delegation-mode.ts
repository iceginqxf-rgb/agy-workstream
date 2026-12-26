import type { MessageKey } from '../i18n';
import type { DelegationMode } from '../types';

export interface ModeMeta {
  mode: DelegationMode;
  labelKey: MessageKey;
  /** Research, plan & review, Orchestrator token savings. */
  pointKeys: [MessageKey, MessageKey, MessageKey];
  workerCostKey: MessageKey;
  /** Mirrors getAutoRetryLimit in server/workers/runner.ts. */
  autoRetries: number;
}

export const MODES: ModeMeta[] = [
  {
    mode: 'default',
    labelKey: 'settings.mode.default',
    pointKeys: ['settings.mode.default.desc1', 'settings.mode.default.desc2', 'settings.mode.default.desc3'],
    workerCostKey: 'settings.mode.default.workerCost',
    autoRetries: 0,
  },
  {
    mode: 'balanced',
    labelKey: 'settings.mode.balanced',
    pointKeys: ['settings.mode.balanced.desc1', 'settings.mode.balanced.desc2', 'settings.mode.balanced.desc3'],
    workerCostKey: 'settings.mode.balanced.workerCost',
    autoRetries: 1,
  },
  {
    mode: 'extreme',
    labelKey: 'settings.mode.extreme',
    pointKeys: ['settings.mode.extreme.desc1', 'settings.mode.extreme.desc2', 'settings.mode.extreme.desc3'],
    workerCostKey: 'settings.mode.extreme.workerCost',
    autoRetries: 2,
  },
];

/** The mode awaiting confirmation, or null when there is nothing to confirm. */
export function resolvePendingMode(
  current: DelegationMode,
  requested: DelegationMode | null
): DelegationMode | null {
  return requested && requested !== current ? requested : null;
}
