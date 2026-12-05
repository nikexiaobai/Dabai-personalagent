import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildVisionUserMessage,
  burnEphemeralVisionMessages,
  type WireMessage,
} from '../session/llm.ts';
import {
  isScreenControlTool,
  ScreenLeaseManager,
  ScreenLeasePreemptedError,
} from '../session/screenLease.ts';

test('isScreenControlTool 准确识别桌面与本机浏览器操控工具', () => {
  assert.equal(isScreenControlTool('mcp__mac_desktop__click'), true);
  assert.equal(isScreenControlTool('mcp__local_browser__browser_snapshot'), true);
  assert.equal(isScreenControlTool('run_sandbox_code'), false);
  assert.equal(isScreenControlTool('search_memory'), false);
});

test('Screen Lease 单资源互斥：同一时刻只允许一个会话持有屏幕控制权', () => {
  const lease = new ScreenLeaseManager({ pollIntervalMs: 0 });
  lease.acquire('s-1', '大白', () => {});
  assert.equal(lease.getState().active, true);
  assert.equal(lease.getState().holderSessionId, 's-1');

  assert.throws(
    () => lease.acquire('s-2', '专项助手', () => {}),
    /独占使用/,
  );

  lease.release('s-1');
  assert.equal(lease.getState().active, false);

  lease.acquire('s-2', '专项助手', () => {});
  assert.equal(lease.getState().holderSessionId, 's-2');
  lease.release('s-2');
});

test('人动鼠键立即原子暂停，且 Agent 自身操作保护窗口内不会误触发', async () => {
  let fakeIdleMs = 5000;
  let preemptedReason = '';
  const lease = new ScreenLeaseManager({
    readIdleMs: async () => fakeIdleMs,
    pollIntervalMs: 0,
    postActionGraceMs: 40,
    humanActiveThresholdMs: 300,
  });

  lease.acquire('s-1', '大白', (reason) => {
    preemptedReason = reason;
  });

  // 1. Agent 自身点击动作期间，即使系统 idleMs 很低，也绝不误判为人类接管
  lease.beginAgentAction('s-1');
  fakeIdleMs = 20;
  assert.equal(await lease.pollOnce(), false);
  assert.equal(lease.getState().pausedByHuman, false);
  lease.endAgentAction('s-1');

  // 2. 动作刚结束仍在宽限期内，不误触发
  assert.equal(await lease.pollOnce(), false);

  // 3. 超过宽限期后检测到人类移动鼠标/敲键盘（idleMs < 300ms），立即原子暂停
  await new Promise((r) => setTimeout(r, 55));
  fakeIdleMs = 60;
  assert.equal(await lease.pollOnce(), true);
  assert.equal(lease.getState().pausedByHuman, true);
  assert.equal(lease.getState().active, false);
  assert.match(preemptedReason, /鼠标|键盘/);

  // 4. 暂停期间再次尝试获取租约应抛出 ScreenLeasePreemptedError
  assert.throws(() => lease.acquire('s-1', '大白', () => {}), ScreenLeasePreemptedError);

  // 5. 归还屏幕后恢复可用
  const resumed = lease.resume('s-1');
  assert.equal(resumed.resumedSessionId, 's-1');
  assert.equal(resumed.state.pausedByHuman, false);
  assert.equal(resumed.state.holderSessionId, null);
});

test('burnEphemeralVisionMessages 立即焚毁临时桌面截图并保留用户上传图片', () => {
  const lease = new ScreenLeaseManager({ pollIntervalMs: 0 });
  const wire: WireMessage[] = [
    { role: 'system', content: 'sys' },
    {
      role: 'user',
      content: [
        { type: 'text', text: '帮我看这张报错图' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,USER_IMG' } },
      ],
    },
    buildVisionUserMessage([
      { mimeType: 'image/png', base64: 'SECRET_DESKTOP_FRAME_1' },
      { mimeType: 'image/jpeg', base64: 'SECRET_DESKTOP_FRAME_2' },
    ]),
  ];

  const burned = burnEphemeralVisionMessages(wire);
  assert.equal(burned, 2);
  lease.recordBurnedScreenshots(burned);
  assert.equal(lease.getState().burnedScreenshots, 2);

  // 用户主动上传的图片完好保留
  const userMsg = wire[1];
  assert.equal(userMsg.role, 'user');
  assert.ok(Array.isArray(userMsg.content));

  // 桌面临时截图已被彻底替换为占位文本，内存中不再残留 base64
  const ephemeralMsg = wire[2];
  assert.equal(ephemeralMsg.role, 'user');
  assert.equal(typeof ephemeralMsg.content, 'string');
  assert.match(String(ephemeralMsg.content), /用后即焚/);
  assert.equal(JSON.stringify(wire).includes('SECRET_DESKTOP_FRAME'), false);
});
