import { z } from 'zod';

import { isProjectStatus, STANDARD_STATUSES } from './task-status.js';

// The SDK uses input-mode JSON Schema. Advertise only known keys as before,
// while still stripping extra keys from calls made by older clients.
export function toolObject<T extends z.core.$ZodShape>(shape: T) {
  return z.object(shape).meta({ additionalProperties: false });
}

// v4's int() adds safe-integer limits and url() rewrites the supplied string.
export const IntegerSchema = z.number()
  .refine(Number.isInteger, 'Expected integer, received float')
  .meta({ type: 'integer' });
const UrlSchema = z.string().refine(value => URL.canParse(value), 'Invalid url').meta({ format: 'uri' });

// Preserve the messages exposed by the SDK for JSON arguments. Explicit
// schema messages (task IDs, Handoff lengths, question context) take priority.
export const toolInputError: z.core.$ZodErrorMap = issue => {
  const input = issue.input;
  const received = input === null ? 'null' : Array.isArray(input) ? 'array' : typeof input;
  switch (issue.code) {
    case 'invalid_type':
      if (input === undefined) return 'Required';
      return `Expected ${issue.expected === 'record' ? 'object' : issue.expected}, received ${received}`;
    case 'invalid_value': {
      if (input === undefined) return 'Required';
      const choices = issue.values.map(value => `'${String(value)}'`).join(' | ');
      return typeof input === 'string'
        ? `Invalid enum value. Expected ${choices}, received '${input}'`
        : `Expected ${choices}, received ${received}`;
    }
    case 'invalid_key':
      return issue.issues[0]?.message;
    case 'unrecognized_keys':
      return `Unrecognized key(s) in object: ${issue.keys.map(key => `'${key}'`).join(', ')}`;
    case 'invalid_format':
      if (issue.format === 'regex') return 'Invalid';
      break;
    case 'too_small':
    case 'too_big': {
      const min = issue.code === 'too_small';
      const limit = min ? issue.minimum : issue.maximum;
      const bound = min ? 'at least' : 'at most';
      if (issue.origin === 'string') return `String must contain ${bound} ${limit} character(s)`;
      if (issue.origin === 'array') return `Array must contain ${bound} ${limit} element(s)`;
      if (issue.origin === 'number') {
        return `Number must be ${min ? 'greater' : 'less'} than${issue.inclusive ? ' or equal to' : ''} ${limit}`;
      }
    }
  }
};

export const TaskStatusSchema = z.union([z.enum(STANDARD_STATUSES), z.string().refine(isProjectStatus)]);

export const TaskPrioritySchema = z.enum(['Urgent', 'High', 'Medium', 'Low']);

export const TaskIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Task ID must be alphanumeric with _ or -, max 64 chars');

export const StageSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Stage must be alphanumeric with _ or -, max 64 chars');

export const TaskLinkSchema = z.union([
  z.strictObject({ session_id: z.string().min(1) }),
  z.strictObject({ pr_url: UrlSchema }),
  z.strictObject({
    document: toolObject({
      path: z.string().min(1),
      label: z.string().optional(),
    }),
  }),
  z.strictObject({
    url: toolObject({
      url: UrlSchema,
      label: z.string().optional(),
    }),
  }),
  z.strictObject({
    experiment: toolObject({
      path: z.string().min(1),
      label: z.string().optional(),
    }),
  }),
]);

export const FieldValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);

export const GitHubIssueRefSchema = toolObject({
  owner: z.string().min(1),
  repo: z.string().min(1),
  number: IntegerSchema.positive(),
  url: UrlSchema,
  nodeId: z.string().optional(),
  projectItemId: z.string().optional(),
  lastSyncedAt: z.string().optional(),
});

// OpenAI strict structured outputs cannot omit keys, so optional fields arrive
// as explicit null. These schemas accept null and normalize it to undefined so
// the parsed output keeps the original optional-type contract.
function nullishField<T extends z.ZodType>(schema: T) {
  return schema.nullish().transform((value) => value ?? undefined);
}

export const HandoffCommandRunSchema = toolObject({
  command: z.string().min(1),
  exitCode: IntegerSchema,
  observation: z.string().min(1),
});

export const HandoffInteractiveCheckSchema = toolObject({
  action: z.string().min(1),
  observed: z.string().min(1),
});

// OpenAI Structured Outputs strict mode requires every property key to appear
// in `required`; optional fields are therefore emitted as `type: [T, "null"]`
// in HANDOFF_JSON_SCHEMA, and the zod schemas below accept null on those fields
// so JSON generated against that schema still validates.
export const HandoffDiscoveredIssueSchema = toolObject({
  severity: z.enum(['blocking', 'non_blocking', 'suggestion']),
  description: z.string().min(1),
  suggestedFix: nullishField(z.string()),
});

export const HandoffPayloadSchema = toolObject({
  whatWasImplemented: z
    .string()
    .min(50, 'whatWasImplemented must be at least 50 characters describing concrete work done'),
  whatWasLeftUndone: z.string(),
  verification: toolObject({
    commandsRun: z.array(HandoffCommandRunSchema),
    interactiveChecks: nullishField(z.array(HandoffInteractiveCheckSchema)),
  }),
  tests: toolObject({
    added: z
      .array(
        toolObject({
          file: z.string().min(1),
          cases: z.array(
            toolObject({
              name: z.string().min(1),
              verifies: z.string().min(1),
            })
          ),
        })
      )
      .optional(),
    updated: z.array(z.string()).optional(),
    coverage: z.string().optional(),
  }).optional(),
  discoveredIssues: z.array(HandoffDiscoveredIssueSchema),
  skillFeedback: toolObject({
    followedProcedure: z.boolean(),
    deviations: z.array(
      toolObject({
        step: z.string().min(1),
        whatIDidInstead: z.string().min(1),
        why: z.string().min(1),
      })
    ),
    suggestedChanges: z.string().optional(),
  }).optional(),
  salientSummary: z.string().min(10, 'salientSummary must be at least 10 characters'),
});

export const HandoffSubmissionSchema = toolObject({
  workerId: z.string().min(1),
  taskId: TaskIdSchema,
  successState: z.enum(['success', 'partial', 'failure']),
  returnToOrchestrator: z.boolean(),
  commitId: nullishField(z.string()),
  repoPath: nullishField(z.string()),
  validatorsPassed: nullishField(z.boolean()),
  handoff: HandoffPayloadSchema,
});

export const SkillNameSchema = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const WorkerSkillsSchema = z.array(SkillNameSchema).max(5)
  .transform((names) => [...new Set(names)])
  .optional()
  .describe('Omit for automatic skill hints from the task title, [] to disable, or request only these names in order.');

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

// Keep enum failures at roleOverrides.<key> instead of a single unknown-keys
// error at roleOverrides. The SDK serializes the input side of the pipe.
const overrideRoles = WorkerRoleSchema.exclude(['default']);
export const RoleOverrideKeySchema = z.string().pipe(overrideRoles).meta({ enum: overrideRoles.options });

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

export const WorkerProfileSelectionSchema = toolObject({
  provider: WorkerProviderSchema,
  model: z.string().min(1),
  reasoningEffort: ReasoningEffortSchema,
});

export const AskQuestionItemSchema = toolObject({
  header: z.string().min(1).max(20),
  question: z.string().min(1),
  context: z.string().min(5, 'Each question MUST include context explaining why you are asking'),
  detailedContext: z.string().optional(),
  options: z.array(z.string().min(1)).min(1),
  multiSelect: z.boolean().optional(),
});

// OpenAI Structured Outputs strict mode rules enforced here:
// every object sets additionalProperties: false and lists ALL of its
// properties keys in required; genuinely optional fields accept null so the
// model can always emit them (`type: ['string', 'null']` unions).
export const HANDOFF_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['successState', 'returnToOrchestrator', 'commitId', 'validatorsPassed', 'handoff'],
  properties: {
    successState: { type: 'string', enum: ['success', 'partial', 'failure'] },
    returnToOrchestrator: { type: 'boolean' },
    commitId: { type: ['string', 'null'] },
    validatorsPassed: { type: ['boolean', 'null'] },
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
          required: ['commandsRun', 'interactiveChecks'],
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
            interactiveChecks: {
              type: ['array', 'null'],
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['action', 'observed'],
                properties: {
                  action: { type: 'string' },
                  observed: { type: 'string' },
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
            required: ['severity', 'description', 'suggestedFix'],
            properties: {
              severity: { type: 'string', enum: ['blocking', 'non_blocking', 'suggestion'] },
              description: { type: 'string' },
              suggestedFix: { type: ['string', 'null'] },
            },
          },
        },
        salientSummary: { type: 'string', minLength: 10 },
      },
    },
  },
} as const;
