import type { PromptAttachmentInput, SessionDetail } from '@dabai/shared';
import { sessionStore } from '../../storage/sessionStore.ts';
import {
  maskWechatId,
  saveWechatState,
  type PersistedWechatState,
} from '../../vault/wechatStore.ts';
import type { WechatOutboundMessenger } from './outbound.ts';
import type { WechatSessionPort } from './sessionPort.ts';
import {
  downloadWechatImage,
  type ParsedWechatInbound,
  type WechatFetcher,
} from './protocol.ts';
import { TURN_WAIT_TIMEOUT_MS } from './utils.ts';

const APPROVE_RE = /^(批准|同意|放行|确认|通过|允许|approve|yes|ok)$/i;
const REJECT_RE = /^(拒绝|取消|不同意|驳回|不允许|reject|no)$/i;
const EXPLICIT_APPROVE_ID_RE = /^(?:批准|同意|放行|approve)\s+(apr-[a-z0-9-]+)$/i;
const EXPLICIT_REJECT_ID_RE = /^(?:拒绝|驳回|取消|reject)\s+(apr-[a-z0-9-]+)$/i;
const NEW_SESSION_RE = /^(\/new|新对话|开启新对话|重新开始)$/i;
const STOP_TASK_RE = /^(\/stop|停止|中止|别干了)$/i;

export function isWechatUrgentControlCommand(text: string): boolean {
  return STOP_TASK_RE.test(text.trim());
}

export interface InboundHandlerDeps {
  fetcher: WechatFetcher;
  outbound: WechatOutboundMessenger;
  getPersisted: () => PersistedWechatState | null;
  broadcastStatus: () => void;
  session: WechatSessionPort;
}

function ensureWechatSession(
  creds: PersistedWechatState,
  session: WechatSessionPort,
  broadcastStatus: () => void,
): string {
  if (creds.sessionId && sessionStore.getDetail(creds.sessionId)) {
    return creds.sessionId;
  }
  const created = session.create('微信 · 大白');
  creds.sessionId = created.id;
  saveWechatState(creds);
  broadcastStatus();
  return created.id;
}

function waitForTurnFinish(session: WechatSessionPort, sessionId: string, prevMsgCount: number): Promise<string> {
  return new Promise((resolve) => {
    let settled = false;
    let sawRunning = false;

    const finish = (text: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(text);
    };

    const extractResultFromSession = (detail: SessionDetail): string => {
      if (detail.status === 'awaiting_approval' && detail.pendingApproval) {
        const apr = detail.pendingApproval;
        return [
          `⚠️ 需要你确认高危操作（${apr.riskTier}）`,
          `操作说明：${apr.summary}`,
          `工具：${apr.toolName}`,
          '',
          '请直接回复「批准」放行本次操作，或回复「拒绝」取消。',
        ].join('\n');
      }
      if (detail.status === 'waiting_screen_lease') {
        return '⏸️ 检测到你正在使用电脑屏幕，大白已自动暂停桌面操作。打开网页端点击「归还屏幕」可继续，或直接回复「停止」取消。';
      }
      const added = detail.messages.slice(prevMsgCount);
      const latestReply = [...added]
        .reverse()
        .find((m) => m.role === 'assistant' && m.content.trim().length > 0);
      if (latestReply) return latestReply.content.trim();
      if (detail.status === 'error') return '任务执行遇到异常，请打开网页端查看详细日志。';
      return '操作已完成。';
    };

    const checkDetail = (detail: SessionDetail) => {
      if (detail.status === 'running') {
        sawRunning = true;
        return;
      }
      const hasNewMessages = detail.messages.length > prevMsgCount;
      if (
        sawRunning ||
        hasNewMessages ||
        detail.status === 'awaiting_approval' ||
        detail.status === 'waiting_screen_lease' ||
        detail.status === 'error'
      ) {
        if (
          detail.status === 'completed' ||
          detail.status === 'idle' ||
          detail.status === 'awaiting_approval' ||
          detail.status === 'waiting_screen_lease' ||
          detail.status === 'error'
        ) {
          finish(extractResultFromSession(detail));
        }
      }
    };

    const timer = setTimeout(() => {
      const latest = sessionStore.getDetail(sessionId);
      finish(
        latest
          ? `${extractResultFromSession(latest)}\n\n（该任务耗时较长，仍在后台运行中，你可以稍后在网页端查看完整结果或回复「停止」。）`
          : '任务仍在后台执行中，请稍后查看结果。',
      );
    }, TURN_WAIT_TIMEOUT_MS);
    timer.unref?.();

    const unsubscribe = session.subscribe(sessionId, (ev) => {
      if (ev.type === 'session') {
        checkDetail(ev.session);
      } else if (ev.type === 'error') {
        finish(`执行异常：${ev.message}`);
      }
    });
  });
}

/**
 * 核心入站处理器：
 * 1. 绑定与校验主人白名单（严防陌生人遥控）
 * 2. 快捷指令（/new、/stop）与 L3 高危远程审批
 * 3. 下载解密微信图片附件并桥接 SessionRuntime 等待回复
 */
export async function handleWechatInbound(
  inbound: ParsedWechatInbound,
  deps: InboundHandlerDeps,
): Promise<void> {
  const creds = deps.getPersisted();
  if (!creds) return;

  // 1. 绑定与校验主人白名单（严防陌生人通过微信 Bot 操控本机 Mac）
  if (!creds.ownerUserId) {
    creds.ownerUserId = inbound.fromUserId;
  } else if (creds.ownerUserId !== inbound.fromUserId) {
    console.warn(`[dabai-wechat] 已拦截非绑定主人发来的消息 (${maskWechatId(inbound.fromUserId)})`);
    return;
  }

  // 2. 持久化最新 context_token 与收信统计
  if (inbound.contextToken) {
    creds.contextTokens = { ...(creds.contextTokens ?? {}), [inbound.fromUserId]: inbound.contextToken };
  }
  creds.inboundCount = (creds.inboundCount ?? 0) + 1;
  creds.lastInboundAt = new Date().toISOString();
  saveWechatState(creds);
  deps.broadcastStatus();

  const trimmed = inbound.text.trim();
  const sessionId = ensureWechatSession(creds, deps.session, deps.broadcastStatus);

  // 3. 快捷指令：新对话 / 停止任务
  if (NEW_SESSION_RE.test(trimmed)) {
    const created = deps.session.create('微信 · 大白');
    creds.sessionId = created.id;
    saveWechatState(creds);
    deps.broadcastStatus();
    await deps.outbound.sendReply(
      inbound.fromUserId,
      '已为你开启一段全新的微信大白对话，直接发消息即可开始。',
      inbound.contextToken,
    );
    return;
  }

  if (STOP_TASK_RE.test(trimmed)) {
    const stopped = deps.session.abort(sessionId);
    await deps.outbound.sendReply(
      inbound.fromUserId,
      stopped ? '已立即停止当前任务。' : '当前没有正在运行中的任务。',
      inbound.contextToken,
    );
    return;
  }

  // 4. L3 高危审批快捷远程确认：
  //    - 单字短词（如 ok / 确认 / 批准）仅匹配当前微信会话自身挂起的审批单，严防误放行网页端/后台无关会话的高危操作
  //    - 跨会话远程审批须显式指定「批准 apr-xxxx」或「拒绝 apr-xxxx」
  const explicitApproveMatch = EXPLICIT_APPROVE_ID_RE.exec(trimmed);
  const explicitRejectMatch = EXPLICIT_REJECT_ID_RE.exec(trimmed);
  const explicitId = explicitApproveMatch?.[1] ?? explicitRejectMatch?.[1] ?? null;
  const pendingApproval = explicitId
    ? (deps.session.listPendingApprovals().find((a) => a.id === explicitId) ?? null)
    : sessionStore.getPendingApprovalForSession(sessionId);

  const isApprovalDecision = Boolean(
    pendingApproval &&
      (explicitApproveMatch || explicitRejectMatch || APPROVE_RE.test(trimmed) || REJECT_RE.test(trimmed)),
  );

  if (pendingApproval && isApprovalDecision) {
    const decision = explicitApproveMatch || (!explicitRejectMatch && APPROVE_RE.test(trimmed)) ? 'approve' : 'reject';
    const targetSessionId = pendingApproval.sessionId;
    const prevCount = sessionStore.getDetail(targetSessionId)?.messages.length ?? 0;

    await deps.outbound.withTyping(inbound.fromUserId, inbound.contextToken, async () => {
      try {
        await deps.session.resolveApproval(
          pendingApproval.id,
          decision,
          decision === 'approve' ? '主人在微信中远程批准' : '主人在微信中远程拒绝',
        );
        const reply = await waitForTurnFinish(deps.session, targetSessionId, prevCount);
        await deps.outbound.sendReply(
          inbound.fromUserId,
          reply || (decision === 'approve' ? '已批准并执行完成。' : '已拒绝该高危操作。'),
          inbound.contextToken,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '审批处理失败';
        await deps.outbound.sendReply(inbound.fromUserId, `审批处理失败：${msg}`, inbound.contextToken);
      }
    });
    return;
  }

  // 5. 下载解密微信图片附件（最多 2 张，无缝喂给多模态模型）
  const attachments: PromptAttachmentInput[] = [];
  for (let i = 0; i < Math.min(inbound.images.length, 2); i += 1) {
    try {
      const img = await downloadWechatImage(inbound.images[i], deps.fetcher);
      if (img) {
        attachments.push({
          name: `wechat-image-${i + 1}.${img.mimeType.split('/')[1] || 'jpg'}`,
          mimeType: img.mimeType,
          base64: img.base64,
        });
      }
    } catch {
      // 单张图片下载失败时继续处理文字部分
    }
  }

  const promptText = trimmed || (attachments.length > 0 ? '请查看我刚发来的微信图片并帮我处理。' : '');
  if (!promptText) return;

  const prevMsgCount = sessionStore.getDetail(sessionId)?.messages.length ?? 0;

  await deps.outbound.withTyping(inbound.fromUserId, inbound.contextToken, async () => {
    try {
      await deps.session.prompt(sessionId, promptText, attachments.length ? attachments : undefined);
      const reply = await waitForTurnFinish(deps.session, sessionId, prevMsgCount);
      await deps.outbound.sendReply(inbound.fromUserId, reply, inbound.contextToken);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '处理消息失败';
      await deps.outbound.sendReply(inbound.fromUserId, `大白暂时没能处理这条消息：${msg}`, inbound.contextToken);
    }
  });
}
