import { getWebSearchVaultConfig } from '../../vault/secrets.ts';
import {
  assertSafePublicUrl,
  sanitizeHtmlToText,
  wrapUntrustedWebContent,
  type DnsResolver,
} from '../guards/web.ts';
import type { AgentTool } from '../types.ts';

const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export type WebFetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;

async function readLimitedText(res: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, maxBytes);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      const remain = maxBytes - total;
      if (remain <= 0) {
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value.byteLength > remain ? value.subarray(0, remain) : value);
      total += Math.min(value.byteLength, remain);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

/**
 * 带逐跳 SSRF 校验的安全网页抓取（禁止 302 跳转到本机/内网地址）
 */
export async function safeFetchWebPage(
  rawUrl: string,
  options?: {
    maxChars?: number;
    fetcher?: WebFetcher;
    resolveDns?: boolean;
    dnsLookup?: DnsResolver;
  },
): Promise<{ finalUrl: string; text: string }> {
  const fetcher = options?.fetcher ?? fetch;
  let current = await assertSafePublicUrl(rawUrl, {
    resolveDns: options?.resolveDns,
    dnsLookup: options?.dnsLookup,
  });

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const res = await fetcher(current.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DabaiGuardedReader/0.4)',
        Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`重定向响应缺少 Location (${res.status})`);
      if (hop === MAX_REDIRECTS) throw new Error('网页重定向次数过多，已中止抓取');
      const nextUrl = new URL(loc, current).toString();
      current = await assertSafePublicUrl(nextUrl, {
        resolveDns: options?.resolveDns,
        dnsLookup: options?.dnsLookup,
      });
      continue;
    }

    if (!res.ok) {
      throw new Error(`抓取网页失败 (HTTP ${res.status})`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/') &&
      !contentType.includes('html') &&
      !contentType.includes('json') &&
      !contentType.includes('xml')
    ) {
      throw new Error(`不支持的网页内容类型：${contentType}`);
    }

    const rawBody = await readLimitedText(res);
    const cleaned = contentType.includes('json') || contentType.includes('text/plain')
      ? rawBody.trim().slice(0, options?.maxChars ?? 6000)
      : sanitizeHtmlToText(rawBody, options?.maxChars ?? 6000);

    return { finalUrl: current.toString(), text: cleaned };
  }

  throw new Error('抓取网页超时或重定向异常');
}

interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

function parseDuckDuckGoHtml(html: string, limit: number): SearchHit[] {
  const hits: SearchHit[] = [];
  const linkRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<(?:a|div)[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi;

  const snippets: string[] = [];
  let sm: RegExpExecArray | null;
  while ((sm = snippetRe.exec(html)) !== null) {
    snippets.push(sanitizeHtmlToText(sm[1], 240));
  }

  let lm: RegExpExecArray | null;
  let idx = 0;
  while ((lm = linkRe.exec(html)) !== null && hits.length < limit) {
    let href = lm[1].replace(/&amp;/g, '&');
    try {
      const u = new URL(href, 'https://html.duckduckgo.com');
      const uddg = u.searchParams.get('uddg');
      if (uddg) href = uddg;
    } catch {
      // keep raw href
    }
    const title = sanitizeHtmlToText(lm[2], 140);
    if (title && /^https?:\/\//i.test(href)) {
      hits.push({ title, url: href, snippet: snippets[idx] ?? '' });
    }
    idx += 1;
  }
  return hits;
}

export async function runWebSearch(
  query: string,
  limit = 5,
  options?: { fetcher?: WebFetcher; tavilyApiKey?: string; braveApiKey?: string },
): Promise<{ provider: string; hits: SearchHit[] }> {
  const fetcher = options?.fetcher ?? fetch;
  const vault = getWebSearchVaultConfig();
  const tavilyKey = options?.tavilyApiKey ?? vault.tavilyApiKey;
  const braveKey = options?.braveApiKey ?? vault.braveApiKey;
  const count = Math.min(Math.max(Math.round(limit) || 5, 1), 8);

  if (tavilyKey) {
    const res = await fetcher('https://api.tavily.com/search', {
      method: 'POST',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: tavilyKey, query, max_results: count, search_depth: 'basic' }),
    });
    if (!res.ok) throw new Error(`Tavily 搜索失败 (${res.status})`);
    const data = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
    return {
      provider: 'tavily',
      hits: (data.results ?? []).slice(0, count).map((r) => ({
        title: (r.title || '').trim(),
        url: (r.url || '').trim(),
        snippet: (r.content || '').trim().slice(0, 260),
      })),
    };
  }

  if (braveKey) {
    const res = await fetcher(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`,
      {
        method: 'GET',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { 'X-Subscription-Token': braveKey, Accept: 'application/json' },
      },
    );
    if (!res.ok) throw new Error(`Brave 搜索失败 (${res.status})`);
    const data = (await res.json()) as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
    return {
      provider: 'brave',
      hits: (data.web?.results ?? []).slice(0, count).map((r) => ({
        title: (r.title || '').trim(),
        url: (r.url || '').trim(),
        snippet: sanitizeHtmlToText(r.description || '', 260),
      })),
    };
  }

  const res = await fetcher(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    method: 'GET',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DabaiSearch/0.4)' },
  });
  if (!res.ok) throw new Error(`联网搜索失败 (${res.status})`);
  const html = await readLimitedText(res, 512 * 1024);
  return { provider: 'duckduckgo', hits: parseDuckDuckGoHtml(html, count) };
}

export const webSearchTool: AgentTool = {
  name: 'web_search',
  title: '联网搜索',
  category: 'web',
  riskTier: 'L0',
  description: '联网检索公开资料与最新信息（返回结果自动经防注入隔离包装）',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '搜索关键词' },
      limit: { type: 'number', description: '返回条数（1~8，默认 5）' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  async execute(args) {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) throw new Error('缺少搜索关键词 query');
    const limit = typeof args.limit === 'number' ? args.limit : 5;
    const { provider, hits } = await runWebSearch(query, limit);
    if (hits.length === 0) return `未检索到与“${query}”相关的公开网页结果（引擎：${provider}）。`;
    const body = hits
      .map((h, i) => `${i + 1}. ${h.title}\n   URL: ${h.url}${h.snippet ? `\n   摘要: ${h.snippet}` : ''}`)
      .join('\n\n');
    return wrapUntrustedWebContent(`web_search:${provider}:${query}`, body);
  },
};

export const webFetchTool: AgentTool = {
  name: 'web_fetch',
  title: '抓取网页',
  category: 'web',
  riskTier: 'L0',
  description: '读取指定公开网页的正文文本（内置 SSRF 私网拦截与防 Prompt Injection 消毒包装）',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '公开的 http/https 网址' },
      maxChars: { type: 'number', description: '最大返回字符数（默认 5000，上限 10000）' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  async execute(args) {
    const url = typeof args.url === 'string' ? args.url.trim() : '';
    if (!url) throw new Error('缺少 url 参数');
    const maxChars = Math.min(Math.max(Number(args.maxChars) || 5000, 500), 10_000);
    const { finalUrl, text } = await safeFetchWebPage(url, { maxChars });
    return wrapUntrustedWebContent(finalUrl, text);
  },
};

export const webTools: AgentTool[] = [webSearchTool, webFetchTool];
