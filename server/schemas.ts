import { z } from 'zod';

export const TaskStatusSchema = z.enum([
  'todo',
  'in_progress',
  'in_review',
  'done',
  'canceled',
]);

export const TaskPrioritySchema = z.enum(['Urgent', 'High', 'Medium', 'Low']);

export const TaskIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Task ID must be alphanumeric with _ or -, max 64 chars');

export const StageSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Stage must be alphanumeric with _ or -, max 64 chars');

export const TaskLinkSchema = z.union([
  z.object({ session_id: z.string().min(1) }).strict(),
  z.object({ pr_url: z.string().url() }).strict(),
  z
    .object({
      document: z.object({
        path: z.string().min(1),
        label: z.string().optional(),
      }),
    })
    .strict(),
  z
    .object({
      url: z.object({
        url: z.string().url(),
        label: z.string().optional(),
      }),
    })
    .strict(),
  z
    .object({
      experiment: z.object({
        path: z.string().min(1),
        label: z.string().optional(),
      }),
    })
    .strict(),
]);

export const FieldValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);

export const GitHubIssueRefSchema = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
  number: z.number().int().positive(),
  url: z.string().url(),
  nodeId: z.string().optional(),
  projectItemId: z.string().optional(),
  lastSyncedAt: z.string().optional(),
});

export const HandoffCommandRunSchema = z.object({
  command: z.string().min(1),
  exitCode: z.number().int(),
  observation: z.string().min(1),
});

export const HandoffInteractiveCheckSchema = z.object({
  action: z.string().min(1),
  observed: z.string().min(1),
});

export const HandoffDiscoveredIssueSchema = z.object({
  severity: z.enum(['blocking', 'non_blocking', 'suggestion']),
  description: z.string().min(1),
  suggestedFix: z.string().optional(),
});

export const HandoffPayloadSchema = z.object({
  whatWasImplemented: z
    .string()
    .min(50, 'whatWasImplemented must be at least 50 characters describing concrete work done'),
  whatWasLeftUndone: z.string(),
  verification: z.object({
    commandsRun: z.array(HandoffCommandRunSchema),
    interactiveChecks: z.array(HandoffInteractiveCheckSchema).optional(),
  }),
  tests: z
    .object({
      added: z
        .array(
          z.object({
            file: z.string().min(1),
            cases: z.array(
              z.object({
                name: z.string().min(1),
                verifies: z.string().min(1),
              })
            ),
          })
        )
        .optional(),
      updated: z.array(z.string()).optional(),
      coverage: z.string().optional(),
    })
    .optional(),
  discoveredIssues: z.array(HandoffDiscoveredIssueSchema),
  skillFeedback: z
    .object({
      followedProcedure: z.boolean(),
      deviations: z.array(
        z.object({
          step: z.string().min(1),
          whatIDidInstead: z.string().min(1),
          why: z.string().min(1),
        })
      ),
      suggestedChanges: z.string().optional(),
    })
    .optional(),
  salientSummary: z.string().min(10, 'salientSummary must be at least 10 characters'),
});

export const HandoffSubmissionSchema = z.object({
  workerId: z.string().min(1),
  taskId: TaskIdSchema,
  successState: z.enum(['success', 'partial', 'failure']),
  returnToOrchestrator: z.boolean(),
  commitId: z.string().optional(),
  repoPath: z.string().optional(),
  validatorsPassed: z.boolean().optional(),
  handoff: HandoffPayloadSchema,
});

export const WorkerProviderSchema = z.enum([
  'codex',
  'droid',
  'pi',
  'claude',
  'antigravity',
]);

export const ReasoningEffortSchema = z.enum([
  'none',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
]);

export const WorkerRoleSchema = z.enum([
  'default',
  'implementation',
  'review',
  'research',
  'verification',
]);

export const UiLanguagePreferenceSchema = z.enum([
  'auto',
  'en',
  'zh-CN',
  'zh-TW',
  'ja',
  'ko',
  'de',
  'fr',
  'es',
  'pt-BR',
  'ru',
]);

export const DelegationModeSchema = z.enum(['default', 'balanced', 'extreme']);

export const WorkerProfileSelectionSchema = z.object({
  provider: WorkerProviderSchema,
  model: z.string().min(1),
  reasoningEffort: ReasoningEffortSchema,
});

export const AskQuestionItemSchema = z.object({
  header: z.string().min(1).max(20),
  question: z.string().min(1),
  context: z.string().min(5, 'Each question MUST include context explaining why you are asking'),
  detailedContext: z.string().optional(),
  options: z.array(z.string().min(1)).min(1),
  multiSelect: z.boolean().optional(),
});

export const HANDOFF_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['successState', 'returnToOrchestrator', 'handoff'],
  properties: {
    successState: { type: 'string', enum: ['success', 'partial', 'failure'] },
    returnToOrchestrator: { type: 'boolean' },
    commitId: { type: 'string' },
    validatorsPassed: { type: 'boolean' },
    handoff: {
      type: 'object',
      additionalProperties: false,
      required: [
        'whatWasImplemented',
        'whatWasLeftUndone',
        'verification',
        'discoveredIssues',
        'salientSummary',
      ],
      properties: {
        whatWasImplemented: { type: 'string', minLength: 50 },
        whatWasLeftUndone: { type: 'string' },
        verification: {
          type: 'object',
          additionalProperties: false,
          required: ['commandsRun'],
          properties: {
            commandsRun: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['command', 'exitCode', 'observation'],
                properties: {
                  command: { type: 'string' },
                  exitCode: { type: 'integer' },
                  observation: { type: 'string' },
                },
              },
            },
          },
        },
        discoveredIssues: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['severity', 'description'],
            properties: {
              severity: { type: 'string', enum: ['blocking', 'non_blocking', 'suggestion'] },
              description: { type: 'string' },
              suggestedFix: { type: 'string' },
            },
          },
        },
        salientSummary: { type: 'string', minLength: 10 },
      },
    },
  },
} as const;
