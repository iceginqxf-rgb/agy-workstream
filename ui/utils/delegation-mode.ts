import type { MessageKey } from '../i18n';
import type { DelegationMode } from '../types';

export type ModeRole = 'Orchestrator' | 'Worker';

export interface ModeStage {
  labelKey: MessageKey;
  /** Shown untranslated in every locale. */
  roles: ModeRole[];
  noteKey: MessageKey;
}

export interface ModeMeta {
  mode: DelegationMode;
  labelKey: MessageKey;
  /** Estimated Orchestrator token savings and how often Workers are called. */
  summaryKey: MessageKey;
  /** Research, plan, execute, review. */
  stages: [ModeStage, ModeStage, ModeStage, ModeStage];
  /** Mirrors getAutoRetryLimit in server/workers/runner.ts. */
  autoRetries: number;
}

function stages(
  mode: DelegationMode,
  research: ModeRole[],
  plan: ModeRole[],
  execute: ModeRole[],
  review: ModeRole[]
): ModeMeta['stages'] {
  return [
    { labelKey: 'settings.mode.stage.research', roles: research, noteKey: `settings.mode.${mode}.research` },
    { labelKey: 'settings.mode.stage.plan', roles: plan, noteKey: `settings.mode.${mode}.plan` },
    { labelKey: 'settings.mode.stage.execute', roles: execute, noteKey: `settings.mode.${mode}.execute` },
    { labelKey: 'settings.mode.stage.review', roles: review, noteKey: `settings.mode.${mode}.review` },
  ];
}

const O: ModeRole[] = ['Orchestrator'];
const W: ModeRole[] = ['Worker'];
const BOTH: ModeRole[] = ['Orchestrator', 'Worker'];

export const MODES: ModeMeta[] = [
  {
    mode: 'default',
    labelKey: 'settings.mode.default',
    summaryKey: 'settings.mode.default.summary',
    stages: stages('default', O, O, W, O),
    autoRetries: 0,
  },
  {
    mode: 'balanced',
    labelKey: 'settings.mode.balanced',
    summaryKey: 'settings.mode.balanced.summary',
    stages: stages('balanced', BOTH, O, W, BOTH),
    autoRetries: 1,
  },
  {
    mode: 'extreme',
    labelKey: 'settings.mode.extreme',
    summaryKey: 'settings.mode.extreme.summary',
    stages: stages('extreme', W, O, W, W),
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
