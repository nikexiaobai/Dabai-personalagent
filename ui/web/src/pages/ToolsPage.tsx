import { useEffect, useState } from 'react';
import { ArrowRight, Bell, Box, Cpu, Plug, RefreshCw, Send, ShieldCheck, Wrench } from 'lucide-react';
import type { NotificationChannelId, SystemHealth } from '@dabai/shared';
import { getSystemHealth, reloadMcpServers, testChannel } from '../api/chat';
import './ToolsPage.scss';

interface ToolsPageProps {
  onGoChat: () => void;
}

const SANDBOX_LABEL: Record<SystemHealth['sandbox'], string> = {
  e2b: 'E2B 云沙箱（零密钥隔离）',
  docker: '本地 Docker 沙箱',
  off: '已关闭',
};

const RISK_LABEL: Record<string, string> = {
  L0: 'L0 只读安全',
  L1: 'L1 本地幂等',
  L2: 'L2 受控操作',
  L3: 'L3 高危审批',
};

export function ToolsPage({ onGoChat }: ToolsPageProps) {
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<NotificationChannelId | null>(null);
  const [reloadingMcp, setReloadingMcp] = useState(false);

  const handleReloadMcp = async () => {
    setReloadingMcp(true);
    setError(null);
    setNotice(null);
    try {
      const res = await reloadMcpServers();
      await load();
      const connected = res.servers.filter((s) => s.status === 'connected').length;
      setNotice(`MCP 配置已重载：当前已连接 ${connected} 个服务，共装配 ${res.toolCount} 项工具。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '重载 MCP 失败');
    } finally {
      setReloadingMcp(false);
    }
  };

  const handleTestChannel = async (id: NotificationChannelId, name: string) => {
    setTestingId(id);
    setError(null);
    setNotice(null);
    try {
      await testChannel(id);
      setNotice(`已向「${name}」发送测试通知，请在目标客户端查收。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '测试发送失败');
    } finally {
      setTestingId(null);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const data = await getSystemHealth();
      setHealth(data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法获取运行态信息');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <main className="tools-page">
      <div className="tools-page__inner">
        <div className="tools-page__head">
          <div>
            <h1>工具与沙箱</h1>
            <p>查看当前模型引擎、零密钥隔离沙箱状态以及已装配的全部工具能力。</p>
          </div>
          <div className="tools-page__head-actions">
            <button type="button" onClick={() => void load()} className="tools-page__ghost-btn">
              <RefreshCw size={14} className={loading ? 'tools-page__spin' : ''} />
              <span>刷新状态</span>
            </button>
            <button type="button" onClick={onGoChat} className="tools-page__primary-btn">
              <span>去对话调用</span>
              <ArrowRight size={14} />
            </button>
          </div>
        </div>

        {notice && <div className="tools-page__notice">{notice}</div>}
        {error && <div className="tools-page__error">{error}</div>}

        {health && (
          <>
            {/* Status overview */}
            <section className="tools-page__stats">
              <div className="tools-page__stat">
                <div className="tools-page__stat-label">
                  <Cpu size={14} /> 主对话模型
                </div>
                <div className="tools-page__stat-value">{health.model}</div>
                <div className="tools-page__stat-sub">
                  {health.mode === 'llm' ? '真实模型在线' : '本地模拟模式'}
                </div>
              </div>

              <div className="tools-page__stat">
                <div className="tools-page__stat-label">
                  <Wrench size={14} /> 工具调度模型
                </div>
                <div className="tools-page__stat-value">{health.toolModel}</div>
                <div className="tools-page__stat-sub">引擎：{health.runtime}</div>
              </div>

              <div className="tools-page__stat">
                <div className="tools-page__stat-label">
                  <Box size={14} /> 执行沙箱（runner）
                </div>
                <div className="tools-page__stat-value">{SANDBOX_LABEL[health.sandbox]}</div>
                <div className="tools-page__stat-sub">零明文密钥 · 仅与 brain 通信</div>
              </div>

              <div className="tools-page__stat">
                <div className="tools-page__stat-label">
                  <ShieldCheck size={14} /> 已加载资产
                </div>
                <div className="tools-page__stat-value">{health.tools.length} 项工具</div>
                <div className="tools-page__stat-sub">
                  {health.memories} 条长期记忆 · {health.agents} 个助手角色
                </div>
              </div>
            </section>

            {/* Tool catalog */}
            <h2 className="tools-page__section-title">已装配工具清单</h2>
            <section className="tools-page__grid">
              {health.tools.map((tool) => {
                const props =
                  (tool.parameters?.properties as Record<string, { description?: string }> | undefined) ??
                  {};
                const propEntries = Object.entries(props);

                return (
                  <article key={tool.name} className="tools-page__card">
                    <div className="tools-page__card-top">
                      <div>
                        {tool.title && <span className="tools-page__tool-title">{tool.title} </span>}
                        <code>{tool.name}</code>
                      </div>
                      <span className={`tools-page__risk tools-page__risk--${tool.riskTier}`}>
                        {RISK_LABEL[tool.riskTier] ?? tool.riskTier}
                      </span>
                    </div>
                    <p className="tools-page__desc">{tool.description}</p>
                    {propEntries.length > 0 && (
                      <div className="tools-page__params">
                        {propEntries.map(([k, v]) => (
                          <div key={k} className="tools-page__param">
                            <code>{k}</code>
                            <span>{v.description || '参数'}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </section>

            {/* External Notification Channels */}
            {health.channels && health.channels.length > 0 && (
              <>
                <h2 className="tools-page__section-title">外推通知通道（brain/vault 密钥隔离）</h2>
                <section className="tools-page__grid">
                  {health.channels.map((ch) => (
                    <article key={ch.id} className="tools-page__card">
                      <div className="tools-page__card-top">
                        <span className="tools-page__ch-name">
                          <Bell size={14} /> {ch.name}
                        </span>
                        <span
                          className={`tools-page__risk ${ch.configured ? 'tools-page__risk--L0' : 'tools-page__risk--L1'}`}
                        >
                          {ch.configured ? '已配置' : '未配置'}
                        </span>
                      </div>
                      <p className="tools-page__desc">{ch.hint}</p>
                      <div className="tools-page__ch-foot">
                        <code>{ch.id}</code>
                        <button
                          type="button"
                          disabled={!ch.configured || testingId !== null}
                          onClick={() => void handleTestChannel(ch.id, ch.name)}
                          className="tools-page__ghost-btn tools-page__ghost-btn--sm"
                        >
                          <Send size={12} />
                          <span>{testingId === ch.id ? '发送中...' : '发送测试'}</span>
                        </button>
                      </div>
                    </article>
                  ))}
                </section>
              </>
            )}

            {/* MCP External Servers */}
            <div className="tools-page__section-head">
              <h2 className="tools-page__section-title">外部 MCP 扩展服务</h2>
              <button
                type="button"
                disabled={reloadingMcp}
                onClick={() => void handleReloadMcp()}
                className="tools-page__ghost-btn tools-page__ghost-btn--sm"
              >
                <RefreshCw size={12} className={reloadingMcp ? 'tools-page__spin' : ''} />
                <span>{reloadingMcp ? '重载中...' : '重载 MCP'}</span>
              </button>
            </div>
            {health.mcpServers && health.mcpServers.length > 0 ? (
              <section className="tools-page__grid">
                {health.mcpServers.map((srv) => (
                  <article key={srv.id} className="tools-page__card">
                    <div className="tools-page__card-top">
                      <span className="tools-page__ch-name">
                        <Plug size={14} /> {srv.name}
                      </span>
                      <span
                        className={`tools-page__risk ${
                          srv.status === 'connected'
                            ? 'tools-page__risk--L0'
                            : srv.status === 'error'
                              ? 'tools-page__risk--L3'
                              : 'tools-page__risk--L1'
                        }`}
                      >
                        {srv.status === 'connected'
                          ? `已连接 · ${srv.toolCount} 工具`
                          : srv.status === 'error'
                            ? '连接异常'
                            : '已禁用'}
                      </span>
                    </div>
                    <p className="tools-page__desc">
                      {srv.error
                        ? srv.error
                        : `传输协议：${srv.transport}，工具会自动注册到全局清单并可在角色弹窗中按需分配。`}
                    </p>
                  </article>
                ))}
              </section>
            ) : (
              <div className="tools-page__mcp-empty">
                尚未配置外部 MCP 服务。复制 <code>brain/mcp.config.example.json</code> 为{' '}
                <code>brain/mcp.config.json</code> 并启用服务后，点击右上角「重载 MCP」即可热加载
                Obsidian、GitHub、日历等标准工具生态。
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
