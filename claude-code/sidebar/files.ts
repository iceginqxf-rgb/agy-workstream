import { button, callout, capped, code, column, dim, empty, flexible, icon, listRow, markdown, row, sectionTitle, type Node, type View } from './kit';
import { ICONS } from './icons';

const MAX_PREVIEW = 60_000;

export function drawFiles(v: View): Node {
  const { sb } = v;
  const { snapshot, t } = sb;
  const section = (title: string, none: string, files: Array<{ label: string; path: string }>) =>
    column(v, [
      sectionTitle(v, title, dim(v, String(files.length))),
      ...(files.length === 0 ? [empty(v, none)] : capped(v, `files:${title}`, files, ({ label, path }) => [
        listRow(v, `file:${path}`, label, {
          lead: [icon(v, { ...ICONS.files, glyph: '▤' }, '')],
          title: flexible(v, label, { mono: true }),
          act: () => sb.openFile(path),
        }),
      ])),
    ]);
  return column(v, [
    section(t('files.taskPlans'), t('files.noPlans'), snapshot.tasks.map(({ id }) => ({
      label: `${id} / plan.md`,
      path: `${snapshot.state.workstreamDir}/tasks/${id}/plan.md`,
    }))),
    section(t('files.sharedFolder'), t('files.empty'), snapshot.sharedFiles.map((f) => ({
      label: f.relativePath,
      path: f.absolutePath,
    }))),
  ], { rowGap: 1 });
}

/** Claude Code cannot open a file in a pane of its own for a plugin, so the sidebar shows it. */
export function drawFile(v: View, path: string): Node {
  const { sb } = v;
  const file = sb.files.get(path);
  return column(v, [
    row(v, [
      flexible(v, path, { mono: true, size: 'footnote', dimColor: true, wrap: 'truncate-start' }),
      button(v, 'file-reload', '↻', () => sb.run(sb.loadFile(path)), { plain: true, dimColor: true }),
      button(v, 'file-copy', '⧉', () => sb.run(sb.copy(path)), { plain: true, dimColor: true }),
    ]),
    !file ? empty(v, '…')
      : file.text === undefined ? callout(v, file.error ?? '', 'error')
      : /\.(md|markdown)$/i.test(path) ? markdown(v, file.text, MAX_PREVIEW)
      : code(v, file.text, MAX_PREVIEW, path),
  ], { rowGap: 'xs' });
}
