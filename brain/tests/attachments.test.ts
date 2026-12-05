import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message } from '@dabai/shared';
import * as XLSX from 'xlsx';
import {
  buildDefaultPromptForAttachments,
  parsePromptAttachments,
} from '../session/attachments.ts';
import { assembleContextMessages, buildMultimodalUserWireMessage } from '../session/context.ts';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

test('parsePromptAttachments 支持图片、CSV、Markdown 与 Excel 表格解析', async () => {
  const wb = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ['项目', '金额', '状态'],
    ['云服务器', 299, '已支付'],
    ['域名续费', 88, '待处理'],
  ]);
  XLSX.utils.book_append_sheet(wb, sheet, '账单');
  const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

  const parsed = await parsePromptAttachments([
    {
      name: 'error-shot.png',
      mimeType: 'image/png',
      base64: `data:image/png;base64,${TINY_PNG_BASE64}`,
    },
    {
      name: 'notes.md',
      mimeType: 'text/markdown',
      base64: Buffer.from('# 本周待办\n- 补全多模态输入\n', 'utf8').toString('base64'),
    },
    {
      name: 'expenses.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      base64: xlsxBuf.toString('base64'),
    },
  ]);

  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].kind, 'image');
  assert.ok(parsed[0].dataUrl?.startsWith('data:image/png;base64,'));

  assert.equal(parsed[1].kind, 'document');
  assert.match(parsed[1].extractedText || '', /补全多模态输入/);

  assert.equal(parsed[2].kind, 'spreadsheet');
  assert.match(parsed[2].extractedText || '', /云服务器,299,已支付/);
  assert.match(parsed[2].meta || '', /1 个工作表/);

  assert.match(buildDefaultPromptForAttachments([parsed[0]]), /图片/);
  assert.match(buildDefaultPromptForAttachments([parsed[2]]), /expenses\.xlsx/);
});

test('parsePromptAttachments 拒绝超数量与不支持的二进制格式', async () => {
  await assert.rejects(
    () =>
      parsePromptAttachments([
        { name: 'a.bin', mimeType: 'application/octet-stream', base64: 'AAAA' },
      ]),
    /暂不支持解析/,
  );

  const five = Array.from({ length: 5 }, (_, i) => ({
    name: `note-${i}.txt`,
    mimeType: 'text/plain',
    base64: Buffer.from('hi').toString('base64'),
  }));
  await assert.rejects(() => parsePromptAttachments(five), /最多附带 4 个附件/);
});

test('assembleContextMessages 正确装配多模态图片与文档附件正文', async () => {
  const [imgAtt, docAtt] = await parsePromptAttachments([
    { name: 'screen.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 },
    {
      name: 'report.csv',
      mimeType: 'text/csv',
      base64: Buffer.from('name,score\nDabai,100\n', 'utf8').toString('base64'),
    },
  ]);

  const messages: Message[] = [
    {
      id: 'm-1',
      role: 'user',
      content: '帮我看下这张截图和成绩表',
      attachments: [imgAtt, docAtt],
      createdAt: new Date().toISOString(),
    },
  ];

  const { wire } = assembleContextMessages({
    rolePrompt: '你是大白',
    memoryPrompt: '',
    messages,
  });

  const userWire = wire[1];
  assert.equal(userWire.role, 'user');
  assert.ok(Array.isArray(userWire.content));
  const textPart = userWire.content.find((p) => p.type === 'text');
  const imgPart = userWire.content.find((p) => p.type === 'image_url');
  assert.ok(textPart && textPart.type === 'text');
  assert.match(textPart.text, /Dabai,100/);
  assert.ok(imgPart && imgPart.type === 'image_url');
  assert.ok(imgPart.image_url.url.startsWith('data:image/png;base64,'));

  const queuedWire = buildMultimodalUserWireMessage('再核对下', [imgAtt]);
  assert.equal(queuedWire.role, 'user');
  assert.ok(Array.isArray(queuedWire.content));
});
