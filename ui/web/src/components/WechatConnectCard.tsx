import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  CircleAlert,
  Loader2,
  LogOut,
  MessageCircle,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { WechatBotStatus } from '@dabai/shared';
import {
  cancelWechatLogin,
  getWechatStatus,
  logoutWechat,
  reconnectWechat,
  startWechatLogin,
  submitWechatVerifyCode,
  subscribeGlobalEvents,
  testWechatPush,
} from '../api/chat';
import './WechatConnectCard.scss';

interface WechatConnectCardProps {
  initialStatus?: WechatBotStatus | null;
  /** 父层已通过全局 SSE 持续同步 status 时设为 true，避免重复建立第二条 /api/events 连接 */
  managedByParentStream?: boolean;
  onOpenSession?: (sessionId: string) => void;
  onStatusChange?: (status: WechatBotStatus) => void;
}

const STATE_BADGE: Record<WechatBotStatus['state'], { text: string; tone: 'ok' | 'warn' | 'err' | 'muted' }> = {
  connected: { text: '微信已在线', tone: 'ok' },
  qr_ready: { text: '等待微信扫码', tone: 'warn' },
  scanned: { text: '已扫码 · 请在手机确认', tone: 'warn' },
  need_verifycode: { text: '等待输入配对码', tone: 'warn' },
  paused: { text: '已暂停 / 会话过期', tone: 'warn' },
  error: { text: '连接异常', tone: 'err' },
  disconnected: { text: '未绑定', tone: 'muted' },
};

export function WechatConnectCard({
  initialStatus,
  managedByParentStream = false,
  onOpenSession,
  onStatusChange,
}: WechatConnectCardProps) {
  const [status, setStatus] = useState<WechatBotStatus | null>(initialStatus ?? null);
  const [busy, setBusy] = useState<'login' | 'verify' | 'cancel' | 'reconnect' | 'logout' | 'test' | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const hasInitialRef = useRef(Boolean(initialStatus));

  useEffect(() => {
    if (initialStatus) {
      hasInitialRef.current = true;
      setStatus(initialStatus);
      if (initialStatus.state === 'connected') {
        setVerifyCode('');
      }
    }
  }, [initialStatus]);

  useEffect(() => {
    let active = true;
    if (!hasInitialRef.current) {
      getWechatStatus()
        .then((s) => {
          if (active) setStatus(s);
        })
        .catch(() => {});
    }

    if (managedByParentStream) {
      return () => {
        active = false;
      };
    }

    const unsubscribe = subscribeGlobalEvents((ev) => {
      if (ev.type === 'wechat_status_changed') {
        setStatus(ev.status);
        onStatusChangeRef.current?.(ev.status);
        if (ev.status.state === 'connected') {
          setVerifyCode('');
        }
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [managedByParentStream]);

  const applyStatus = (next: WechatBotStatus) => {
    setStatus(next);
    onStatusChange?.(next);
  };

  const handleStartLogin = async () => {
    setBusy('login');
    setFeedback(null);
    setVerifyCode('');
    try {
      applyStatus(await startWechatLogin());
    } catch (e) {
      setFeedback({ tone: 'err', text: e instanceof Error ? e.message : '获取二维码失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleSubmitVerify = async (e: FormEvent) => {
    e.preventDefault();
    if (!verifyCode.trim()) return;
    setBusy('verify');
    setFeedback(null);
    try {
      applyStatus(await submitWechatVerifyCode(verifyCode));
      setVerifyCode('');
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : '配对码提交失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    setBusy('cancel');
    setFeedback(null);
    try {
      applyStatus(await cancelWechatLogin());
    } catch (e) {
      setFeedback({ tone: 'err', text: e instanceof Error ? e.message : '取消失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleReconnect = async () => {
    setBusy('reconnect');
    setFeedback(null);
    try {
      applyStatus(await reconnectWechat());
      setFeedback({ tone: 'ok', text: '微信长轮询链路已恢复在线。' });
    } catch (e) {
      setFeedback({ tone: 'err', text: e instanceof Error ? e.message : '重连失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleLogout = async () => {
    setBusy('logout');
    setFeedback(null);
    try {
      applyStatus(await logoutWechat());
      setFeedback({ tone: 'ok', text: '已解除个人微信绑定并清除本地凭证。' });
    } catch (e) {
      setFeedback({ tone: 'err', text: e instanceof Error ? e.message : '退出失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleTest = async () => {
    setBusy('test');
    setFeedback(null);
    try {
      const res = await testWechatPush();
      applyStatus(res.status);
      setFeedback({ tone: 'ok', text: '测试消息已发往你的个人微信，请在手机微信中查收。' });
    } catch (e) {
      setFeedback({ tone: 'err', text: e instanceof Error ? e.message : '发送测试消息失败' });
    } finally {
      setBusy(null);
    }
  };

  const state = status?.state ?? 'disconnected';
  const badge = STATE_BADGE[state];
  const isQrFlow = state === 'qr_ready' || state === 'scanned' || state === 'need_verifycode';

  return (
    <section className={`wx-card wx-card--${badge.tone}`}>
      <div className="wx-card__head">
        <div className="wx-card__title-group">
          <span className={`wx-card__icon wx-card__icon--${badge.tone}`}>
            <MessageCircle size={17} />
          </span>
          <div>
            <div className="wx-card__title-row">
              <h3>个人微信 Bot（ClawBot / iLink 双向链路）</h3>
              <span className={`wx-card__badge wx-card__badge--${badge.tone}`}>{badge.text}</span>
            </div>
            <p className="wx-card__sub">
              手机微信扫码绑定后，无需公网服务器即可直接在个人微信聊天里遥控大白（支持文字、语音、图片与 L3 远程审批）。
            </p>
          </div>
        </div>

        <div className="wx-card__actions">
          {state === 'connected' ? (
            <>
              {status?.sessionId && onOpenSession && (
                <button
                  type="button"
                  onClick={() => onOpenSession(status.sessionId!)}
                  className="wx-card__btn"
                >
                  <MessageCircle size={13} /> 打开微信对话
                </button>
              )}
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleTest()}
                className="wx-card__btn"
              >
                {busy === 'test' ? <Loader2 size={13} className="wx-card__spin" /> : <Send size={13} />}
                <span>{busy === 'test' ? '发送中...' : '发送测试'}</span>
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleLogout()}
                className="wx-card__btn wx-card__btn--danger"
              >
                <LogOut size={13} /> 退出绑定
              </button>
            </>
          ) : isQrFlow ? (
            <>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleStartLogin()}
                className="wx-card__btn"
              >
                <RefreshCw size={13} className={busy === 'login' ? 'wx-card__spin' : ''} /> 刷新二维码
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleCancel()}
                className="wx-card__btn"
              >
                <X size={13} /> 取消
              </button>
            </>
          ) : (
            <>
              {status?.botId && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleReconnect()}
                  className="wx-card__btn"
                >
                  <RefreshCw size={13} className={busy === 'reconnect' ? 'wx-card__spin' : ''} /> 重新连接
                </button>
              )}
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleStartLogin()}
                className="wx-card__btn wx-card__btn--primary"
              >
                {busy === 'login' ? <Loader2 size={13} className="wx-card__spin" /> : <QrCode size={13} />}
                <span>{busy === 'login' ? '获取二维码...' : '扫码绑定个人微信'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* 扫码二维码与配对码区域 */}
      {isQrFlow && (
        <div className="wx-card__qr-panel">
          {status?.qrDataUrl && (
            <div className="wx-card__qr-box">
              <img src={status.qrDataUrl} alt="微信扫码登录二维码" />
            </div>
          )}

          <div className="wx-card__qr-guide">
            <div className="wx-card__qr-status">
              <Loader2 size={14} className="wx-card__spin" />
              <span>{status?.message || '请使用手机微信扫一扫完成绑定'}</span>
            </div>

            {state === 'need_verifycode' && (
              <form className="wx-card__verify-form" onSubmit={(e) => void handleSubmitVerify(e)}>
                <input
                  type="text"
                  inputMode="numeric"
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value)}
                  placeholder="输入手机微信上显示的数字配对码"
                  autoFocus
                />
                <button type="submit" disabled={busy !== null || !verifyCode.trim()}>
                  {busy === 'verify' ? '提交中...' : '提交确认'}
                </button>
              </form>
            )}

            <ol className="wx-card__steps">
              <li>确保手机微信已更新至最新版（支持 ClawBot / 微信插件）。</li>
              <li>打开手机微信「扫一扫」扫描左侧二维码并点击确认登录。</li>
              <li>绑定成功后，微信聊天列表将出现大白助手入口，凭证加密保存在本机 <code>brain/vault/</code>。</li>
            </ol>
          </div>
        </div>
      )}

      {/* 已在线运行概览 */}
      {state === 'connected' && status && (
        <div className="wx-card__online-bar">
          <div className="wx-card__meta-list">
            <span>
              <ShieldCheck size={13} /> 仅响应绑定主人{status.ownerUserIdMasked ? `（${status.ownerUserIdMasked}）` : ''}
            </span>
            <span>收信 {status.inboundCount} · 回复 {status.outboundCount}</span>
          </div>
          <div className="wx-card__commands">
            微信快捷指令：<code>新对话</code> · <code>停止</code> · <code>批准 / 拒绝</code>（L3 审批）
          </div>
        </div>
      )}

      {/* 异常或反馈提示 */}
      {status?.lastError && !feedback && (
        <div className="wx-card__notice wx-card__notice--err">
          <CircleAlert size={13} />
          <span>{status.lastError}</span>
        </div>
      )}

      {feedback && (
        <div className={`wx-card__notice wx-card__notice--${feedback.tone}`}>
          {feedback.tone === 'ok' ? <Check size={13} /> : <CircleAlert size={13} />}
          <span>{feedback.text}</span>
        </div>
      )}
    </section>
  );
}
