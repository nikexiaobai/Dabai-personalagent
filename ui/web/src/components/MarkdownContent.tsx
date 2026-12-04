import type { ReactNode } from 'react';
import './MarkdownContent.scss';

interface MarkdownContentProps {
  content: string;
  streaming?: boolean;
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={key++} className="md__inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="md__strong">
          {token.slice(2, -2)}
        </strong>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
}

export function MarkdownContent({ content, streaming }: MarkdownContentProps) {
  const segments = content.split(/(```[\s\S]*?```)/g);

  return (
    <div className={`md${streaming ? ' md--streaming' : ''}`}>
      {segments.map((segment, segIdx) => {
        if (segment.startsWith('```') && segment.endsWith('```')) {
          const inner = segment.slice(3, -3);
          const firstNewline = inner.indexOf('\n');
          const lang = firstNewline > -1 ? inner.slice(0, firstNewline).trim() : '';
          const code = firstNewline > -1 ? inner.slice(firstNewline + 1) : inner;

          return (
            <div key={segIdx} className="md__codeblock">
              {lang && <div className="md__codeblock-lang">{lang}</div>}
              <pre>
                <code>{code}</code>
              </pre>
            </div>
          );
        }

        const blocks = segment
          .split(/\n{2,}/)
          .map((b) => b.trim())
          .filter(Boolean);

        return blocks.map((block, blockIdx) => {
          const lines = block.split('\n');
          const isBulletList = lines.every((l) => /^[-*•]\s+/.test(l.trim()));
          const isOrderedList = lines.every((l) => /^\d+\.\s+/.test(l.trim()));

          if (isBulletList) {
            return (
              <ul key={`${segIdx}-${blockIdx}`} className="md__list">
                {lines.map((line, i) => (
                  <li key={i}>{renderInline(line.trim().replace(/^[-*•]\s+/, ''))}</li>
                ))}
              </ul>
            );
          }

          if (isOrderedList) {
            return (
              <ol key={`${segIdx}-${blockIdx}`} className="md__list md__list--ordered">
                {lines.map((line, i) => (
                  <li key={i}>{renderInline(line.trim().replace(/^\d+\.\s+/, ''))}</li>
                ))}
              </ol>
            );
          }

          return (
            <p key={`${segIdx}-${blockIdx}`} className="md__p">
              {lines.map((line, i) => (
                <span key={i}>
                  {i > 0 && <br />}
                  {renderInline(line)}
                </span>
              ))}
            </p>
          );
        });
      })}
    </div>
  );
}
