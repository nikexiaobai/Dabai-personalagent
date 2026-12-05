import React from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme';

interface MarkdownTextProps {
  content: string;
  streaming?: boolean;
}

type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'quote'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: { num: string; text: string }[] }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

function parseBlocks(raw: string): Block[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = line.match(/^```([\w+-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].startsWith('```')) i += 1;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (/^(\s*[-*_]\s*){3,}$/.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() });
      i += 1;
      continue;
    }

    if (line.trimStart().startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', lines: qLines });
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: { num: string; text: string }[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*(\d+)[.)]\s+(.+)$/);
        if (!m) break;
        items.push({ num: m[1], text: m[2] });
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (absorb plain continuation lines)
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].trimStart().startsWith('>') &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !/^(\s*[-*_]\s*){3,}$/.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    if (para.length) {
      blocks.push({ type: 'paragraph', text: para.join('\n') });
    }
  }

  return blocks;
}

const INLINE_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  let idx = 0;

  while ((match = INLINE_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <Text key={`${keyPrefix}-c-${idx}`} style={styles.inlineCode}>
          {` ${token.slice(1, -1)} `}
        </Text>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <Text key={`${keyPrefix}-b-${idx}`} style={styles.bold}>
          {token.slice(2, -2)}
        </Text>,
      );
    } else if (match[2] && match[3]) {
      const label = match[2];
      const url = match[3];
      nodes.push(
        <Text
          key={`${keyPrefix}-l-${idx}`}
          style={styles.link}
          onPress={() => void Linking.openURL(url).catch(() => {})}
        >
          {label}
        </Text>,
      );
    }
    lastIndex = match.index + token.length;
    idx += 1;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function MarkdownText({ content, streaming }: MarkdownTextProps) {
  const blocks = parseBlocks(content);
  if (blocks.length === 0) {
    return (
      <Text selectable style={styles.paragraph}>
        {content}
        {streaming ? <Text style={styles.caret}> ▍</Text> : null}
      </Text>
    );
  }

  return (
    <View style={styles.root}>
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1;
        const caret = streaming && isLast ? <Text style={styles.caret}> ▍</Text> : null;

        if (block.type === 'hr') {
          return <View key={`hr-${index}`} style={styles.hr} />;
        }

        if (block.type === 'code') {
          return (
            <View key={`code-${index}`} style={styles.codeBlock}>
              {block.lang ? <Text style={styles.codeLang}>{block.lang}</Text> : null}
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <Text selectable style={styles.codeText}>
                  {block.code}
                </Text>
              </ScrollView>
            </View>
          );
        }

        if (block.type === 'heading') {
          const hStyle =
            block.level === 1
              ? styles.h1
              : block.level === 2
                ? styles.h2
                : styles.h3;
          return (
            <Text key={`h-${index}`} selectable style={hStyle}>
              {renderInline(block.text, `h-${index}`)}
              {caret}
            </Text>
          );
        }

        if (block.type === 'quote') {
          return (
            <View key={`q-${index}`} style={styles.quote}>
              <Text selectable style={styles.quoteText}>
                {renderInline(block.lines.join('\n'), `q-${index}`)}
                {caret}
              </Text>
            </View>
          );
        }

        if (block.type === 'ul') {
          return (
            <View key={`ul-${index}`} style={styles.list}>
              {block.items.map((item, j) => (
                <View key={`li-${j}`} style={styles.listRow}>
                  <Text style={styles.bullet}>•</Text>
                  <Text selectable style={styles.listText}>
                    {renderInline(item, `ul-${index}-${j}`)}
                    {isLast && j === block.items.length - 1 ? caret : null}
                  </Text>
                </View>
              ))}
            </View>
          );
        }

        if (block.type === 'ol') {
          return (
            <View key={`ol-${index}`} style={styles.list}>
              {block.items.map((item, j) => (
                <View key={`oli-${j}`} style={styles.listRow}>
                  <Text style={styles.orderNum}>{item.num}.</Text>
                  <Text selectable style={styles.listText}>
                    {renderInline(item.text, `ol-${index}-${j}`)}
                    {isLast && j === block.items.length - 1 ? caret : null}
                  </Text>
                </View>
              ))}
            </View>
          );
        }

        return (
          <Text key={`p-${index}`} selectable style={styles.paragraph}>
            {renderInline(block.text, `p-${index}`)}
            {caret}
          </Text>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 8,
  },
  paragraph: {
    fontSize: 15,
    lineHeight: 24,
    color: colors.inkPrimary,
  },
  h1: {
    fontSize: 18,
    lineHeight: 26,
    fontWeight: '700',
    color: colors.inkPrimary,
    marginTop: 4,
  },
  h2: {
    fontSize: 16.5,
    lineHeight: 24,
    fontWeight: '700',
    color: colors.inkPrimary,
    marginTop: 2,
  },
  h3: {
    fontSize: 15.5,
    lineHeight: 23,
    fontWeight: '600',
    color: colors.inkPrimary,
    marginTop: 2,
  },
  bold: {
    fontWeight: '600',
    color: colors.inkPrimary,
  },
  inlineCode: {
    fontFamily: 'monospace',
    fontSize: 13,
    backgroundColor: 'rgba(28, 25, 23, 0.06)',
    color: colors.inkPrimary,
  },
  link: {
    color: colors.info,
    textDecorationLine: 'underline',
  },
  quote: {
    borderLeftWidth: 3,
    borderLeftColor: colors.borderDefault,
    paddingLeft: 10,
    paddingVertical: 2,
  },
  quoteText: {
    fontSize: 14,
    lineHeight: 22,
    color: colors.inkSecondary,
  },
  list: {
    gap: 4,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
  bullet: {
    fontSize: 15,
    lineHeight: 24,
    color: colors.inkMuted,
    width: 12,
    textAlign: 'center',
  },
  orderNum: {
    fontSize: 14,
    lineHeight: 24,
    color: colors.inkMuted,
    minWidth: 18,
  },
  listText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 24,
    color: colors.inkPrimary,
  },
  codeBlock: {
    backgroundColor: '#f3f1ec',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  codeLang: {
    fontSize: 10.5,
    color: colors.inkMuted,
    textTransform: 'uppercase',
    fontWeight: '600',
  },
  codeText: {
    fontFamily: 'monospace',
    fontSize: 12.5,
    lineHeight: 19,
    color: colors.inkPrimary,
  },
  hr: {
    height: 1,
    backgroundColor: colors.borderSubtle,
    marginVertical: 4,
  },
  caret: {
    color: colors.accentWarm,
  },
});
