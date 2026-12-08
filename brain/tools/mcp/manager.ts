import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type {
  McpKeyValueView,
  McpServerConfigView,
  McpServerStatus,
  RiskTier,
  UpsertMcpServerRequest,
} from '@dabai/shared';
import { maskApiKey } from '../../vault/secrets.ts';
import { replaceDynamicTools } from '../registry.ts';
import type { AgentTool, ToolExecuteOutput, ToolImageAttachment } from '../types.ts';
import { createHttpMcpClient, createStdioMcpClient, type McpFetcher } from './client.ts';
import type { McpConfigFile, McpServerConfig, McpToolCallResult, McpTransportClient } from './types.ts';

const DEFAULT_CONFIG_PATH = resolve(import.meta.dirname, '..', '..', 'mcp.config.json');
const MAX_MCP_OUTPUT_CHARS = 8_000;
const MAX_IMAGE_BASE64_LEN = 4_000_000;
const MAX_IMAGES_PER_CALL = 2;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const SERVER_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const SECRET_KEY_RE = /(auth|token|key|secret|cookie|pass|session|sign)/i;
const VALID_RISK_TIERS = new Set<RiskTier>(['L0', 'L1', 'L2', 'L3']);

/**
 * 支持精确匹配与大小写不敏感通配符（如 *order* / *pay* / *confirm*）
 */
export function matchToolPattern(pattern: string, toolName: string): boolean {
  const clean = pattern.trim();
  if (!clean) return false;
  if (!clean.includes('*')) {
    return clean === toolName || clean.toLowerCase() === toolName.toLowerCase();
  }
  const escaped = clean.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(toolName);
}

function matchesAnyPattern(patterns: string[] | undefined, toolName: string): boolean {
  if (!patterns?.length) return false;
  return patterns.some((p) => matchToolPattern(p, toolName));
}

function resolveRiskTier(cfg: McpServerConfig, remoteToolName: string): RiskTier {
  if (matchesAnyPattern(cfg.approvalTools, remoteToolName)) return 'L3';
  if (matchesAnyPattern(cfg.readOnlyTools, remoteToolName)) return 'L0';
  return cfg.defaultRiskTier ?? 'L2';
}

function normalizeImageMime(raw?: string): string | null {
  const mime = (raw || '').trim().toLowerCase();
  if (mime === 'image/jpg') return 'image/jpeg';
  return ALLOWED_IMAGE_MIMES.has(mime) ? mime : null;
}

function isSecretFieldKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

function maskSecretValue(key: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^\$\{(?:ENV:)?[A-Z0-9_]+\}$/.test(trimmed)) return trimmed;
  if (key.toLowerCase() === 'authorization' && /^bearer\s+/i.test(trimmed)) {
    const token = trimmed.replace(/^bearer\s+/i, '').trim();
    if (/^\$\{(?:ENV:)?[A-Z0-9_]+\}$/.test(token)) return `Bearer ${token}`;
    return `Bearer ${maskApiKey(token)}`;
  }
  return maskApiKey(trimmed);
}

function mapToMaskedView(record?: Record<string, string>): McpKeyValueView[] {
  if (!record) return [];
  return Object.entries(record).map(([key, rawVal]) => {
    const secret = isSecretFieldKey(key);
    return {
      key,
      value: secret ? maskSecretValue(key, rawVal) : rawVal,
      secret,
    };
  });
}

function mergeSecretMap(
  incoming: Record<string, string> | undefined,
  existing: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!incoming) return existing ? { ...existing } : undefined;
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(incoming)) {
    const key = rawKey.trim();
    if (!key || /[\r\n]/.test(key)) continue;
    const val = typeof rawVal === 'string' ? rawVal.trim() : '';
    if (/[\r\n]/.test(val)) {
      throw new Error(`字段 ${key} 包含非法换行符`);
    }
    const prevVal = existing?.[key];
    if (isSecretFieldKey(key) && prevVal) {
      const prevMasked = maskSecretValue(key, prevVal);
      if (!val || val === prevMasked || val.includes('••••')) {
        out[key] = prevVal;
        continue;
      }
    }
    if (val) out[key] = val;
  }
  return Object.keys(out).length ? out : {};
}

function sanitizeStringList(list?: string[]): string[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const cleaned = list
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter((s) => Boolean(s) && !/[\r\n]/.test(s));
  return cleaned.length ? [...new Set(cleaned)] : undefined;
}

function formatMcpResult(res: McpToolCallResult, toolLabel?: string): ToolExecuteOutput {
  const parts: string[] = [];
  const images: ToolImageAttachment[] = [];

  for (const item of res.content ?? []) {
    if (item.type === 'text' && typeof item.text === 'string') {
      parts.push(item.text);
      continue;
    }
    if (item.type === 'image' && typeof item.data === 'string' && item.data.trim()) {
      const mimeType = normalizeImageMime(item.mimeType || 'image/png');
      const cleaned = item.data.replace(/\s+/g, '');
      if (mimeType && cleaned.length <= MAX_IMAGE_BASE64_LEN && images.length < MAX_IMAGES_PER_CALL) {
        images.push({ mimeType, base64: cleaned, label: toolLabel });
        const approxKb = Math.max(1, Math.round((cleaned.length * 3) / 4 / 1024));
        parts.push(`[视觉截图已回传：${mimeType}，约 ${approxKb}KB，请结合紧随其后的画面继续判断]`);
      } else {
        parts.push(`[图片附件未内联：${item.mimeType || 'unknown'}，大小或数量超出限制]`);
      }
      continue;
    }
    if (item.uri) {
      parts.push(`[resource: ${item.uri}]`);
      continue;
    }
    if (item.mimeType) {
      parts.push(`[${item.type}: ${item.mimeType}]`);
      continue;
    }
    parts.push(JSON.stringify(item));
  }

  const text = parts.join('\n').trim() || '（MCP 工具无文本输出）';
  const clipped =
    text.length > MAX_MCP_OUTPUT_CHARS
      ? `${text.slice(0, MAX_MCP_OUTPUT_CHARS)}\n\n...（MCP 输出已截断，原长 ${text.length} 字符）`
      : text;
  if (res.isError) throw new Error(clipped);
  if (images.length > 0) {
    return { text: clipped, images };
  }
  return clipped;
}

function readConfigFile(configPath: string): McpServerConfig[] {
  if (!existsSync(configPath)) return [];
  const raw = readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<McpConfigFile>;
  if (!Array.isArray(parsed.servers)) return [];
  return parsed.servers.filter(
    (s): s is McpServerConfig =>
      Boolean(s && typeof s.id === 'string' && SERVER_ID_RE.test(s.id) && (s.transport === 'stdio' || s.transport === 'http')),
  );
}

function writeConfigFile(configPath: string, servers: McpServerConfig[]): void {
  mkdirSync(dirname(configPath), { recursive: true });
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify({ servers }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, configPath);
}

function toConfigView(cfg: McpServerConfig): McpServerConfigView {
  return {
    id: cfg.id,
    name: cfg.name || cfg.id,
    enabled: cfg.enabled !== false,
    transport: cfg.transport,
    url: cfg.url,
    headers: mapToMaskedView(cfg.headers),
    command: cfg.command,
    args: Array.isArray(cfg.args) ? cfg.args : [],
    env: mapToMaskedView(cfg.env),
    defaultRiskTier: cfg.defaultRiskTier ?? 'L2',
    readOnlyTools: cfg.readOnlyTools ?? [],
    approvalTools: cfg.approvalTools ?? [],
    disabledTools: cfg.disabledTools ?? [],
    timeoutMs: cfg.timeoutMs,
  };
}

export class McpManager {
  private readonly clients = new Map<string, McpTransportClient>();
  private statuses: McpServerStatus[] = [];
  private reloadChain: Promise<unknown> = Promise.resolve();

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.reloadChain.then(task, task);
    this.reloadChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private getConfigPath(override?: string): string {
    return override || process.env.DABAI_MCP_CONFIG_PATH?.trim() || DEFAULT_CONFIG_PATH;
  }

  listServers(): McpServerStatus[] {
    return [...this.statuses];
  }

  listServerConfigsMasked(configPath?: string): McpServerConfigView[] {
    const path = this.getConfigPath(configPath);
    try {
      return readConfigFile(path).map(toConfigView);
    } catch {
      return [];
    }
  }

  upsertServerConfig(req: UpsertMcpServerRequest, configPath?: string): McpServerConfigView {
    const id = (req.id || '').trim();
    if (!SERVER_ID_RE.test(id)) {
      throw new Error('服务 ID 仅允许 1-32 位字母、数字、下划线或短横线（如 luckin_coffee）');
    }
    const name = (req.name || '').trim();
    if (!name || /[\r\n]/.test(name)) {
      throw new Error('请填写有效的服务显示名称');
    }
    if (req.transport !== 'http' && req.transport !== 'stdio') {
      throw new Error('传输协议仅支持 http 或 stdio');
    }

    const path = this.getConfigPath(configPath);
    const list = readConfigFile(path);
    const existing = list.find((s) => s.id === id);

    let url: string | undefined;
    let command: string | undefined;
    let args: string[] | undefined;

    if (req.transport === 'http') {
      const rawUrl = (req.url || '').trim();
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        throw new Error('请填写完整的 HTTP/HTTPS MCP 地址（例如 https://gwmcp.lkcoffee.com/order/user/mcp）');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('MCP 服务地址仅支持 http:// 或 https:// 协议');
      }
      url = rawUrl;
    } else {
      const rawCmd = (req.command || '').trim();
      if (!rawCmd || /[\r\n]/.test(rawCmd)) {
        throw new Error('stdio 模式必须填写启动命令（例如 npx 或 node）');
      }
      command = rawCmd;
      args = Array.isArray(req.args)
        ? req.args.map((a) => String(a)).filter((a) => a.length > 0 && !/[\r\n]/.test(a))
        : [];
    }

    const defaultRiskTier: RiskTier =
      req.defaultRiskTier && VALID_RISK_TIERS.has(req.defaultRiskTier)
        ? req.defaultRiskTier
        : existing?.defaultRiskTier ?? 'L2';

    const timeoutMs =
      typeof req.timeoutMs === 'number' && Number.isFinite(req.timeoutMs) && req.timeoutMs >= 3000
        ? Math.min(Math.floor(req.timeoutMs), 180_000)
        : existing?.timeoutMs ?? 45_000;

    const nextCfg: McpServerConfig = {
      id,
      name,
      enabled: req.enabled !== false,
      transport: req.transport,
      ...(req.transport === 'http'
        ? {
            url,
            headers: mergeSecretMap(req.headers, existing?.headers),
          }
        : {
            command,
            args,
            cwd: existing?.cwd,
            env: mergeSecretMap(req.env, existing?.env),
          }),
      defaultRiskTier,
      readOnlyTools: sanitizeStringList(req.readOnlyTools) ?? (req.readOnlyTools ? undefined : existing?.readOnlyTools),
      approvalTools: sanitizeStringList(req.approvalTools) ?? (req.approvalTools ? undefined : existing?.approvalTools),
      disabledTools: sanitizeStringList(req.disabledTools) ?? (req.disabledTools ? undefined : existing?.disabledTools),
      timeoutMs,
    };

    const nextList = existing
      ? list.map((s) => (s.id === id ? nextCfg : s))
      : [...list, nextCfg];
    writeConfigFile(path, nextList);
    return toConfigView(nextCfg);
  }

  toggleServerConfig(id: string, enabled: boolean, configPath?: string): McpServerConfigView {
    const path = this.getConfigPath(configPath);
    const list = readConfigFile(path);
    const target = list.find((s) => s.id === id);
    if (!target) {
      throw new Error(`未找到 MCP 服务：${id}`);
    }
    const updated: McpServerConfig = { ...target, enabled };
    writeConfigFile(
      path,
      list.map((s) => (s.id === id ? updated : s)),
    );
    return toConfigView(updated);
  }

  deleteServerConfig(id: string, configPath?: string): boolean {
    const path = this.getConfigPath(configPath);
    const list = readConfigFile(path);
    const nextList = list.filter((s) => s.id !== id);
    if (nextList.length === list.length) return false;
    writeConfigFile(path, nextList);
    return true;
  }

  async loadAndConnect(options?: { configPath?: string; fetcher?: McpFetcher }): Promise<McpServerStatus[]> {
    return this.runExclusive(() => this.loadAndConnectInternal(options));
  }

  private async loadAndConnectInternal(options?: {
    configPath?: string;
    fetcher?: McpFetcher;
  }): Promise<McpServerStatus[]> {
    await this.disconnectAllInternal();

    const configPath = this.getConfigPath(options?.configPath);
    let configs: McpServerConfig[] = [];
    try {
      configs = readConfigFile(configPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '解析 mcp.config.json 失败';
      console.warn(`[dabai-mcp] ${msg}`);
      this.statuses = [
        {
          id: 'config-error',
          name: 'MCP 配置解析异常',
          transport: 'stdio',
          enabled: true,
          status: 'error',
          toolCount: 0,
          error: msg,
        },
      ];
      replaceDynamicTools('mcp__', []);
      return this.listServers();
    }

    const dynamicTools: AgentTool[] = [];
    const nextStatuses: McpServerStatus[] = [];

    await Promise.all(
      configs.map(async (cfg) => {
        const enabled = cfg.enabled !== false;
        if (!enabled) {
          nextStatuses.push({
            id: cfg.id,
            name: cfg.name || cfg.id,
            transport: cfg.transport,
            enabled: false,
            status: 'disabled',
            toolCount: 0,
          });
          return;
        }

        let client: McpTransportClient | null = null;
        try {
          client =
            cfg.transport === 'http'
              ? createHttpMcpClient(cfg, options?.fetcher)
              : createStdioMcpClient(cfg);
          await client.initialize();
          const remoteTools = await client.listTools();
          this.clients.set(cfg.id, client);

          let loadedCount = 0;

          for (const rt of remoteTools) {
            if (!rt.name || matchesAnyPattern(cfg.disabledTools, rt.name)) continue;
            loadedCount += 1;
            const localName = `mcp__${cfg.id}__${rt.name}`;
            const riskTier = resolveRiskTier(cfg, rt.name);
            const activeClient = client;
            const title = `${cfg.name || cfg.id} · ${rt.name}`;
            dynamicTools.push({
              name: localName,
              title,
              category: `mcp:${cfg.id}`,
              riskTier,
              description: rt.description?.trim() || `来自外部 MCP 服务「${cfg.name || cfg.id}」的工具 ${rt.name}`,
              parameters:
                rt.inputSchema && typeof rt.inputSchema === 'object'
                  ? rt.inputSchema
                  : { type: 'object', properties: {} },
              async execute(args) {
                const res = await activeClient.callTool(rt.name, args);
                return formatMcpResult(res, title);
              },
            });
          }

          nextStatuses.push({
            id: cfg.id,
            name: cfg.name || cfg.id,
            transport: cfg.transport,
            enabled: true,
            status: 'connected',
            toolCount: loadedCount,
          });
          console.log(`[dabai-mcp] 已连接 ${cfg.name || cfg.id} (${cfg.transport})，加载 ${loadedCount} 项工具`);
        } catch (err) {
          if (client) await client.close().catch(() => {});
          const msg = err instanceof Error ? err.message : '连接失败';
          console.warn(`[dabai-mcp] 连接 ${cfg.id} 失败: ${msg}`);
          nextStatuses.push({
            id: cfg.id,
            name: cfg.name || cfg.id,
            transport: cfg.transport,
            enabled: true,
            status: 'error',
            toolCount: 0,
            error: msg,
          });
        }
      }),
    );

    nextStatuses.sort((a, b) => a.id.localeCompare(b.id));
    this.statuses = nextStatuses;
    replaceDynamicTools('mcp__', dynamicTools);
    return this.listServers();
  }

  async reload(options?: { configPath?: string; fetcher?: McpFetcher }): Promise<McpServerStatus[]> {
    return this.loadAndConnect(options);
  }

  async disconnectAll(): Promise<void> {
    return this.runExclusive(() => this.disconnectAllInternal());
  }

  private async disconnectAllInternal(): Promise<void> {
    const active = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(active.map((c) => c.close()));
    replaceDynamicTools('mcp__', []);
    this.statuses = [];
  }
}

export const mcpManager = new McpManager();

export function getDefaultMcpConfigPath(): string {
  return process.env.DABAI_MCP_CONFIG_PATH?.trim() || join(DEFAULT_CONFIG_PATH);
}
