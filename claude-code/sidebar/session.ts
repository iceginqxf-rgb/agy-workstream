import type { HandoffRecord, ReasoningEffort, TranscriptRound, TranscriptSegment, WorkerRunMeta } from '../../ui/types';
import { resolveEffortChoices, buildModelOptions } from '../../ui/utils/cli-models';
import { actionLine, receiptStatusPill, stepsSummary } from '../../ui/utils/session-labels';
import {
  countOperations,
  formatDuration,
  handoffRoundAt,
  messageTime,
  processingStartedAt,
  replyState,
  replyTime,
  roundDurationMs,
  splitReply,
} from '../../ui/utils/session-view';
import { stripDuplicatedRolePrefix, workerRoleLabelKey } from '../../ui/utils/worker-roles';
import { ROUNDS_STEP, type Session } from './sidebar';
import {
  badge, button, callout, card, chevron, clip, code, column, dim, empty, flexible, icon, isDesktop, listRow, markdown, picture, pillButton, roleBadge, row,
  select, spacer, text, toggle, workerIcon, type Node, type Tone, type View,
} from './kit';
import { ICONS, brandSvg } from './icons';

const BRIEF_LINES = 5;
const MAX_FILES = 4;

const PILL_TONES = { ok: 'success', warn: 'warning', danger: 'error' } as const;
const SEVERITY_TONES: Record<string, Tone> = { blocking: 'error', suggestion: 'suggestion' };

/** A line that folds what is beneath it. */
function disclosure(v: View, session: Session, id: string, label: string, body: () => Node, tone?: Tone): Node {
  const open = session.open.has(id);
  return column(v, [
    listRow(v, `fold:${id}`, label, {
      lead: [chevron(v, !open)],
      title: flexible(v, label, tone ? { color: tone, size: 'footnote' } : { dimColor: true, size: 'footnote' }),
      act: () => toggle(session.open, id),
    }),
    open && v.el.Box({ paddingLeft: 2, flexDirection: 'column', children: [body()] }),
  ]);
}

function prompt(v: View, session: Session, { prompt: p, index }: TranscriptRound): Node | null {
  const { t } = v.sb;
  const time = messageTime(p.ts);
  if (p.kind === 'auto_retry') {
    return dim(v, `${t('session.autoRetry', { attempt: p.attempt ?? 1, limit: p.limit ?? 1 })}${time && ` · ${time}`}`);
  }
  if (!p.text) return null;
  const user = p.kind === 'user';
  const id = `prompt:${index}`;
  const long = !user && (p.text.split('\n').length > BRIEF_LINES || p.text.length > 400);
  const open = !long || session.open.has(id);
  const frame = (children: Array<Node | false>) => (isDesktop(v) ? column(v, children, { rowGap: 'xs' }) : card(v, children));
  return frame([
    row(v, [
      isDesktop(v) && (user ? icon(v, ICONS.user, '') : picture(v, brandSvg('claude'), '', null)),
      user ? badge(v, t('session.you')) : roleBadge(v, t('settings.roles.orchestrator'), 'orchestrator'),
      time && dim(v, time),
    ]),
    open ? markdown(v, p.text) : text(v, clip(p.text, 2_000), { maxLines: BRIEF_LINES }),
    long && button(v, id, t(open ? 'session.showLess' : 'session.expand'), () => toggle(session.open, id), { plain: true, dimColor: true }),
  ]);
}

function timeline(v: View, session: Session, segments: TranscriptSegment[], prefix: string): Node {
  const { t } = v.sb;
  return column(v, segments.map((segment, i) => {
    const id = `${prefix}:${i}`;
    if (segment.kind === 'activity') {
      const failed = segment.steps.some((s) => s.kind === 'action' && s.action.isError);
      return disclosure(v, session, id, stepsSummary(segment.steps, t), () =>
        column(v, segment.steps.map((step) =>
          step.kind === 'thinking' ? dim(v, clip(step.text, 1_000), { italic: true })
            : text(v, clip(actionLine(step.action, t), 400), {
              size: 'footnote', mono: true, maxLines: 2, ...(step.action.isError ? { color: 'error' } : { dimColor: true }),
            })
        )), failed ? 'error' : undefined);
    }
    if (segment.kind === 'error') return failure(v, session, id, segment.text, 'session.status.error');
    return markdown(v, segment.text);
  }), { rowGap: 'xs' });
}

function failure(
  v: View, session: Session, id: string, message: string, label: 'session.status.failed' | 'session.status.error'
): Node {
  const first = message.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  return disclosure(v, session, id, `${v.sb.t(label)}  ${first}`, () => code(v, message, 4_000), 'error');
}

function verification(v: View, { handoff }: HandoffRecord): Node {
  return card(v, [
    ...handoff.verification.commandsRun.map((c) => column(v, [
      row(v, [
        flexible(v, c.command, { mono: true, size: 'footnote' }),
        text(v, `exit ${c.exitCode}`, { size: 'footnote', color: c.exitCode === 0 ? 'success' : 'error' }),
      ]),
      c.observation && dim(v, clip(c.observation, 600)),
    ])),
    ...handoff.discoveredIssues.map((issue) => column(v, [
      row(v, [
        badge(v, issue.severity, SEVERITY_TONES[issue.severity] ?? 'warning'),
        v.el.Box({ flexShrink: 1, minWidth: 0, children: [text(v, clip(issue.description, 1_000), { size: 'footnote' })] }),
      ], { alignItems: 'flex-start' }),
      issue.suggestedFix && dim(v, `→ ${clip(issue.suggestedFix, 600)}`),
    ])),
  ]);
}

function reply(
  v: View, session: Session, worker: WorkerRunMeta, round: TranscriptRound, isLast: boolean, handoff: HandoffRecord | null
): Node | null {
  const { sb } = v;
  const { t } = sb;
  const state = replyState(round, isLast, worker.status);
  const running = state === 'running';
  const { process, conclusion } = splitReply(round.segments, state);
  const receipt = running ? null : handoff;
  const prose = conclusion || receipt?.handoff.salientSummary || '';
  const files = running ? [] : round.producedFiles;
  if (state === 'completed' && process.length === 0 && !prose && !receipt && files.length === 0) return null;

  const id = `reply:${round.index}`;
  const time = replyTime(round, state);
  const pill = receipt && receiptStatusPill(receipt, t);
  const checkable = Boolean(
    receipt && receipt.handoff.verification.commandsRun.length + receipt.handoff.discoveredIssues.length > 0
  );
  const undone = receipt && !conclusion ? receipt.handoff.whatWasLeftUndone?.trim() : '';
  const duration = running ? null : roundDurationMs(round, state, isLast, worker, Date.now());
  const operations = countOperations(process);
  const summary = [
    state === 'interrupted' && t('session.status.interrupted'),
    state === 'failed' && t('session.status.failed'),
    duration != null && t('session.processed', { duration: formatDuration(duration) }),
    state === 'completed' && operations > 0 &&
      t(operations === 1 ? 'session.operations_one' : 'session.operations', { count: operations }),
  ].filter(Boolean).join(' · ') || (process.length > 0 ? t('session.processLog') : '');
  const lastError = process.filter((s) => s.kind === 'error').at(-1);
  const failed = state === 'failed' && isLast && !prose
    ? (lastError?.kind === 'error' ? lastError.text : '') || worker.failureReason || '' : '';
  const allFiles = session.open.has(`${id}:files`);

  return column(v, [
    row(v, [
      workerIcon(v, { ...worker, status: running ? 'running' : state === 'failed' ? 'failed' : 'completed' }),
      roleBadge(v, t(workerRoleLabelKey(worker.role)), worker.role),
      time && dim(v, time),
      pill && (checkable
        ? button(v, `${id}:receipt`, `${pill.label} ${session.open.has(`${id}:receipt`) ? '▾' : '▸'}`, () =>
          toggle(session.open, `${id}:receipt`), { plain: true })
        : badge(v, pill.label, PILL_TONES[pill.cls])),
    ]),
    receipt && checkable && session.open.has(`${id}:receipt`) && verification(v, receipt),
    running ? process.length > 0 && timeline(v, session, process, id)
      : !summary ? null
      : process.length > 0 ? disclosure(v, session, id, summary, () => timeline(v, session, process, id))
      : dim(v, summary),
    prose && markdown(v, prose),
    undone && callout(v, `${t('session.leftUndone')}: ${clip(undone, 2_000)}`, 'warning'),
    failed && failure(v, session, `${id}:failure`, failed, 'session.status.failed'),
    ...(allFiles ? files : files.slice(0, MAX_FILES)).map((file) =>
      listRow(v, `${id}:file:${file.absPath}`, file.name, {
        lead: [dim(v, '▤'), text(v, file.name)],
        title: flexible(v, file.relativePath, { mono: true, size: 'caption', dimColor: true }),
        trail: [dim(v, t(file.kind === 'created' ? 'session.producedCreated' : 'session.producedEdited'))],
        act: () => sb.openFile(file.absPath),
      })
    ),
    files.length > MAX_FILES && button(
      v, `${id}:files`, allFiles ? t('session.showLess') : t('session.showMore', { count: files.length - MAX_FILES }),
      () => toggle(session.open, `${id}:files`), { plain: true, dimColor: true }
    ),
  ], { rowGap: 'xs' });
}

export function drawSession(v: View, workerId: string): Node {
  const { sb } = v;
  const { t, snapshot } = sb;
  const session = sb.sessions.get(workerId);
  if (!session || (session.loading && !session.transcript)) return empty(v, t('session.loading'));
  const { worker, transcript } = session;
  if (!worker) return empty(v, t('session.notFound', { id: workerId }));

  const rounds = transcript?.rounds ?? [];
  const hidden = Math.max(0, rounds.length - session.roundsShown);
  const handoffAt = handoffRoundAt(rounds, session.handoff);
  const metrics = transcript?.metrics;
  const meta = [
    metrics?.durationMs && formatDuration(metrics.durationMs),
    metrics?.numTurns && t('session.turns', { count: metrics.numTurns }),
  ].filter(Boolean).join(' · ');
  const cli = snapshot.detectedClis.find((c) => c.provider === worker.provider);
  const label = cli?.label || worker.provider;
  const done = worker.status === 'completed' || worker.status === 'failed';

  return column(v, [
    row(v, [
      workerIcon(v, worker),
      flexible(v, stripDuplicatedRolePrefix(worker.title), { weight: 'semibold' }),
      pillButton(v, 'session-task', worker.taskId, () => sb.select('tasks'), { on: isDesktop(v), tight: true }),
      done && !worker.orchestratorNotified && !sb.reporting.has(workerId) &&
        button(v, 'session-report', t('session.report'), () => sb.run(sb.report(worker)), { variant: 'primary' }),
    ]),
    meta && dim(v, meta),
    worker.failureReason === 'cli_not_found' && card(v, [
      text(v, t('session.cliMissingTitle', { cli: label }), { weight: 'semibold' }),
      dim(v, t('session.cliMissingBody', { cli: label })),
      row(v, [
        cli?.installCommand && worker.provider !== 'antigravity' &&
          button(v, 'session-install', t('session.installCli', { cli: label }), () => sb.run(sb.installCli(worker.provider)), { variant: 'primary' }),
        button(v, 'session-settings', t('session.openSettings'), () => sb.open('settings')),
      ]),
    ], 'warning'),
    rounds.length === 0 && empty(v, t('session.noEvents')),
    hidden > 0 && button(v, 'session-earlier', t('session.showMore', { count: hidden }), () => {
      session.roundsShown += ROUNDS_STEP;
    }, { plain: true, dimColor: true }),
    ...rounds.flatMap((round, i) => i < hidden ? [] : [
      prompt(v, session, round),
      reply(v, session, worker, round, i === rounds.length - 1, i === handoffAt ? session.handoff : null),
    ]),
  ], { rowGap: 1 });
}

/** Drawn below the part that scrolls, where the surface can keep it in place. */
export function drawComposer(v: View, workerId: string): Node | null {
  const { sb } = v;
  const { t, snapshot } = sb;
  const session = sb.sessions.get(workerId);
  const worker = session?.worker;
  if (!session || !worker) return null;
  const cli = snapshot.detectedClis.find((c) => c.provider === worker.provider);
  const live = worker.status === 'running' || worker.status === 'pending';
  const since = live ? Date.parse(processingStartedAt(session.transcript?.rounds ?? [], worker.createdAt)) : NaN;
  const send = (value: string) => {
    session.draft.text = value;
    sb.run(sb.sendToWorker(workerId, value));
  };
  return column(v, [
    live && dim(v, `● ${t('session.processing', { duration: formatDuration(Number.isFinite(since) ? Date.now() - since : 0) })}`, { tabular: true }),
    session.error && callout(v, session.error, 'error'),
    v.el.Input({
      key: session.draft.key(`draft:${workerId}`),
      placeholder: t(worker.status === 'running' ? 'session.steerPlaceholder' : 'session.messagePlaceholder'),
      value: session.draft.seed,
      rows: 3,
      onInput: (value: string) => {
        const blank = !session.draft.text.trim();
        session.draft.text = value;
        // Only the change between blank and not blank moves a control.
        if (blank !== !value.trim()) sb.host.redraw();
      },
      onSubmit: send,
    }),
    row(v, [
      select(v, `model:${workerId}`, session.model, buildModelOptions(cli, session.model), (value) => {
        session.model = value;
        const { options, defaultEffort } = resolveEffortChoices(cli, value);
        if (!options.some((o) => o.value === session.effort)) session.effort = defaultEffort as ReasoningEffort;
      }),
      select(v, `effort:${workerId}`, session.effort, resolveEffortChoices(cli, session.model).options, (value) => {
        session.effort = value as ReasoningEffort;
      }),
      spacer(v),
      live && !session.draft.text.trim() && button(v, 'session-stop', t('session.stop'), () => sb.run(sb.interrupt(workerId))),
      session.draft.text.trim() !== '' && !session.sending &&
        button(v, 'session-send', '↵', () => send(session.draft.text), { variant: 'primary' }),
    ], { flexWrap: 'wrap' }),
  ], { rowGap: 'xs', paddingTop: 'xs' });
}
