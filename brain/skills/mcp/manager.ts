import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { McpServerStatus, RiskTier } from '@dabai/shared';
import { replaceDynamicTools } from '../registry.ts';
import type { AgentTool } from '../types.ts';
import { createHttpMcpClient, createStdioMcpClient, type McpFetcher } from './client.ts';
import type { McpConfigFile, McpServerConfig, McpToolCallResult, McpTransportClient } from './types.ts';

const DEFAULT_CONFIG_PATH = resolve(import.meta.dirname, '..', '..', 'mcp.config.json');
const MAX_MCP_OUTPUT_CHARS = 8_000;
const SERVER_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;

function resolveRiskTier(cfg: McpServerConfig, remoteToolName: string): RiskTier {
  if (cfg.approvalTools?.includes(remoteToolName)) return 'L3';
  if (cfg.readOnlyTools?.includes(remoteToolName)) return 'L0';
  return cfg.defaultRiskTier ?? 'L2';
}

function formatMcpResult(res: McpToolCallResult): string {
  const parts = (res.content ?? []).map((item) => {
    if (item.type === 'text' && typeof item.text === 'string') return item.text;
    if (item.uri) return `[resource: ${item.uri}]`;
    if (item.mimeType) return `[${item.type}: ${item.mimeType}]`;
    return JSON.stringify(item);
  });
  const text = parts.join('\n').trim() || '（MCP 工具无文本输出）';
  const clipped =
    text.length > MAX_MCP_OUTPUT_CHARS
      ? `${text.slice(0, MAX_MCP_OUTPUT_CHARS)}\n\n...（MCP 输出已截断，原长 ${text.length} 字符）`
      : text;
  if (res.isError) throw new Error(clipped);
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

export class McpManager {
  private readonly clients = new Map<string, McpTransportClient>();
  private statuses: McpServerStatus[] = [];

  private getConfigPath(): string {
    return process.env.DABAI_MCP_CONFIG_PATH?.trim() || DEFAULT_CONFIG_PATH;
  }

  listServers(): McpServerStatus[] {
    return [...this.statuses];
  }

  async loadAndConnect(options?: { configPath?: string; fetcher?: McpFetcher }): Promise<McpServerStatus[]> {
    await this.disconnectAll();

    const configPath = options?.configPath || this.getConfigPath();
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

          for (const rt of remoteTools) {
            if (!rt.name) continue;
            const localName = `mcp__${cfg.id}__${rt.name}`;
            const riskTier = resolveRiskTier(cfg, rt.name);
            const activeClient = client;
            dynamicTools.push({
              name: localName,
              title: `${cfg.name || cfg.id} · ${rt.name}`,
              category: `mcp:${cfg.id}`,
              riskTier,
              description: rt.description?.trim() || `来自外部 MCP 服务「${cfg.name || cfg.id}」的工具 ${rt.name}`,
              parameters:
                rt.inputSchema && typeof rt.inputSchema === 'object'
                  ? rt.inputSchema
                  : { type: 'object', properties: {} },
              async execute(args) {
                const res = await activeClient.callTool(rt.name, args);
                return formatMcpResult(res);
              },
            });
          }

          nextStatuses.push({
            id: cfg.id,
            name: cfg.name || cfg.id,
            transport: cfg.transport,
            enabled: true,
            status: 'connected',
            toolCount: remoteTools.length,
          });
          console.log(`[dabai-mcp] 已连接 ${cfg.name || cfg.id} (${cfg.transport})，加载 ${remoteTools.length} 项工具`);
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
    const active = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(active.map((c) => c.close()));
    replaceDynamicTools('mcp__', []);
    this.statuses = [];
  }
}

export const mcpManager = new McpManager();

export function getDefaultMcpConfigPath(): string {
  return join(DEFAULT_CONFIG_PATH);
}
