import React from 'react';

interface MarkdownViewProps {
  text: string;
  onTaskClick?: (taskId: string) => void;
  onLinkClick?: (url: string) => void;
}

function renderInline(
  line: string,
  onTaskClick?: (taskId: string) => void,
  onLinkClick?: (url: string) => void
): React.ReactNode[] {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/[^\s)<>]+)/g;
  const parts: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;

  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) parts.push(line.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**') && tok.endsWith('**')) {
      parts.push(
        <strong key={key++}>
          {renderInline(tok.slice(2, -2), onTaskClick, onLinkClick)}
        </strong>
      );
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      const inner = tok.slice(1, -1);
      if (/^TASK-[1-9][0-9]*$/.test(inner) && onTaskClick) {
        parts.push(
          <button
            key={key++}
            className="ws-inline-task"
            onClick={() => onTaskClick(inner)}
          >
            {inner}
          </button>
        );
      } else {
        parts.push(
          <code key={key++} className="ws-inline-code">
            {inner}
          </code>
        );
      }
    } else if (tok.startsWith('[')) {
      const lm = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/.exec(tok);
      if (lm) {
        const [, label, url] = lm;
        parts.push(
          <a
            key={key++}
            href={url}
            className="ws-link"
            onClick={(e) => {
              e.preventDefault();
              onLinkClick?.(url);
            }}
          >
            {label}
          </a>
        );
      } else {
        parts.push(tok);
      }
    } else if (tok.startsWith('http://') || tok.startsWith('https://')) {
      parts.push(
        <a
          key={key++}
          href={tok}
          className="ws-link"
          onClick={(e) => {
            e.preventDefault();
            onLinkClick?.(tok);
          }}
        >
          {tok}
        </a>
      );
    }
    last = m.index + tok.length;
  }
  if (last < line.length) parts.push(line.slice(last));
  return parts;
}

export function MarkdownView({ text, onTaskClick, onLinkClick }: MarkdownViewProps) {
  const blocks: React.ReactNode[] = [];
  const lines = text.split('\n');
  let i = 0;
  let bKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      // Hide raw handoff JSON blocks from main prose to keep reading crisp
      const body = codeLines.join('\n');
      if (lang === 'json' && body.includes('"whatWasImplemented"')) {
        continue;
      }
      blocks.push(
        <pre key={bKey++} className="ws-pre">
          <code>{body}</code>
        </pre>
      );
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const lvl = headingMatch[1].length;
      blocks.push(
        <div key={bKey++} className={`ws-md-h ws-md-h${lvl}`}>
          {renderInline(headingMatch[2], onTaskClick, onLinkClick)}
        </div>
      );
      i += 1;
      continue;
    }

    if (/^[-*]\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={bKey++} className="ws-md-ul">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onTaskClick, onLinkClick)}</li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line.trim())) {
      // Preserve the real starting number so `3.` doesn't render as `1.`.
      const firstMatch = /^(\d+)\.\s+/.exec(line.trim());
      const startNum = firstMatch ? parseInt(firstMatch[1], 10) : 1;
      // Each entry is the ordered item's inline content plus any nested
      // content (bullet sub-lists) that follows it before the next numbered
      // item, so numbering never resets to 1.
      const entries: { inline: React.ReactNode; nested: React.ReactNode[] }[] = [];
      const curEntry = () => entries[entries.length - 1];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const numMatch = /^(\d+)\.\s+(.*)$/.exec(cur);
        if (numMatch) {
          entries.push({
            inline: renderInline(numMatch[2], onTaskClick, onLinkClick),
            nested: [],
          });
          i += 1;
          continue;
        }
        if (/^[-*]\s+/.test(cur)) {
          const target = entries.length > 0 ? curEntry() : null;
          const subItems: string[] = [];
          while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
            subItems.push(lines[i].trim().replace(/^[-*]\s+/, ''));
            i += 1;
          }
          const bulletList = (
            <ul className="ws-md-ul ws-md-sub">
              {subItems.map((sub, idx) => (
                <li key={idx}>{renderInline(sub, onTaskClick, onLinkClick)}</li>
              ))}
            </ul>
          );
          if (target) {
            target.nested.push(bulletList);
          } else {
            blocks.push(
              <ul key={bKey++} className="ws-md-ul">
                {subItems.map((sub, idx) => (
                  <li key={idx}>{renderInline(sub, onTaskClick, onLinkClick)}</li>
                ))}
              </ul>
            );
          }
          continue;
        }
        if (cur === '') {
          // Lookahead: if the next non-empty line is another numbered item,
          // keep the ordered list open; otherwise the list is done.
          let j = i + 1;
          while (j < lines.length && lines[j].trim() === '') j += 1;
          if (j < lines.length && /^\d+\.\s+/.test(lines[j].trim())) {
            i = j;
            continue;
          }
        }
        break;
      }
      blocks.push(
        <ol key={bKey++} start={startNum} className="ws-md-ol">
          {entries.map((entry, idx) => (
            <li key={idx}>
              {entry.inline}
              {entry.nested}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    blocks.push(
      <p key={bKey++} className="ws-md-p">
        {renderInline(line, onTaskClick, onLinkClick)}
      </p>
    );
    i += 1;
  }

  return <div className="ws-md">{blocks}</div>;
}
