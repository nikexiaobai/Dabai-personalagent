import { isValidElement, memo, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './MarkdownContent.scss';

interface MarkdownContentProps {
  content: string;
  streaming?: boolean;
}

const REMARK_PLUGINS = [remarkGfm];

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return '';
}

function isSafeHref(href?: string): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith('#') ||
    (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\'))
  ) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="md__codeblock">
      <div className="md__codeblock-head">
        <span className="md__codeblock-lang">{lang || 'code'}</span>
        <button type="button" onClick={handleCopy} className="md__codeblock-copy">
          {copied ? (
            <>
              <Check size={12} /> 已复制
            </>
          ) : (
            <>
              <Copy size={12} /> 复制
            </>
          )}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

const MARKDOWN_COMPONENTS: Components = {
  pre({ children }) {
    if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
      const className = children.props.className || '';
      const langMatch = /language-([\w#+.-]+)/i.exec(className);
      const lang = langMatch?.[1] ?? '';
      const code = extractText(children.props.children).replace(/\n$/, '');
      return <CodeBlock lang={lang} code={code} />;
    }
    return <CodeBlock lang="" code={extractText(children).replace(/\n$/, '')} />;
  },
  code({ className, children, ...props }) {
    return (
      <code className={className ? `md__inline-code ${className}` : 'md__inline-code'} {...props}>
        {children}
      </code>
    );
  },
  table({ children }) {
    return (
      <div className="md__table-wrap">
        <table className="md__table">{children}</table>
      </div>
    );
  },
  a({ href, children }) {
    if (!isSafeHref(href)) {
      return <span className="md__unsafe-link">{children}</span>;
    }
    const isExternal = Boolean(href && /^https?:\/\//i.test(href.trim()));
    return (
      <a
        href={href}
        className="md__link"
        target={isExternal ? '_blank' : undefined}
        rel={isExternal ? 'noopener noreferrer' : undefined}
      >
        {children}
      </a>
    );
  },
  input({ type, checked, ...props }) {
    if (type === 'checkbox') {
      return <input type="checkbox" checked={Boolean(checked)} readOnly disabled className="md__checkbox" />;
    }
    return <input type={type} {...props} />;
  },
};

export const MarkdownContent = memo(function MarkdownContent({ content, streaming }: MarkdownContentProps) {
  return (
    <div className={`md${streaming ? ' md--streaming' : ''}`}>
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
