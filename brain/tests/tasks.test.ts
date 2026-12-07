import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const tempDir = mkdtempSync(join(tmpdir(), 'dabai-tasks-test-'));
process.env.DABAI_DB_PATH = join(tempDir, 'dabai-test.db');
process.env.LLM_API_KEY = '';

const { sessionStore } = await import('../storage/sessionStore.ts');
const {
  createTaskTool,
  dispatchTaskTool,
  listTasksTool,
  setTaskDispatcher,
  updateTaskTool,
} = await import('../tools/builtin/tasks.ts');
const { sessionRuntime } = await import('../session/runtime.ts');
sessionRuntime.start();

test.after(async () => {
  await sessionRuntime.shutdown();
  rmSync(tempDir, { recursive: true, force: true });
});

test('Super-Agent 任务按三问优先级排序（需拍板 > 执行中 > 异常 > 待办 > 已完成）并保留全链路时间线', () => {
  const tLow = sessionStore.createTask({ title: '整理书签', priority: 'low' });
  const tHigh = sessionStore.createTask({ title: '提交季度报告', priority: 'high', dueAt: '2026-12-06' });
  const tWorking = sessionStore.createTask({ title: '后台竞品调研', kind: 'agent' });
  sessionStore.setTaskWorkerState(tWorking.id, {
    status: 'working',
    workerSessionId: `worker-${tWorking.id}`,
    timelineEntry: { kind: 'dispatched', summary: '已派发后台 Worker' },
  });
  const tNeedsHuman = sessionStore.createTask({ title: '修改核心配置文件', kind: 'agent' });
  sessionStore.setTaskWorkerState(tNeedsHuman.id, {
    status: 'needs_human',
    attentionReason: '等待审批 L3 高危写入',
    timelineEntry: { kind: 'needs_human', summary: '触发 L3 高危审批' },
  });
  const tDone = sessionStore.createTask({ title: '买猫粮' });
  sessionStore.updateTask(tDone.id, { status: 'done' });

  const ordered = sessionStore.listTasks();
  const ids = ordered.map((t) => t.id);
  assert.deepEqual(ids.slice(0, 5), [
    tNeedsHuman.id,
    tWorking.id,
    tHigh.id,
    tLow.id,
    tDone.id,
  ]);
  assert.equal(ordered[0].attentionReason, '等待审批 L3 高危写入');
  assert.equal(ordered[0].timeline.length, 2);

  // 启动崩溃回收将残留 working 任务转为 failed 待重试
  const recovered = sessionStore.recoverStaleWorkingTasks();
  assert.equal(recovered, 1);
  const afterRecover = sessionStore.getTask(tWorking.id)!;
  assert.equal(afterRecover.status, 'failed');
  assert.match(afterRecover.attentionReason || '', /重启/);

  // 清理测试记录
  for (const id of ids) sessionStore.deleteTask(id);
});

test('Worker 会话标记 isWorker=true 且绝不抢占默认主对话', () => {
  const mainSession = sessionStore.ensureDefault();
  assert.equal(Boolean(mainSession.isWorker), false);

  const worker = sessionStore.create('Worker · 调研', 'worker-t-demo01', 'dabai');
  assert.equal(worker.isWorker, true);

  const stillMain = sessionStore.ensureDefault();
  assert.equal(stillMain.id.startsWith('worker-'), false);

  sessionStore.remove(worker.id);
});

test('Router 内置工具支持创建待办、按标题模糊勾选及异步派发后台 Worker', async () => {
  const createdMsg = await createTaskTool.execute(
    { title: '晚上去取快递', priority: 'medium', dueAt: '2026-12-05' },
    { sessionId: 's-router', agentId: 'dabai' },
  );
  assert.match(String(createdMsg), /已添加个人待办/);

  const listed = await listTasksTool.execute({ status: 'active' }, { sessionId: 's-router' });
  assert.match(String(listed), /晚上去取快递/);

  const doneMsg = await updateTaskTool.execute(
    { matchTitle: '取快递', status: 'done' },
    { sessionId: 's-router' },
  );
  assert.match(String(doneMsg), /已完成/);

  // 测试 dispatch_task 真实触发后台 Worker 异步执行并自动回写交付摘要
  setTaskDispatcher((taskId) => sessionRuntime.dispatchTask(taskId));
  const dispatchOut = await dispatchTaskTool.execute(
    {
      title: '调研 Super-Agent 架构要点',
      mandate: '输出三条核心设计原则并写回交付摘要',
      priority: 'high',
    },
    { sessionId: 's-router', agentId: 'dabai' },
  );
  assert.match(String(dispatchOut), /已建单.*派发独立后台 Worker/);

  const dispatchedTask = sessionStore.findTaskByTitle('调研 Super-Agent 架构要点');
  assert.ok(dispatchedTask);
  assert.ok(dispatchedTask.workerSessionId?.startsWith('worker-'));

  // 等待本地 mock 模式下后台 Worker 异步跑完并自动完成交付
  let finalTask = sessionStore.getTask(dispatchedTask.id)!;
  const deadline = Date.now() + 4000;
  while (finalTask.status === 'working' && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
    finalTask = sessionStore.getTask(dispatchedTask.id)!;
  }

  assert.equal(finalTask.status, 'done');
  assert.ok(finalTask.resultSummary && finalTask.resultSummary.length > 0);
  assert.ok(finalTask.timeline.some((e) => e.kind === 'dispatched'));
  assert.ok(finalTask.timeline.some((e) => e.kind === 'completed'));

  // 删除任务时自动联动清理 Worker 会话
  const workerId = finalTask.workerSessionId!;
  assert.equal(sessionRuntime.deleteTask(finalTask.id), true);
  assert.equal(sessionStore.getDetail(workerId), null);
});
