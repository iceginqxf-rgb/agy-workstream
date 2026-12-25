import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  formatRailAgentComment,
  parseGitHubRemote,
  RAIL_TO_STATUS,
  reconcileRemoteProjectItems,
  STATUS_TO_RAIL,
  stripTaskPrefix,
  type RemoteProjectItem,
} from '../server/rail/github-sync.js';
import { HandoffSubmissionSchema } from '../server/schemas.js';
import { WorkstreamStore } from '../server/storage.js';
import { WORKER_ADAPTERS } from '../server/workers/adapters.js';
import { parseWorkerTranscript } from '../server/workers/transcript.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('WorkstreamStore', () => {
  it('supports task CRUD, plan.md generation, and 5-type link dedupe/removal', () => {
    const tmp = makeTempDir('ws-store-');
    try {
      const store = new WorkstreamStore({ workspaceRoot: tmp, pluginDataDir: path.join(tmp, 'data') });
      const t1 = store.createTask({
        title: 'Build auth module',
        notes: 'Use JWT cookies',
        priority: 'High',
        links: [{ pr_url: 'https://github.com/org/repo/pull/12' }],
      });
      assert.equal(t1.id, 'TASK-1');
      assert.equal(t1.status, 'todo');
      assert.equal(fs.existsSync(store.taskPlanPath('TASK-1')), true);

      const t2 = store.createTask({
        title: 'Add login tests',
        parentTaskId: 'TASK-1',
      });
      assert.equal(t2.id, 'TASK-2');
      assert.equal(t2.parentTaskId, 'TASK-1');

      const updated = store.updateTask('TASK-1', {
        status: 'in_review',
        stage: 'qa',
        fields: { risk: 'low', retries: 1 },
        addLinks: [
          { url: { url: 'https://example.com/spec', label: 'Spec v1' } },
          { session_id: 'wrk_abc' },
        ],
        removeLinks: [{ pr_url: 'https://github.com/org/repo/pull/12' }],
      });
      assert.equal(updated.status, 'in_review');
      assert.equal(updated.stage, 'qa');
      assert.equal(updated.fields.risk, 'low');
      assert.equal(updated.links.some((l) => 'pr_url' in l), false);
      assert.equal(updated.links.some((l) => 'session_id' in l && l.session_id === 'wrk_abc'), true);

      // Update label via remove-then-add in the same call (matches doc §3.2)
      const relabeled = store.updateTask('TASK-1', {
        removeLinks: [{ url: { url: 'https://example.com/spec' } }],
        addLinks: [{ url: { url: 'https://example.com/spec', label: 'Spec v2' } }],
      });
      const specLink = relabeled.links.find((l): l is { url: { url: string; label?: string } } => 'url' in l);
      assert.equal(specLink?.url.label, 'Spec v2');

      const ledger = store.updateLedger({
        progressEstimate: 55,
        current: 'Auth module under review',
        historyEntry: 'Opened PR #12',
      });
      assert.equal(ledger.progressEstimate, 55);
      assert.equal(ledger.history.length, 1);

      const qSet = store.queueQuestions({
        taskId: 'TASK-1',
        questions: [
          {
            header: 'Auth mode',
            question: 'Should sessions expire after 7 days?',
            context: 'Choosing session TTL affects cookie rotation policy.',
            options: ['7 days (Recommended)', '30 days'],
          },
        ],
      });
      assert.equal(qSet.status, 'pending');
      const answered = store.answerQuestionSet(qSet.id, [
        { header: 'Auth mode', question: 'Should sessions expire after 7 days?', answer: '7 days (Recommended)' },
      ]);
      assert.equal(answered.status, 'answered');

      const profiles = store.updateProfiles({
        defaultProfile: { provider: 'droid', model: 'claude-sonnet-4-5', reasoningEffort: 'medium' },
        autoNotifyOrchestrator: false,
      });
      assert.equal(profiles.defaultProfile.provider, 'droid');
      assert.equal(profiles.autoNotifyOrchestrator, false);

      const post = store.postThreadUpdate({ text: 'Ready to verify `TASK-1` and `TASK-2`.' });
      assert.deepEqual(post.taskIds, ['TASK-1', 'TASK-2']);

      const del = store.deleteTask('TASK-2');
      assert.equal(del.deleted, true);
      assert.equal(store.readTask('TASK-2'), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('HandoffSubmissionSchema', () => {
  it('rejects short whatWasImplemented and accepts valid handoff', () => {
    const bad = HandoffSubmissionSchema.safeParse({
      workerId: 'wrk_1',
      taskId: 'TASK-1',
      successState: 'success',
      returnToOrchestrator: false,
      handoff: {
        whatWasImplemented: 'too short',
        whatWasLeftUndone: '',
        verification: { commandsRun: [] },
        discoveredIssues: [],
        salientSummary: 'Short summary ok',
      },
    });
    assert.equal(bad.success, false);

    const good = HandoffSubmissionSchema.safeParse({
      workerId: 'wrk_1',
      taskId: 'TASK-1',
      successState: 'success',
      returnToOrchestrator: true,
      handoff: {
        whatWasImplemented:
          'Implemented the Rail GitHub Project v2 status mapping helper and unit tests covering Fishbone linking.',
        whatWasLeftUndone: '',
        verification: {
          commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'All 4 test cases passed' }],
        },
        discoveredIssues: [],
        salientSummary: 'Completed mapping helper and verified with pnpm test.',
      },
    });
    assert.equal(good.success, true);
  });
});

describe('Worker CLI adapters', () => {
  const sampleParams = {
    workerId: 'wrk_test',
    taskId: 'TASK-1',
    prompt: 'Implement feature X and verify with tests.',
    model: 'test-model',
    reasoningEffort: 'high' as const,
    worktreePath: '/tmp/wt',
    sharedDir: '/tmp/shared',
    handoffSchemaPath: '/tmp/schema.json',
    lastMessagePath: '/tmp/last.txt',
    handoffOutputPath: '/tmp/handoff.json',
  };

  it('builds start and resume commands for codex, droid, pi, claude', () => {
    const codexStart = WORKER_ADAPTERS.codex.buildStartCommand(sampleParams);
    assert.ok(codexStart.args.includes('exec'));
    assert.ok(codexStart.args.includes('--output-schema'));
    assert.ok(codexStart.args.includes('model_reasoning_effort=high'));

    const codexResume = WORKER_ADAPTERS.codex.buildResumeCommand(sampleParams, 'sess_1', 'Fix lint');
    assert.ok(codexResume.args.includes('resume'));
    assert.ok(codexResume.args.includes('sess_1'));

    const droidStart = WORKER_ADAPTERS.droid.buildStartCommand(sampleParams);
    assert.ok(droidStart.args.includes('stream-json'));
    assert.ok(droidStart.args.includes('-m'));
    assert.ok(droidStart.args.includes('-r'));
    assert.ok(droidStart.args.includes('--trust-folder'));

    const droidToolEvt = WORKER_ADAPTERS.droid.parseEventLine(
      JSON.stringify({ type: 'tool_call', toolName: 'Execute', session_id: 'sess_d1' })
    );
    assert.equal(droidToolEvt.sessionId, 'sess_d1');
    assert.equal(droidToolEvt.activity, 'tool: Execute');

    const droidDoneEvt = WORKER_ADAPTERS.droid.parseEventLine(
      JSON.stringify({ type: 'completion', session_id: 'sess_d1', finalText: '{"whatWasImplemented":"x"}' })
    );
    assert.equal(droidDoneEvt.sessionId, 'sess_d1');
    assert.ok(droidDoneEvt.candidateHandoffJson);

    const piStart = WORKER_ADAPTERS.pi.buildStartCommand(sampleParams);
    assert.ok(piStart.args.includes('--thinking'));
    assert.ok(piStart.args.includes('--model'));

    const claudeResume = WORKER_ADAPTERS.claude.buildResumeCommand(sampleParams, 'cs_9', 'Add test');
    assert.ok(claudeResume.args.includes('--resume'));
    assert.ok(claudeResume.args.includes('cs_9'));
  });
});

describe('Rail GitHub helpers', () => {
  it('maps statuses bidirectionally and formats invisible HTML agent comments', () => {
    assert.equal(STATUS_TO_RAIL.in_progress, 'In Progress');
    assert.equal(STATUS_TO_RAIL.in_review, 'In Review');
    assert.equal(RAIL_TO_STATUS['in review'], 'in_review');

    const comment = formatRailAgentComment({
      provider: 'codex',
      session: 'wrk_123',
      status: 'running',
      summary: 'Working on TASK-1',
    });
    assert.ok(comment.startsWith('<!-- rail:agent '));
    assert.ok(comment.includes('"provider":"codex"'));
    assert.ok(comment.includes('"status":"running"'));

    assert.deepEqual(parseGitHubRemote('https://github.com/iceginqxf-rgb/agy-workstream.git'), {
      owner: 'iceginqxf-rgb',
      repo: 'agy-workstream',
    });
    assert.deepEqual(parseGitHubRemote('git@github.com:iceginqxf-rgb/rail.git'), {
      owner: 'iceginqxf-rgb',
      repo: 'rail',
    });
  });
});

describe('reconcileRemoteProjectItems', () => {
  const ctx = { owner: 'acme', repo: 'widgets' };

  function makeTask(overrides: Partial<import('../server/types.js').TaskRecord> = {}) {
    return {
      id: 'TASK-1',
      title: 'Local title',
      notes: 'local notes',
      status: 'todo' as const,
      stage: null,
      priority: 'Medium' as const,
      parentTaskId: null,
      fields: {},
      links: [
        { document: { path: '.workstream/tasks/TASK-1/plan.md', label: 'plan.md' } },
        { session_id: 'sess-1' },
        { pr_url: 'https://github.com/acme/widgets/pull/7' },
      ],
      githubIssue: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      ...overrides,
    };
  }

  it('imports a brand-new remote issue as a create entry', () => {
    const remote: RemoteProjectItem[] = [
      {
        itemId: 'PVTI_1',
        issueNodeId: 'I_1',
        number: 42,
        title: 'Remote-only task',
        body: 'Created in GitHub',
        url: 'https://github.com/acme/widgets/issues/42',
        repo: 'acme/widgets',
        statusName: 'In Progress',
        priorityName: 'High',
      },
    ];
    const res = reconcileRemoteProjectItems([], remote, ctx);
    assert.equal(res.updates.length, 0);
    assert.equal(res.creates.length, 1);
    assert.equal(res.creates[0].title, 'Remote-only task');
    assert.equal(res.creates[0].status, 'in_progress');
    assert.equal(res.creates[0].priority, 'High');
    assert.equal(res.creates[0].githubIssue.number, 42);
    assert.equal(res.creates[0].githubIssue.projectItemId, 'PVTI_1');
  });

  it('updates matched task status/priority while preserving local links', () => {
    const local = makeTask({
      id: 'TASK-9',
      title: 'Already synced',
      status: 'todo',
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 55,
        url: 'https://github.com/acme/widgets/issues/55',
      },
    });
    const remote: RemoteProjectItem[] = [
      {
        itemId: 'PVTI_9',
        issueNodeId: 'I_9',
        number: 55,
        title: 'Already synced',
        repo: 'acme/widgets',
        statusName: 'Done',
        priorityName: 'Urgent',
      },
    ];
    const res = reconcileRemoteProjectItems([local], remote, ctx);
    assert.equal(res.creates.length, 0);
    assert.equal(res.updates.length, 1);
    const patch = res.updates[0].patch;
    assert.equal(patch.status, 'done');
    assert.equal(patch.priority, 'Urgent');
    // Local links must not appear in the patch (they are preserved by updateTask).
    assert.equal('links' in patch, false);
    assert.equal('notes' in patch, false);
  });

  it('strips [TASK-N] prefix and matches by task id when issue link missing', () => {
    const local = makeTask({ id: 'TASK-3', title: 'Clean title', githubIssue: null });
    const remote: RemoteProjectItem[] = [
      {
        itemId: 'PVTI_3',
        issueNodeId: 'I_3',
        number: 77,
        title: '[TASK-3] Clean title',
        repo: 'acme/widgets',
        statusName: 'In Review',
        url: 'https://github.com/acme/widgets/issues/77',
      },
    ];
    const res = reconcileRemoteProjectItems([local], remote, ctx);
    assert.equal(res.updates.length, 1);
    assert.equal(res.updates[0].taskId, 'TASK-3');
    assert.equal(res.updates[0].patch.status, 'in_review');
    assert.equal(res.updates[0].patch.githubIssue?.number, 77);
    assert.equal(res.creates.length, 0);
    assert.equal(stripTaskPrefix('[TASK-3] Clean title'), 'Clean title');
  });

  it('does not create duplicates for items already claimed by issue number', () => {
    const local = makeTask({
      id: 'TASK-5',
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 99,
        url: 'https://github.com/acme/widgets/issues/99',
      },
    });
    const remote: RemoteProjectItem[] = [
      {
        itemId: 'PVTI_5',
        issueNodeId: 'I_5',
        number: 99,
        title: 'Synced issue',
        repo: 'acme/widgets',
        statusName: 'Todo',
      },
    ];
    const res = reconcileRemoteProjectItems([local], remote, ctx);
    assert.equal(res.creates.length, 0);
    // No status/priority change, but projectItemId is refreshed on the link.
    assert.equal(res.updates.length, 1);
    assert.equal(res.updates[0].patch.githubIssue?.projectItemId, 'PVTI_5');
    assert.equal(res.updates[0].patch.status, undefined);
    assert.equal(res.updates[0].patch.priority, undefined);
  });
});

describe('Lifecycle hooks', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');

  it('fails open for inactive conversations and blocks orchestrator edits when active', () => {
    const tmp = makeTempDir('ws-hook-');
    try {
      const inactiveOut = execFileSync('node', [path.join(repoRoot, 'hooks/pre-tool-use.mjs')], {
        input: JSON.stringify({
          conversationId: 'conv-other',
          workspacePaths: [tmp],
          toolCall: { name: 'edit_file', args: { Path: path.join(tmp, 'src/a.ts') } },
        }),
        encoding: 'utf8',
      });
      assert.equal(inactiveOut.trim(), '{}');

      // Activate workstream
      fs.mkdirSync(path.join(tmp, '.workstream'), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, '.workstream/state.json'),
        JSON.stringify({ active: true, orchestratorConversationId: 'conv-orch' }),
        'utf8'
      );

      const deniedOut = execFileSync('node', [path.join(repoRoot, 'hooks/pre-tool-use.mjs')], {
        input: JSON.stringify({
          conversationId: 'conv-orch',
          workspacePaths: [tmp],
          toolCall: { name: 'edit_file', args: { Path: path.join(tmp, 'src/a.ts') } },
        }),
        encoding: 'utf8',
      });
      const denied = JSON.parse(deniedOut) as { decision?: string };
      assert.equal(denied.decision, 'deny');

      const allowedPlanOut = execFileSync('node', [path.join(repoRoot, 'hooks/pre-tool-use.mjs')], {
        input: JSON.stringify({
          conversationId: 'conv-orch',
          workspacePaths: [tmp],
          toolCall: { name: 'write_file', args: { Path: path.join(tmp, '.workstream/tasks/TASK-1/plan.md') } },
        }),
        encoding: 'utf8',
      });
      assert.equal(allowedPlanOut.trim(), '{}');

      const stopIdleOut = execFileSync('node', [path.join(repoRoot, 'hooks/stop-check.mjs')], {
        input: JSON.stringify({
          conversationId: 'conv-orch',
          workspacePaths: [tmp],
          continuationActive: false,
        }),
        encoding: 'utf8',
      });
      assert.equal(stopIdleOut.trim(), '{}');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Worker transcript parser', () => {
  it('groups tool actions, extracts produced files, metrics, and user follow-ups', () => {
    const tmp = makeTempDir('ws-tr-');
    try {
      const eventsFile = path.join(tmp, 'events.jsonl');
      const lines = [
        JSON.stringify({
          ts: '2026-12-25T05:00:00Z',
          raw: JSON.stringify({ type: 'message', role: 'user', text: 'Initial brief' }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:01Z',
          raw: JSON.stringify({
            type: 'message',
            role: 'assistant',
            text: 'Now let me look at the codebase...',
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:02Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'c1',
            toolName: 'Create',
            parameters: { file_path: path.join(tmp, 'scripts/doctor.mjs') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:03Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'c2',
            toolName: 'Edit',
            parameters: { file_path: path.join(tmp, 'README.md') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:04Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'c3',
            toolName: 'Execute',
            parameters: { command: 'node scripts/doctor.mjs' },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:05Z',
          raw: JSON.stringify({ type: 'tool_result', id: 'c3', isError: false, value: 'PASS' }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:06Z',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Done! Created `scripts/doctor.mjs`.',
            numTurns: 4,
            durationMs: 12000,
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:01:00Z',
          type: 'user_followup',
          text: 'Please also add --json flag.',
        }),
        JSON.stringify({
          ts: '2026-12-25T05:01:01Z',
          raw: JSON.stringify({
            type: 'message',
            role: 'assistant',
            text: 'Let me add the flag now.',
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:01:02Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'c4',
            toolName: 'Edit',
            parameters: { file_path: path.join(tmp, 'scripts/doctor.mjs') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:01:03Z',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Added --json flag support.',
            numTurns: 2,
            durationMs: 5000,
          }),
        }),
      ];
      fs.writeFileSync(eventsFile, lines.join('\n') + '\n', 'utf8');

      const tr = parseWorkerTranscript('wrk_demo', eventsFile, tmp, tmp);
      assert.equal(tr.entries.length, 8);
      assert.equal(tr.entries[0].type, 'orchestrator_brief');
      assert.equal(tr.entries[1].type, 'assistant_message'); // intermediate note
      assert.equal(tr.entries[2].type, 'action_group');
      if (tr.entries[2].type === 'action_group') {
        assert.equal(tr.entries[2].counts.created, 1);
        assert.equal(tr.entries[2].counts.edited, 1);
        assert.equal(tr.entries[2].counts.commands, 1);
        assert.ok(tr.entries[2].summary.includes('Created 1 file'));
      }
      assert.equal(tr.entries[3].type, 'assistant_message'); // final receipt round 1
      assert.equal(tr.entries[4].type, 'user_followup');
      assert.equal(tr.entries[5].type, 'assistant_message'); // intermediate note round 2
      assert.equal(tr.entries[6].type, 'action_group'); // round 2 actions
      assert.equal(tr.entries[7].type, 'assistant_message'); // final receipt round 2
      assert.equal(tr.producedFiles.length, 2);
      assert.equal(tr.metrics.durationMs, 5000);
      assert.equal(tr.metrics.numTurns, 2);

      // === Round grouping assertions ===
      assert.equal(tr.rounds.length, 2);

      // Round 1: orchestrator brief
      const r1 = tr.rounds[0];
      assert.equal(r1.index, 1);
      assert.equal(r1.prompt.kind, 'orchestrator');
      assert.equal(r1.prompt.text, 'Initial brief');
      assert.equal(r1.execution.actions.length, 3);
      assert.equal(r1.execution.counts.created, 1);
      assert.equal(r1.execution.counts.edited, 1);
      assert.equal(r1.execution.counts.commands, 1);
      assert.equal(r1.execution.intermediateNotes.length, 1);
      assert.equal(r1.execution.intermediateNotes[0], 'Now let me look at the codebase...');
      assert.equal(r1.execution.durationMs, 12000);
      assert.ok(r1.execution.summary.includes('Created 1 file'));
      assert.ok(r1.execution.summary.includes('ran 1 command'));
      assert.ok(r1.execution.summary.includes('12s'));
      assert.equal(r1.receipt.finalText, 'Done! Created `scripts/doctor.mjs`.');
      assert.equal(r1.receipt.producedFiles.length, 2);

      // Round 2: user follow-up
      const r2 = tr.rounds[1];
      assert.equal(r2.index, 2);
      assert.equal(r2.prompt.kind, 'user');
      assert.equal(r2.prompt.text, 'Please also add --json flag.');
      assert.equal(r2.execution.actions.length, 1);
      assert.equal(r2.execution.counts.edited, 1);
      assert.equal(r2.execution.intermediateNotes.length, 1);
      assert.equal(r2.execution.intermediateNotes[0], 'Let me add the flag now.');
      assert.equal(r2.execution.durationMs, 5000);
      assert.ok(r2.execution.summary.toLowerCase().includes('made 1 edit'));
      assert.ok(r2.execution.summary.includes('5s'));
      assert.equal(r2.receipt.finalText, 'Added --json flag support.');
      // doctor.mjs was edited in round 2, so it should appear in round 2's producedFiles
      assert.ok(r2.receipt.producedFiles.some((f) => f.name === 'doctor.mjs'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
