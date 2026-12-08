import { useEffect, useState } from 'react';
import {
  Coffee,
  FileJson,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Utensils,
  X,
} from 'lucide-react';
import type { McpServerConfigView, RiskTier, UpsertMcpServerRequest } from '@dabai/shared';
import { upsertMcpServer } from '../api/chat';
import './McpServerModal.scss';

interface McpServerModalProps {
  open: boolean;
  editing: McpServerConfigView | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

interface KvRow {
  key: string;
  value: string;
}

const ORDERING_APPROVAL_PATTERNS = [
  '*confirm*',
  '*submit*',
  '*pay*',
  '*checkout*',
  '*create_order*',
  '*createorder*',
  '*place_order*',
  '*placeorder*',
];

interface McpPreset {
  key: string;
  label: string;
  badge: string;
  id: string;
  name: string;
  transport: 'http' | 'stdio';
  url?: string;
  command?: string;
  args?: string;
  headers?: KvRow[];
  env?: KvRow[];
  readOnlyTools?: string[];
  protectOrdering: boolean;
  guide: string;
  guideUrl?: string;
  guideUrlLabel?: string;
}

const PRESETS: McpPreset[] = [
  {
    key: 'luckin',
    label: '瑞幸咖啡',
    badge: '官方 HTTP',
    id: 'luckin_coffee',
    name: '瑞幸咖啡点单',
    transport: 'http',
    url: 'https://gwmcp.lkcoffee.com/order/user/mcp',
    headers: [{ key: 'Authorization', value: '' }],
    readOnlyTools: ['query*', 'search*', 'preview*'],
    protectOrdering: true,
    guide: '填入你的瑞幸 AI 开放平台 MCP Token（填纯 Token 会自动补 Bearer 前缀）。接入后直接在微信说「来一杯大杯冰美式少冰」即可选店、算券并触发确认下单。',
    guideUrl: 'https://open.lkcoffee.com/mcp',
    guideUrlLabel: '前往 open.lkcoffee.com/mcp 获取 Token',
  },
  {
    key: 'mcdonalds',
    label: '麦当劳中国',
    badge: '官方 HTTP',
    id: 'mcdonalds_cn',
    name: '麦当劳点单',
    transport: 'http',
    url: 'https://mcp.mcd.cn',
    headers: [{ key: 'Authorization', value: '' }],
    protectOrdering: true,
    guide: '用手机号登录麦当劳官方 MCP 开放平台即可免费领 Token，支持到店取餐、麦乐送、领券与积分兑换。',
    guideUrl: 'https://open.mcd.cn/mcp',
    guideUrlLabel: '前往 open.mcd.cn/mcp 领取 Token',
  },
  {
    key: 'kfc',
    label: '肯德基 KFC',
    badge: '社区 stdio',
    id: 'kfc_cn',
    name: '肯德基点单',
    transport: 'stdio',
    command: 'npx',
    args: '-y kfc-cn-mcp',
    env: [],
    protectOrdering: true,
    guide: '百胜中国暂未发布官方公共 MCP，可填写社区开源版（如本地 clone 的 node /path/to/kfc-cn-mcp/dist/index.js）或切换为 HTTP 模式填写你自己的点单 MCP 地址。',
  },
];

function normalizeHeaderRow(row: KvRow): [string, string] | null {
  const k = row.key.trim();
  if (!k) return null;
  let v = row.value.trim();
  if (
    k.toLowerCase() === 'authorization' &&
    v &&
    !/^(bearer|basic|token)\s+/i.test(v) &&
    !v.includes('••••') &&
    !/^\$\{ENV:/.test(v)
  ) {
    v = `Bearer ${v}`;
  }
  return [k, v];
}

function splitArgs(raw: string): string[] {
  const matches = raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g);
  if (!matches) return [];
  return matches.map((m) => m.replace(/^["']|["']$/g, ''));
}

export function McpServerModal({ open, editing, onClose, onSaved }: McpServerModalProps) {
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<'http' | 'stdio'>('http');
  const [url, setUrl] = useState('');
  const [headers, setHeaders] = useState<KvRow[]>([{ key: 'Authorization', value: '' }]);
  const [command, setCommand] = useState('npx');
  const [argsText, setArgsText] = useState('');
  const [envRows, setEnvRows] = useState<KvRow[]>([]);
  const [defaultRiskTier, setDefaultRiskTier] = useState<RiskTier>('L2');
  const [readOnlyTools, setReadOnlyTools] = useState<string[]>([]);
  const [protectOrdering, setProtectOrdering] = useState(true);
  const [customApprovalText, setCustomApprovalText] = useState('');
  const [guide, setGuide] = useState<string | null>(null);
  const [guideUrl, setGuideUrl] = useState<string | null>(null);
  const [guideUrlLabel, setGuideUrlLabel] = useState<string | null>(null);

  const [jsonMode, setJsonMode] = useState(false);
  const [jsonDraft, setJsonDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setJsonMode(false);
    setJsonDraft('');
    setGuide(null);
    setGuideUrl(null);
    setGuideUrlLabel(null);

    if (editing) {
      setId(editing.id);
      setName(editing.name);
      setTransport(editing.transport);
      setUrl(editing.url || '');
      setHeaders(
        editing.headers.length
          ? editing.headers.map((h) => ({ key: h.key, value: h.value }))
          : [{ key: 'Authorization', value: '' }],
      );
      setCommand(editing.command || 'npx');
      setArgsText(editing.args.join(' '));
      setEnvRows(editing.env.map((e) => ({ key: e.key, value: e.value })));
      setDefaultRiskTier(editing.defaultRiskTier);
      setReadOnlyTools(editing.readOnlyTools ?? []);
      const hasOrderGuard = ORDERING_APPROVAL_PATTERNS.some((p) => editing.approvalTools.includes(p));
      setProtectOrdering(hasOrderGuard);
      const extraApproval = editing.approvalTools.filter((p) => !ORDERING_APPROVAL_PATTERNS.includes(p));
      setCustomApprovalText(extraApproval.join(', '));
    } else {
      setId('');
      setName('');
      setTransport('http');
      setUrl('');
      setHeaders([{ key: 'Authorization', value: '' }]);
      setCommand('npx');
      setArgsText('');
      setEnvRows([]);
      setDefaultRiskTier('L2');
      setReadOnlyTools([]);
      setProtectOrdering(true);
      setCustomApprovalText('');
    }
  }, [open, editing]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const applyPreset = (p: McpPreset) => {
    setError(null);
    setJsonMode(false);
    setId(p.id);
    setName(p.name);
    setTransport(p.transport);
    setUrl(p.url || '');
    setHeaders(p.headers ? p.headers.map((h) => ({ ...h })) : []);
    setCommand(p.command || 'npx');
    setArgsText(p.args || '');
    setEnvRows(p.env ? p.env.map((e) => ({ ...e })) : []);
    setReadOnlyTools(p.readOnlyTools ? [...p.readOnlyTools] : []);
    setProtectOrdering(p.protectOrdering);
    setGuide(p.guide);
    setGuideUrl(p.guideUrl || null);
    setGuideUrlLabel(p.guideUrlLabel || null);
  };

  const handleImportJson = () => {
    setError(null);
    try {
      const parsed = JSON.parse(jsonDraft) as Record<string, unknown>;
      const root =
        parsed.mcpServers && typeof parsed.mcpServers === 'object'
          ? (parsed.mcpServers as Record<string, Record<string, unknown>>)
          : (parsed as Record<string, Record<string, unknown>>);

      const entries = Object.entries(root).filter(([, v]) => v && typeof v === 'object');
      if (!entries.length) {
        throw new Error('未识别到 mcpServers 服务对象，请粘贴标准 JSON 配置');
      }
      const [rawId, cfg] = entries[0];
      const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'custom_mcp';
      setId(safeId);
      setName(typeof cfg.name === 'string' && cfg.name.trim() ? cfg.name.trim() : rawId);

      if (typeof cfg.url === 'string' && cfg.url.trim()) {
        setTransport('http');
        setUrl(cfg.url.trim());
        const hdrs =
          cfg.headers && typeof cfg.headers === 'object'
            ? Object.entries(cfg.headers as Record<string, unknown>).map(([k, v]) => ({
                key: k,
                value: String(v ?? ''),
              }))
            : [];
        setHeaders(hdrs.length ? hdrs : [{ key: 'Authorization', value: '' }]);
      } else if (typeof cfg.command === 'string' && cfg.command.trim()) {
        setTransport('stdio');
        setCommand(cfg.command.trim());
        const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
        setArgsText(args.join(' '));
        const envs =
          cfg.env && typeof cfg.env === 'object'
            ? Object.entries(cfg.env as Record<string, unknown>).map(([k, v]) => ({
                key: k,
                value: String(v ?? ''),
              }))
            : [];
        setEnvRows(envs);
      } else {
        throw new Error('JSON 中缺少 url（HTTP 模式）或 command（stdio 模式）字段');
      }
      setJsonMode(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'JSON 解析失败');
    }
  };

  const handleSave = async () => {
    setError(null);
    setSaving(true);
    try {
      const customApprovals = customApprovalText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const approvalTools = protectOrdering
        ? [...new Set([...ORDERING_APPROVAL_PATTERNS, ...customApprovals])]
        : customApprovals;

      const payload: UpsertMcpServerRequest = {
        id: id.trim(),
        name: name.trim(),
        enabled: editing ? editing.enabled : true,
        transport,
        defaultRiskTier,
        readOnlyTools: readOnlyTools.length ? readOnlyTools : undefined,
        approvalTools,
      };

      if (transport === 'http') {
        payload.url = url.trim();
        const hdrMap: Record<string, string> = {};
        for (const row of headers) {
          const normalized = normalizeHeaderRow(row);
          if (normalized) hdrMap[normalized[0]] = normalized[1];
        }
        payload.headers = hdrMap;
      } else {
        payload.command = command.trim();
        payload.args = splitArgs(argsText);
        const envMap: Record<string, string> = {};
        for (const row of envRows) {
          const k = row.key.trim();
          if (k) envMap[k] = row.value.trim();
        }
        payload.env = envMap;
      }

      const res = await upsertMcpServer(payload);
      const st = res.serverStatus;
      if (st?.status === 'error') {
        setError(`配置已保存，但连接该 MCP 失败：${st.error || '请检查地址或 Token'}`);
        return;
      }
      const msg =
        st?.status === 'connected'
          ? `已成功接入「${payload.name}」，加载 ${st.toolCount} 项工具（微信端与网页端现已立即可用）。`
          : `已保存「${payload.name}」配置。`;
      onSaved(msg);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mcp-modal-mask" onClick={onClose}>
      <div
        className="mcp-modal"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? `编辑 MCP 服务 ${editing.name}` : '添加外部 MCP 服务'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mcp-modal__head">
          <div className="mcp-modal__head-left">
            <h2>{editing ? `编辑 MCP 服务 · ${editing.name}` : '添加外部 MCP 服务'}</h2>
            <span className="mcp-modal__pill">接入后微信端自动可用</span>
          </div>
          <button type="button" className="mcp-modal__close" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="mcp-modal__body">
          {!editing && (
            <div className="mcp-modal__presets">
              <div className="mcp-modal__presets-head">
                <span className="mcp-modal__presets-label">
                  <Sparkles size={13} /> 常用点单与快捷模板
                </span>
                <button
                  type="button"
                  onClick={() => setJsonMode((v) => !v)}
                  className="mcp-modal__json-toggle"
                >
                  <FileJson size={12} />
                  <span>{jsonMode ? '返回表单' : '粘贴 JSON 导入'}</span>
                </button>
              </div>
              <div className="mcp-modal__preset-grid">
                {PRESETS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => applyPreset(p)}
                    className={`mcp-modal__preset${id === p.id ? ' is-active' : ''}`}
                  >
                    <span className="mcp-modal__preset-title">
                      {p.key === 'luckin' ? <Coffee size={13} /> : <Utensils size={13} />}
                      {p.label}
                    </span>
                    <span className="mcp-modal__preset-badge">{p.badge}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {guide && (
            <div className="mcp-modal__guide">
              <p>{guide}</p>
              {guideUrl && (
                <a href={guideUrl} target="_blank" rel="noreferrer">
                  {guideUrlLabel || guideUrl} →
                </a>
              )}
            </div>
          )}

          {jsonMode ? (
            <div className="mcp-modal__json-box">
              <label className="mcp-modal__label">
                直接粘贴 GitHub / Claude / Cursor 文档里的 <code>mcpServers</code> JSON 片段
              </label>
              <textarea
                rows={8}
                value={jsonDraft}
                onChange={(e) => setJsonDraft(e.target.value)}
                placeholder={`{\n  "mcpServers": {\n    "luckin-coffee": {\n      "url": "https://gwmcp.lkcoffee.com/order/user/mcp",\n      "headers": { "Authorization": "Bearer 你的Token" }\n    }\n  }\n}`}
                className="mcp-modal__textarea"
              />
              <button type="button" onClick={handleImportJson} className="mcp-modal__secondary-btn">
                解析并填入表单
              </button>
            </div>
          ) : (
            <>
              <div className="mcp-modal__row2">
                <div className="mcp-modal__field">
                  <label className="mcp-modal__label">服务 ID（英文/下划线）</label>
                  <input
                    value={id}
                    disabled={Boolean(editing)}
                    onChange={(e) => setId(e.target.value)}
                    placeholder="如 luckin_coffee"
                    className="mcp-modal__input"
                  />
                </div>
                <div className="mcp-modal__field">
                  <label className="mcp-modal__label">显示名称</label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="如 瑞幸咖啡点单"
                    className="mcp-modal__input"
                  />
                </div>
              </div>

              <div className="mcp-modal__field">
                <label className="mcp-modal__label">连接协议</label>
                <div className="mcp-modal__seg">
                  <button
                    type="button"
                    onClick={() => setTransport('http')}
                    className={`mcp-modal__seg-btn${transport === 'http' ? ' is-active' : ''}`}
                  >
                    远程 HTTP / Streamable HTTP（瑞幸、麦当劳等）
                  </button>
                  <button
                    type="button"
                    onClick={() => setTransport('stdio')}
                    className={`mcp-modal__seg-btn${transport === 'stdio' ? ' is-active' : ''}`}
                  >
                    本地命令行 stdio（npx / node）
                  </button>
                </div>
              </div>

              {transport === 'http' ? (
                <>
                  <div className="mcp-modal__field">
                    <label className="mcp-modal__label">MCP 服务 URL</label>
                    <input
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://gwmcp.lkcoffee.com/order/user/mcp"
                      className="mcp-modal__input"
                    />
                  </div>

                  <div className="mcp-modal__field">
                    <div className="mcp-modal__kv-head">
                      <label className="mcp-modal__label">
                        请求头 Headers（Token 安全存于本地，不外泄）
                      </label>
                      <button
                        type="button"
                        onClick={() => setHeaders((prev) => [...prev, { key: '', value: '' }])}
                        className="mcp-modal__mini-add"
                      >
                        <Plus size={12} /> 加一行
                      </button>
                    </div>
                    <div className="mcp-modal__kv-list">
                      {headers.map((row, idx) => (
                        <div key={`h-${idx}`} className="mcp-modal__kv-row">
                          <input
                            value={row.key}
                            onChange={(e) =>
                              setHeaders((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                              )
                            }
                            placeholder="Header 名（如 Authorization）"
                            className="mcp-modal__input mcp-modal__kv-key"
                          />
                          <input
                            type={/auth|token|key|secret|cookie/i.test(row.key) ? 'password' : 'text'}
                            value={row.value}
                            onChange={(e) =>
                              setHeaders((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                              )
                            }
                            placeholder={
                              row.key.toLowerCase() === 'authorization'
                                ? '直接粘 Token（自动补 Bearer）'
                                : '值'
                            }
                            className="mcp-modal__input mcp-modal__kv-val"
                          />
                          <button
                            type="button"
                            onClick={() => setHeaders((prev) => prev.filter((_, i) => i !== idx))}
                            className="mcp-modal__kv-del"
                            aria-label="删除请求头"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="mcp-modal__row2">
                    <div className="mcp-modal__field">
                      <label className="mcp-modal__label">启动命令（command）</label>
                      <input
                        value={command}
                        onChange={(e) => setCommand(e.target.value)}
                        placeholder="npx 或 node"
                        className="mcp-modal__input"
                      />
                    </div>
                    <div className="mcp-modal__field">
                      <label className="mcp-modal__label">参数（空格分隔）</label>
                      <input
                        value={argsText}
                        onChange={(e) => setArgsText(e.target.value)}
                        placeholder="-y kfc-cn-mcp 或 /path/to/index.js"
                        className="mcp-modal__input"
                      />
                    </div>
                  </div>

                  <div className="mcp-modal__field">
                    <div className="mcp-modal__kv-head">
                      <label className="mcp-modal__label">环境变量 Env（如 Token / API Key）</label>
                      <button
                        type="button"
                        onClick={() => setEnvRows((prev) => [...prev, { key: '', value: '' }])}
                        className="mcp-modal__mini-add"
                      >
                        <Plus size={12} /> 加环境变量
                      </button>
                    </div>
                    <div className="mcp-modal__kv-list">
                      {envRows.map((row, idx) => (
                        <div key={`e-${idx}`} className="mcp-modal__kv-row">
                          <input
                            value={row.key}
                            onChange={(e) =>
                              setEnvRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                              )
                            }
                            placeholder="变量名（如 LUCKIN_MCP_TOKEN）"
                            className="mcp-modal__input mcp-modal__kv-key"
                          />
                          <input
                            type={/token|key|secret|cookie|pass/i.test(row.key) ? 'password' : 'text'}
                            value={row.value}
                            onChange={(e) =>
                              setEnvRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                              )
                            }
                            placeholder="值"
                            className="mcp-modal__input mcp-modal__kv-val"
                          />
                          <button
                            type="button"
                            onClick={() => setEnvRows((prev) => prev.filter((_, i) => i !== idx))}
                            className="mcp-modal__kv-del"
                            aria-label="删除环境变量"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              <div className="mcp-modal__safety">
                <label className="mcp-modal__check">
                  <input
                    type="checkbox"
                    checked={protectOrdering}
                    onChange={(e) => setProtectOrdering(e.target.checked)}
                  />
                  <span className="mcp-modal__check-body">
                    <strong>
                      <ShieldCheck size={14} /> 下单 / 支付类工具强制走 L3 审批（强烈推荐）
                    </strong>
                    <small>
                      自动拦截含 confirm / submit / pay / checkout / create_order 的调用——大白帮选完门店和优惠券后，等你微信回复「批准」才会真正提交订单。
                    </small>
                  </span>
                </label>

                <div className="mcp-modal__row2">
                  <div className="mcp-modal__field">
                    <label className="mcp-modal__label">默认工具风险级别</label>
                    <select
                      value={defaultRiskTier}
                      onChange={(e) => setDefaultRiskTier(e.target.value as RiskTier)}
                      className="mcp-modal__input"
                    >
                      <option value="L0">L0 只读安全（自动执行）</option>
                      <option value="L1">L1 本地写入</option>
                      <option value="L2">L2 受控操作（推荐）</option>
                      <option value="L3">L3 全部需人工审批</option>
                    </select>
                  </div>
                  <div className="mcp-modal__field">
                    <label className="mcp-modal__label">额外需 L3 审批的工具名/通配符</label>
                    <input
                      value={customApprovalText}
                      onChange={(e) => setCustomApprovalText(e.target.value)}
                      placeholder="可选，如 *delete*, send_*"
                      className="mcp-modal__input"
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {error && <div className="mcp-modal__error">{error}</div>}
        </div>

        <div className="mcp-modal__foot">
          <button type="button" onClick={onClose} className="mcp-modal__secondary-btn">
            取消
          </button>
          {!jsonMode && (
            <button
              type="button"
              disabled={saving || !id.trim() || !name.trim()}
              onClick={() => void handleSave()}
              className="mcp-modal__primary-btn"
            >
              {saving ? (
                <>
                  <Loader2 size={14} className="mcp-modal__spin" />
                  <span>连接并热加载中...</span>
                </>
              ) : (
                <span>保存并立即连接</span>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
