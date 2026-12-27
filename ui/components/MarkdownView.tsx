import React from 'react';

interface MarkdownViewProps {
  text: string;
  variant?: 'prompt' | 'reply';
  onTaskClick?: (taskId: string) => void;
  onLinkClick?: (url: string) => void;
}

type Actions = Pick<MarkdownViewProps, 'onTaskClick' | 'onLinkClick'>;

function validUrl(value: string) {
  if (!/^https?:\/\/[^/?#]/i.test(value) || /[\s\p{Cc}\\<>"`]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname;
  } catch {
    return false;
  }
}

// Stop at the first unmatched closing parenthesis, keeping balanced URL paths.
function urlEnd(text: string, start: number, bare: boolean) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\n') return i;
    if (bare && /[\s<>"'`*，。！？；：、（）]/.test(text[i])) return i;
    if (text[i] === '(') depth++;
    if (text[i] === ')') {
      if (depth === 0) return i;
      depth--;
    }
  }
  return text.length;
}

// Only isolated ticks on the same line pair. Backslashes inside code are
// literal, including a Windows path's trailing separator.
function codeEnd(text: string, start: number) {
  const close = /(?<!`)`(?!`)|\n/g;
  close.lastIndex = start;
  const end = close.exec(text);
  return end?.[0] === '`' ? end.index : -1;
}

// Track bracket depth with a stack so unmatched '[' runs are scanned only once.
function linkLabelEnds(text: string) {
  const openings: number[] = [];
  const ends = new Map<number, number>();
  const markers = /\\[\\`\[\]]|`+|[\[\]\n]/g;
  let match: RegExpExecArray | null;
  while ((match = markers.exec(text))) {
    const [marker] = match;
    if (marker === '\n') {
      openings.length = 0;
    } else if (marker === '[') {
      openings.push(match.index);
    } else if (marker === ']') {
      const start = openings.pop();
      if (start !== undefined && match.index > start + 1 && text[markers.lastIndex] === '(') {
        ends.set(start, match.index);
      }
    } else if (marker === '`' && text[match.index - 1] !== '`') {
      const end = codeEnd(text, markers.lastIndex);
      if (end !== -1) markers.lastIndex = end + 1;
    }
  }
  return ends;
}

function renderInline(text: string, { onTaskClick, onLinkClick }: Actions, inLabel = false) {
  const parts: React.ReactNode[] = [];
  // Keep open delimiters in the output until paired. Code and links can be
  // wrapped in emphasis without ever scanning their contents as prose again.
  const open: { index: number; count: number }[] = [];
  const matchingOpener = (count: number) => {
    for (let i = open.length - 1; i >= 0; i--) {
      if (count === 3 || open[i].count === count || open[i].count === 3) return i;
    }
    return -1;
  };
  const tokens = /\\[\\`*\[]|`+|\*+|\[|https?:\/\//gi;
  const labelEnds = !inLabel && text.includes('](') ? linkLabelEnds(text) : null;
  let last = 0;
  let bareUrlEnd = -1;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(text))) {
    const [token] = match;
    const at = match.index;
    if (at > last) parts.push(text.slice(last, at));
    last = tokens.lastIndex;

    if (token[0] === '*' && token.length <= 3) {
      let count = token.length;
      // A recursive glob at a path boundary cannot open or close emphasis.
      if (token === '**' && text[last] === '/' &&
          (at === 0 || /[\s\p{Ps}\p{Pi}"'、，,：:；;]/u.test(text[at - 1]))) {
        parts.push(token);
        continue;
      }
      // A path segment like /**/ or /*.ts is literal. A sentence-ending
      // period after a directory or URL can instead follow a closing marker.
      if (at !== bareUrlEnd && text[at - 1] === '/' && (text[last] === '/' || text[last] === '.')) {
        const continuesPath = text[last] === '/' || /\w/.test(text[last + 1] ?? '');
        if (continuesPath || matchingOpener(count) < 0) {
          parts.push(token);
          continue;
        }
      }
      if (at && !/\s/.test(text[at - 1])) {
        while (count && open.length) {
          // Match like delimiters first. An unmatched inner star (e.g. 2*3)
          // stays in the children when an outer strong span closes.
          const index = matchingOpener(count);
          if (index < 0) break;
          open.length = index + 1;
          const prev = open[index];
          const n = Math.min(prev.count, count, 2);
          const children = parts.splice(prev.index + 1);
          prev.count -= n;
          count -= n;
          if (!prev.count) {
            open.pop();
            parts.pop();
          } else {
            parts[prev.index] = '*'.repeat(prev.count);
          }
          const Tag = n === 2 ? 'strong' : 'em';
          parts.push(<Tag key={at + count}>{children}</Tag>);
        }
      }
      if (count) {
        if (open.length < 32 && last < text.length && !/\s/.test(text[last])) {
          open.push({ index: parts.length, count });
        }
        parts.push('*'.repeat(count));
      }
      continue;
    }

    if (token === '`' && text[at - 1] !== '`') {
      const end = codeEnd(text, last);
      if (end !== -1) {
        const code = text.slice(last, end);
        last = tokens.lastIndex = end + 1;
        parts.push(onTaskClick && /^TASK-[1-9]\d*$/.test(code)
          ? <button key={at} type="button" className="ws-inline-task" onClick={() => onTaskClick(code)}>{code}</button>
          : <code key={at} className="ws-inline-code">{code}</code>);
        continue;
      }
    }

    const bare = !inLabel && /^https?:/i.test(token);
    const labelEnd = labelEnds?.get(at);
    if (bare || labelEnd !== undefined) {
      const start = labelEnd === undefined ? at : labelEnd + 2;
      const end = urlEnd(text, start, bare);
      if (!bare && text[end] !== ')') {
        parts.push(text.slice(at, end));
        last = tokens.lastIndex = end;
        continue;
      }
      const raw = text.slice(start, end);
      const url = bare ? raw.replace(/[.,;:!?]+$/, '') : raw;
      last = tokens.lastIndex = bare ? at + url.length : end + 1;
      if (!validUrl(url)) {
        parts.push(text.slice(at, last));
        continue;
      }
      if (bare) bareUrlEnd = last;
      const label = bare ? url : renderInline(text.slice(at + 1, labelEnd), {}, true);
      parts.push(onLinkClick ? (
        <a key={at} href={url} className="ws-link" onClick={(event) => {
          event.preventDefault();
          onLinkClick(url);
        }}>{label}</a>
      ) : <React.Fragment key={at}>{label}</React.Fragment>);
      continue;
    }
    parts.push(token);
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

const fence = /^\s*(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
const heading = /^\s*(#{1,6})\s+(.*)$/;
const item = /^(\s*)(?:(\d+)\.|[-+*])\s+(.*)$/;

export function MarkdownView({ text, variant = 'reply', ...actions }: MarkdownViewProps) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  function list(first: RegExpExecArray, depth: number, flushLeft = false): React.ReactNode {
    const key = i;
    const indent = first[1].length;
    const ordered = !!first[2];
    const Tag = ordered ? 'ol' : 'ul';
    const entries: React.ReactNode[] = [];
    while (i < lines.length) {
      // A blank line ends an implicit sublist, even after several bullets.
      if (flushLeft && !lines[i - 1].trim()) break;
      const row = item.exec(lines[i]);
      if (!row || row[1].length !== indent || !!row[2] !== ordered) break;
      const line = i++;
      const children = renderInline(row[3], actions);
      while (i < lines.length) {
        if (!lines[i].trim()) {
          i++;
          continue;
        }
        const next = item.exec(lines[i]);
        if (!next || depth >= 16 || next[1].length < indent) break;
        // Only a bullet immediately below a numbered step may omit indentation.
        const sameIndent = next[1].length === indent;
        if (sameIndent && (!ordered || next[2] || i !== line + 1)) break;
        children.push(list(next, depth + 1, sameIndent));
      }
      entries.push(<li key={line}>{children}</li>);
    }
    return (
      <Tag key={`list-${key}`} start={ordered ? Number(first[2]) : undefined}
        className={`ws-md-${Tag}${depth ? ' ws-md-sub' : ''}`}>
        {entries}
      </Tag>
    );
  }

  const blocks: React.ReactNode[] = [];
  while (i < lines.length) {
    const key = i;
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const marker = fence.exec(line);
    if (marker) {
      const start = ++i;
      const close = new RegExp(`^\\s*${marker[1][0]}{${marker[1].length},}\\s*$`);
      while (i < lines.length && !close.test(lines[i])) i++;
      const body = lines.slice(start, i++).join('\n');
      if (variant === 'reply' && marker[2].trim() === 'json' && body.includes('"whatWasImplemented"')) continue;
      blocks.push(<pre key={key} className="ws-pre"><code>{body}</code></pre>);
      continue;
    }
    const title = heading.exec(line);
    if (title) {
      const Tag = `h${title[1].length}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      blocks.push(<Tag key={key} className={`ws-md-h ws-md-${Tag}`}>{renderInline(title[2], actions)}</Tag>);
      i++;
      continue;
    }
    const first = item.exec(line);
    if (first) {
      blocks.push(list(first, 0));
      continue;
    }
    i++;
    while (i < lines.length && lines[i].trim() && !fence.test(lines[i]) &&
           !heading.test(lines[i]) && !item.test(lines[i])) i++;
    blocks.push(<p key={key} className="ws-md-p">{renderInline(lines.slice(key, i).join('\n'), actions)}</p>);
  }
  return <div className="ws-md">{blocks}</div>;
}
