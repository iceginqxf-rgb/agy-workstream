import type { MergeMethodUi, PullRequestSummary } from '../../ui/types';
import { relativeTime } from '../../ui/utils/format';
import { MERGE_METHOD_KEYS } from '../../ui/utils/merge-methods';
import {
  button, callout, column, dim, empty, icon, link, row, search, sectionHead, select, text, toggle, type Node, type View,
} from './kit';
import { ICONS } from './icons';

const GROUPS = [
  ['OPEN', 'prs.group.open', 'success'],
  ['CLOSED', 'prs.group.closed', 'error'],
  ['MERGED', 'prs.group.merged', 'merged'],
] as const;

const CI_MARKS = { pass: ['✓', 'success'], fail: ['✕', 'error'], pending: ['●', 'warning'], none: null } as const;

const STATE_ICONS = { OPEN: ICONS.prOpen, CLOSED: ICONS.prClosed, MERGED: ICONS.prMerged } as const;

function prRow(v: View, pr: PullRequestSummary, color: string): Node {
  const { sb } = v;
  const { prs: view, t } = sb;
  const ci = CI_MARKS[pr.ciStatus];
  const merging = view.merging.has(pr.number);
  const method = view.method.get(pr.number) ?? 'squash';
  return column(v, [
    row(v, [
      icon(v, STATE_ICONS[pr.state], '', { color }),
      v.el.Box({ flexGrow: 1, flexShrink: 1, minWidth: 0, children: [link(v, pr.url, pr.title)] }),
      ci && text(v, ci[0], { color: ci[1] }),
    ]),
    row(v, [
      dim(v, `${pr.repo} #${pr.number} · ${relativeTime(pr.updatedAt)}${pr.isDraft ? ` · ${t('prs.draft')}` : ''}`),
      pr.additions + pr.deletions > 0 && text(v, `+${pr.additions}`, { color: 'success', size: 'footnote', tabular: true }),
      pr.additions + pr.deletions > 0 && text(v, `-${pr.deletions}`, { color: 'error', size: 'footnote', tabular: true }),
    ], { paddingLeft: 2 }),
    pr.state === 'OPEN' && !pr.isDraft && row(v, [
      merging || view.loading ? dim(v, t(merging ? 'prs.merging' : 'prs.merge'))
        : button(v, `merge:${pr.number}`, t('prs.merge'), () => sb.run(sb.mergePr(pr.number))),
      select(
        v, `method:${pr.number}`, method,
        (Object.keys(MERGE_METHOD_KEYS) as MergeMethodUi[]).map((value) => ({ value, label: t(MERGE_METHOD_KEYS[value].subKey) })),
        (value) => view.method.set(pr.number, value as MergeMethodUi)
      ),
    ], { paddingLeft: 2 }),
  ], { paddingBottom: 'xs' });
}

export function drawPrs(v: View): Node {
  const { sb } = v;
  const { prs: view, t } = sb;
  const q = view.query.text.trim().toLowerCase();
  const found = view.prs.filter((pr) => [pr.title, String(pr.number), pr.headRefName].some((s) => s.toLowerCase().includes(q)));
  const groups = GROUPS.flatMap(([state, label, color]) => {
    const items = found.filter((pr) => pr.state === state);
    if (items.length === 0) return [];
    const closed = view.collapsed.has(state);
    return [column(v, [
      sectionHead(v, `prs:${state}`, t(label), items.length, closed, () => toggle(view.collapsed, state)),
      ...(closed ? [] : items.map((pr) => prRow(v, pr, color))),
    ])];
  });

  return column(v, [
    search(v, 'prs-search', view.query, t('prs.searchPlaceholder')),
    row(v, [
      view.loading ? dim(v, t('prs.loading'))
        : button(v, 'prs-refresh', `↻ ${t('prs.refresh')}`, () => sb.run(sb.loadPrs(true)), { plain: true, dimColor: true }),
    ]),
    view.error && callout(v, view.error, 'error'),
    ...groups,
    groups.length === 0 && !view.loading && empty(v, view.repo ? t('prs.emptyRepo', { repo: view.repo }) : t('prs.empty')),
  ], { rowGap: 'xs' });
}
