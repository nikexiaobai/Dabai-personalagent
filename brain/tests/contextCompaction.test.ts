import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Message } from '@dabai/shared';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-context-test-'));
process.env.DABAI_DB_PATH = join(tmpDir, 'test.db');

const { sessionStore } = await import('../storage/sessionStore.ts');
const { assembleContextMessages, compactSessionIfNeeded, formatMessageForWire, selectCompactionSlice } = await import(
  '../session/context.ts'
);

function makeMessages(count: number, bodyLen = 20): Message[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `m-${i + 1}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `第${i + 1}条消息_${'x'.repeat(bodyLen)}`,
    status: 'done',
  }));
}

describe('context 上下文预算装配与自动滚动压缩', () => {
  after(() => {
    sessionStore.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('历史消息重放时保留工具调用关键摘要，避免跨轮失忆', () => {
    const msg: Message = {
      id: 'm-tool',
      role: 'assistant',
      content: '已算完结果是 1267650600228229401496703205376',
      status: 'done',
      toolCalls: [
        {
          id: 'tc-1',
          name: 'sandbox_exec',
          riskTier: 'L2',
          args: { command: 'python3 -c "print(2**100)"' },
          status: 'success',
          result: 'STDOUT:\n1267650600228229401496703205376',
          durationMs: 420,
        },
      ],
    };

    const formatted = formatMessageForWire(msg);
    assert.match(formatted, /\[工具 sandbox_exec/);
    assert.match(formatted, /1267650600228229401496703205376/);
    assert.match(formatted, /已算完结果/);
  });

  it('按预算保留最近消息、裁剪较早消息，并将历史压缩摘要注入 system', () => {
    const msgs = makeMessages(12, 120);
    const assembled = assembleContextMessages({
      rolePrompt: '你是大白',
      memoryPrompt: '## 记忆\n- 偏好极简',
      messages: msgs,
      compactionSummary: '- 之前讨论了架构设计并敲定 5 条红线',
      compactedUntilMsgId: 'm-4',
      maxHistoryChars: 450,
      minRecentMessages: 2,
    });

    const sys = assembled.wire[0];
    assert.equal(sys.role, 'system');
    assert.match(sys.content, /历史对话压缩摘要/);
    assert.match(sys.content, /敲定 5 条红线/);

    // m-1..m-4 已被折叠不应出现，且预算控制只保留末尾若干条
    const bodyTexts = assembled.wire.slice(1).map((m) => (typeof m.content === 'string' ? m.content : ''));
    assert.ok(bodyTexts.every((t) => !t.startsWith('第1条消息_') && !t.startsWith('第4条消息_')));
    assert.ok(bodyTexts[bodyTexts.length - 1].startsWith('第12条消息_'));
    assert.ok(assembled.droppedCount > 0);
  });

  it('selectCompactionSlice 未达阈值不触发，达阈值时仅折叠较早切片且跳过 streaming', () => {
    const small = makeMessages(10, 10);
    assert.equal(selectCompactionSlice(small, null, { triggerMessageCount: 16, triggerChars: 5000 }), null);

    const large = makeMessages(20, 10);
    large[large.length - 1].status = 'streaming';
    const slice = selectCompactionSlice(large, null, {
      triggerMessageCount: 16,
      keepRecentCount: 6,
      minCompactBatch: 4,
    });
    assert.ok(slice);
    // 19 条非流式消息 - 保留最近 6 条 = 折叠前 13 条
    assert.equal(slice.toCompact.length, 13);
    assert.equal(slice.untilMsgId, 'm-13');
  });

  it('compactSessionIfNeeded 将摘要与水位线落盘 SQLite，且完整保留原始消息', async () => {
    const s = sessionStore.create('长对话压缩测试');
    for (let i = 1; i <= 14; i += 1) {
      sessionStore.addMessage(s.id, {
        id: `cm-${i}`,
        role: i % 2 === 1 ? 'user' : 'assistant',
        content: `历史轮次内容 ${i}：持续记录 Dabai 项目演进`,
        status: 'done',
      });
    }

    let capturedPrompt = '';
    const res = await compactSessionIfNeeded(s.id, {
      triggerMessageCount: 12,
      keepRecentCount: 4,
      minCompactBatch: 4,
      summarizer: async (_sys, user) => {
        capturedPrompt = user;
        return '- 核心脉络：完成了前 10 条关于 Dabai 演进的讨论';
      },
    });

    assert.equal(res.compacted, true);
    assert.equal(res.compactedCount, 10);
    assert.equal(res.untilMsgId, 'cm-10');
    assert.match(capturedPrompt, /待折叠对话（共 10 条）/);

    const detail = sessionStore.getDetail(s.id)!;
    // 原始 14 条消息仍完整保留供前端翻阅
    assert.equal(detail.messages.length, 14);
    assert.equal(detail.compactedUntilMsgId, 'cm-10');
    assert.match(detail.compactionSummary ?? '', /前 10 条/);

    // 紧接着再调用一次，未达新阈值不会重复压缩
    const second = await compactSessionIfNeeded(s.id, {
      triggerMessageCount: 12,
      keepRecentCount: 4,
      minCompactBatch: 4,
      summarizer: async () => '不应调用',
    });
    assert.equal(second.compacted, false);
  });
});
