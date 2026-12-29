/** Drawing helpers. Elements are plain functions, so every view is a function from state to a tree. */
import type { StandardStatus } from '../../server/task-status';
import type { TaskStatus, WorkerRole, WorkerRunMeta } from '../../ui/types';
import { canonicalWorkerRole } from '../../ui/utils/worker-roles';
import { ICONS, brandSvg, statusSvg, type Icon } from './icons';
import { Field, type Sidebar } from './sidebar';

/** An element built by the mods API, or text. */
export type Node = object | string;
type Children = ReadonlyArray<Node | null | false | undefined | ''>;
type Element = (props: Record<string, unknown>) => Node;

export interface Elements {
  Box: Element;
  Text: Element;
  Button: Element;
  Input: Element;
  Select: Element;
  Markdown: Element;
  Code: Element;
  Link: Element;
  /** Drawn by the desktop app only. */
  Svg: Element;
}

export interface View {
  sb: Sidebar;
  el: Elements;
  /** Which app draws: `terminal`, `desktop` or `vscode`. */
  surface: string;
}

export type Tone = 'success' | 'error' | 'warning' | 'suggestion' | 'inactive';

const some = (children: Children): Node[] => children.filter((c): c is Node => Boolean(c));

export function column(v: View, children: Children, props: Record<string, unknown> = {}): Node {
  return v.el.Box({ flexDirection: 'column', ...props, children: some(children) });
}

export function row(v: View, children: Children, props: Record<string, unknown> = {}): Node {
  return v.el.Box({ flexDirection: 'row', alignItems: 'center', columnGap: 1, ...props, children: some(children) });
}

// Worker output carries terminal escapes and other control characters, which a tree may not hold.
const CONTROL_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f]/g;
const plain = (value: string) => value.replace(CONTROL_RE, '');

export function text(v: View, value: string, props: Record<string, unknown> = {}): Node {
  const shown = plain(value);
  return v.el.Text({ ...props, children: shown ? [shown] : [] });
}

/** Long text is cut, because a tree draws at most 100,000 characters in all. */
export const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);

export const markdown = (v: View, value: string, max = 12_000) => v.el.Markdown({ text: clip(plain(value), max) });

export const code = (v: View, value: string, max: number, path?: string) =>
  v.el.Code({ source: clip(plain(value), max), ...(path && { path }) });

export const dim = (v: View, value: string, props: Record<string, unknown> = {}) =>
  text(v, value, { dimColor: true, size: 'footnote', ...props });

/** A title that gives way before what stands beside it. */
export const flexible = (v: View, value: string, props: Record<string, unknown> = {}) =>
  v.el.Box({ flexGrow: 1, flexShrink: 1, minWidth: 0, children: [text(v, value, { wrap: 'truncate-end', ...props })] });

/** See-through greys, so that they sit on the light and the dark theme alike. */
const FILL = { none: '#00000000', faint: '#8b8f9a14', rest: '#8b8f9a24', on: '#8b8f9a40' } as const;

/** Fills, pictures and rounded corners are for the desktop app. Elsewhere glyphs and plain text do. */
export const isDesktop = (v: View) => v.surface === 'desktop';

/** The border rounds the corners. It also pads by 12px above and below, unless the Box says otherwise. */
const filled = (color: string) => ({ paddingY: 0 as const, backgroundColor: color, borderStyle: 'round', borderColor: color });

export const picture = (v: View, source: string, alt: string, glyph: Node | null): Node | null =>
  isDesktop(v) ? v.el.Svg({ source, alt }) : glyph;

export const icon = (v: View, { glyph, source }: Icon, alt: string, props: Record<string, unknown> = { dimColor: true }) =>
  picture(v, source, alt, glyph ? text(v, glyph, props) : null);

const CHIP_COLORS: Record<Tone, string> = {
  success: '#26a55c2e', error: '#e5484d2e', warning: '#e0a92e2e', suggestion: '#4f73e82e', inactive: FILL.rest,
};

/** A rounded label. `fill` is for the colors of the roles, which the theme has no name for. */
function pill(v: View, label: string, fill: string, props: Record<string, unknown>): Node {
  const shown = text(v, label, { size: 'caption', weight: 'medium', ...props });
  return isDesktop(v)
    ? v.el.Box({ flexShrink: 0, alignSelf: 'center', paddingX: 'xs', ...filled(fill), children: [shown] })
    : shown;
}

/** The CLI that works on something, as its logo and name in a quiet frame. */
export const cliChip = (v: View, worker: WorkerRunMeta): Node => (isDesktop(v)
  ? row(v, [workerIcon(v, worker), dim(v, worker.provider, { size: 'caption' })], { ...filled(FILL.faint), flexShrink: 0, paddingX: 'xs', columnGap: 'xs' })
  : row(v, [workerIcon(v, worker), dim(v, worker.provider)]));

export const badge = (v: View, label: string, tone?: Tone) =>
  pill(v, label, CHIP_COLORS[tone ?? 'inactive'], tone ? { color: tone } : { dimColor: true });

const ROLE_COLORS = {
  research: ['#6f93d6', '#7498d62e'],
  implementation: ['#9a83e0', '#9480d82e'],
  review: ['#c4902a', '#d8ab542e'],
  verification: ['#45a874', '#6aba8a2e'],
  orchestrator: ['#d5779f', '#d577a22e'],
} as const;

export function roleBadge(v: View, label: string, role: WorkerRole | 'orchestrator' | undefined): Node {
  if (!isDesktop(v)) return badge(v, label);
  const [color, fill] = ROLE_COLORS[role === 'orchestrator' ? role : canonicalWorkerRole(role)];
  return pill(v, label, fill, { color });
}

/** Runs a press and draws the result. Promises go through `Sidebar.run`, which reports failures. */
export const press = (v: View, act: () => void) => () => {
  act();
  v.sb.host.redraw();
};

export function button(v: View, key: string, label: string, act: () => void, props: Record<string, unknown> = {}): Node {
  return v.el.Button({ key, label: plain(label), onPress: press(v, act), ...props });
}

/** A control that cannot be used now. The elements have no disabled state, so it is drawn as text. */
export const buttonWhen = (
  v: View, enabled: boolean, key: string, label: string, act: () => void, props: Record<string, unknown> = {}
) => (enabled ? button(v, key, label, act, props) : dim(v, label));

/**
 * A button with a look of its own. The desktop app draws its native button around plain text, and
 * nothing around a `Box`, so the `Box` is what shows there.
 */
export function pillButton(
  v: View, key: string, label: string, act: () => void,
  { on = false, lead, children, tight = false }: { on?: boolean; lead?: Node | null; children?: Children; tight?: boolean } = {}
): Node {
  const inner: Children = children ?? [lead, text(v, label, on ? { weight: 'semibold' } : { dimColor: true })];
  return v.el.Button({
    key,
    label: plain(label) || key,
    plain: true,
    onPress: press(v, act),
    children: isDesktop(v)
      ? [row(v, inner, {
        ...filled(on ? FILL.on : FILL.none), paddingX: tight ? 'xs' : 'sm', paddingY: tight ? 0 : 'xs',
      })]
      : [text(v, label, on ? { weight: 'semibold', underline: true } : { dimColor: true })],
  });
}

/** A button that is only an icon. `name` is what a screen reader says. */
export const iconButton = (v: View, key: string, { glyph, source }: Icon, name: string, act: () => void, on = false, tight = true) =>
  isDesktop(v)
    ? pillButton(v, key, name, act, { on, tight, children: [v.el.Svg({ source, alt: name })] })
    : pillButton(v, key, glyph, act, { on });

export const chevron = (v: View, closed: boolean) => icon(v, closed ? ICONS.right : ICONS.down, '');

/** Choices side by side in one frame, one of them on. */
export function segmented(
  v: View, choices: ReadonlyArray<{ key: string; label: string; on: boolean; act: () => void; after?: Node }>
): Node {
  return row(v, choices.flatMap(({ key, label, on, act, after }) => [pillButton(v, key, label, act, { on }), after]), {
    flexShrink: 0, ...(isDesktop(v) && { ...filled(FILL.faint), paddingX: 0, columnGap: 0 }),
  });
}

export const ROWS_STEP = 100;

/** A project keeps every task and worker it had, and a tree that grows past Claude Code's limits is not drawn at all. */
export function capped<T>(v: View, key: string, items: readonly T[], drawRow: (item: T) => Children): Children {
  const { rowsShown } = v.sb;
  const limit = rowsShown.get(key) ?? ROWS_STEP;
  const hidden = items.length - limit;
  return [
    ...items.slice(0, limit).flatMap(drawRow),
    hidden > 0 && button(v, `more:${key}`, v.sb.t('tasks.showMore', { count: hidden }), () => {
      rowsShown.set(key, limit + ROWS_STEP);
    }, { plain: true, dimColor: true }),
  ];
}

/** A list row that is one press wherever it lands, in the manner of a launcher's results. */
export function listRow(
  v: View,
  key: string,
  label: string,
  { lead = [], title, trail = [], under, act }: {
    lead?: Children;
    title: Node;
    trail?: Children;
    under?: Node | null | false;
    act: () => void;
  }
): Node {
  const line = row(v, [...lead, title, ...trail], {
    width: '100%',
    ...(isDesktop(v) && { paddingY: 'sm' }),
  });
  return v.el.Button({
    key,
    label: plain(label) || key,
    plain: true,
    onPress: press(v, act),
    children: [under ? column(v, [line, under], { width: '100%' }) : line],
  });
}

export function sectionHead(
  v: View, key: string, label: string, count: number, collapsed: boolean, act: () => void,
  { lead, bare = false }: { lead?: Node; bare?: boolean } = {}
): Node {
  const bar = isDesktop(v) && !bare;
  return v.el.Button({
    key,
    label: `${label} ${count}`,
    plain: true,
    onPress: press(v, act),
    children: [
      row(v, [
        !isDesktop(v) && chevron(v, collapsed),
        lead,
        text(v, label, { size: 'footnote', weight: 'semibold', ...(!isDesktop(v) && { dimColor: true }) }),
        isDesktop(v) && bare && chevron(v, collapsed),
        dim(v, String(count), { tabular: true }),
        bar && spacer(v),
        bar && chevron(v, collapsed),
      ], bar ? { ...filled(FILL.rest), width: '100%', paddingX: 'sm', paddingY: 'xs' } : isDesktop(v) ? { paddingY: 'xs' } : {}),
    ],
  });
}

export const spacer = (v: View) => v.el.Box({ flexGrow: 1, children: [] });

export const sectionTitle = (v: View, label: string, trail?: Node) =>
  row(v, [flexible(v, label, { size: 'footnote', weight: 'semibold', dimColor: true }), trail]);

export const empty = (v: View, message: string) =>
  v.el.Box({ paddingY: 1, justifyContent: 'center', children: [dim(v, message)] });

export const card = (v: View, children: Children, tone?: Tone) =>
  column(v, children, {
    borderStyle: 'round', borderColor: tone ?? 'subtle', rowGap: 'xs',
    ...(isDesktop(v) ? { padding: 'sm', backgroundColor: FILL.faint } : { paddingX: 1 }),
  });

export const callout = (v: View, message: string, tone: Tone, actions: Children = []) =>
  column(v, [text(v, message, { color: tone, size: 'footnote' }), some(actions).length > 0 && row(v, actions)]);

export function search(v: View, name: string, field: Field, placeholder: string): Node {
  return v.el.Input({
    key: field.key(name),
    label: '⌕',
    placeholder,
    value: field.seed,
    onInput: (value: string) => {
      field.text = value;
      v.sb.host.redraw();
    },
    // Enter empties the field on screen, but the filter it typed still applies.
    onSubmit: (value: string) => {
      field.set(value);
      v.sb.host.redraw();
    },
  });
}

/** Claude Code refuses a longer list, and with it the whole pane. */
const MAX_OPTIONS = 64;

/** What a long list shows: the picked option, then the first ones that match what the person typed. */
function shortlist<T extends { value: string; label: string }>(all: T[], value: string, query: string): T[] {
  const words = query.trim().toLowerCase().split(/\s+/);
  const found = all.filter((o) => o.value !== value && words.every((w) => `${o.label} ${o.value}`.toLowerCase().includes(w)));
  return [...all.filter((o) => o.value === value), ...found].slice(0, MAX_OPTIONS);
}

/** A picker. With more options than Claude Code takes, a search field beside it narrows them. */
export function select(
  v: View,
  key: string,
  value: string,
  options: ReadonlyArray<{ value: string; label: string }>,
  pick: (value: string) => void,
  label?: string
): Node {
  // A value that is not on the list would draw as the first option, and one that is on it twice is refused.
  const listed = options.some((o) => o.value === value) ? options : [{ value, label: value || '—' }, ...options];
  const all = listed.filter((o, i) => listed.findIndex((other) => other.value === o.value) === i);
  const long = all.length > MAX_OPTIONS;
  let field = v.sb.pickers.get(key);
  if (long && !field) v.sb.pickers.set(key, (field = new Field()));
  const picker = v.el.Select({
    key,
    ...(label && { label }),
    value,
    options: (long ? shortlist(all, value, field!.text) : all).map((o) => ({ value: o.value, label: plain(o.label) || o.value })),
    onSelect: (next: string) => {
      if (next !== value) pick(next);
      v.sb.host.redraw();
    },
  });
  return long ? row(v, [picker, search(v, `find:${key}`, field!, `${v.sb.t('select.search')} (${all.length})`)], { flexWrap: 'wrap' }) : picker;
}

const HTTPS_RE = /^https:\/\//i;

/** Desktop only opens https links, and draws the rest as plain text. */
export const link = (v: View, href: string, label: string) =>
  HTTPS_RE.test(href) ? v.el.Link({ href, label: plain(label) || href }) : text(v, label);

export function confirmation(
  v: View, name: string, title: string, body: Children, confirm: () => void, cancel: () => void, enabled = true
): Node {
  const { t } = v.sb;
  return card(v, [
    text(v, title, { weight: 'semibold' }),
    ...body,
    row(v, [
      buttonWhen(v, enabled, `${name}-confirm`, t('settings.mode.confirm.ok'), confirm, { variant: 'primary' }),
      button(v, `${name}-cancel`, t('settings.mode.confirm.cancel'), cancel),
    ]),
  ], 'suggestion');
}

const STATUS_GLYPHS: Record<StandardStatus, [string, Tone]> = {
  backlog: ['◌', 'inactive'],
  todo: ['○', 'inactive'],
  in_progress: ['◐', 'warning'],
  in_review: ['◑', 'suggestion'],
  staging: ['◕', 'suggestion'],
  done: ['●', 'success'],
  canceled: ['⊘', 'inactive'],
};

export function statusGlyph(v: View, status: TaskStatus, waiting = false): Node {
  const [glyph, color] = waiting ? (['◉', 'warning'] as const) : (STATUS_GLYPHS[status as StandardStatus] ?? ['◇', 'suggestion']);
  return picture(v, statusSvg(status, waiting), '', text(v, glyph, { color }))!;
}

const WORKER_GLYPHS: Record<WorkerRunMeta['status'], [string, Tone]> = {
  pending: ['○', 'inactive'],
  running: ['●', 'suggestion'],
  waiting: ['◉', 'warning'],
  completed: ['●', 'success'],
  failed: ['●', 'error'],
  interrupted: ['◌', 'inactive'],
};

export function workerGlyph(v: View, { status }: WorkerRunMeta, waiting = false): Node {
  const [glyph, color] = waiting && status !== 'failed' ? WORKER_GLYPHS.waiting : WORKER_GLYPHS[status];
  return text(v, glyph, { color });
}

/** The logo of the CLI, with a dot while there is something to know about the worker. */
export function workerIcon(v: View, worker: WorkerRunMeta, waiting = false): Node {
  if (!isDesktop(v)) return workerGlyph(v, worker, waiting);
  const quiet = !waiting && (worker.status === 'completed' || worker.status === 'interrupted');
  return row(v, [
    v.el.Svg({ source: brandSvg(worker.provider), alt: worker.provider }),
    !quiet && workerGlyph(v, worker, waiting),
  ], { flexShrink: 0, columnGap: 'xs' });
}

export function toggle<T>(set: Set<T>, value: T): void {
  if (!set.delete(value)) set.add(value);
}
