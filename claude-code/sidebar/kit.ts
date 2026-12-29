/** Drawing helpers. Elements are plain functions, so every view is a function from state to a tree. */
import type { StandardStatus } from '../../server/task-status';
import type { TaskStatus, WorkerRunMeta } from '../../ui/types';
import type { Field, Sidebar } from './sidebar';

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

export const badge = (v: View, label: string, tone?: Tone) =>
  text(v, label, { size: 'caption', weight: 'medium', ...(tone ? { color: tone } : { dimColor: true }) });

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
  const line = row(v, [...lead, title, ...trail], { width: '100%' });
  return v.el.Button({
    key,
    label: plain(label) || key,
    plain: true,
    onPress: press(v, act),
    children: [under ? column(v, [line, under], { width: '100%' }) : line],
  });
}

export function sectionHead(
  v: View, key: string, label: string, count: number, collapsed: boolean, act: () => void, lead?: Node
): Node {
  return v.el.Button({
    key,
    label: `${label} ${count}`,
    plain: true,
    onPress: press(v, act),
    children: [
      row(v, [
        dim(v, collapsed ? '▸' : '▾'),
        lead,
        text(v, label, { size: 'footnote', weight: 'semibold', dimColor: true }),
        dim(v, String(count), { tabular: true }),
      ]),
    ],
  });
}

export const sectionTitle = (v: View, label: string, trail?: Node) =>
  row(v, [flexible(v, label, { size: 'footnote', weight: 'semibold', dimColor: true }), trail]);

export const empty = (v: View, message: string) =>
  v.el.Box({ paddingY: 1, justifyContent: 'center', children: [dim(v, message)] });

export const card = (v: View, children: Children, tone?: Tone) =>
  column(v, children, { borderStyle: 'round', borderColor: tone ?? 'subtle', paddingX: 1, rowGap: 'xs' });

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
  return v.el.Select({
    key,
    ...(label && { label }),
    value,
    options: all.map((o) => ({ value: o.value, label: plain(o.label) || o.value })),
    onSelect: (next: string) => {
      if (next !== value) pick(next);
      v.sb.host.redraw();
    },
  });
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
  return text(v, glyph, { color });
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

export function toggle<T>(set: Set<T>, value: T): void {
  if (!set.delete(value)) set.add(value);
}
