import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';
import { ToolOutput } from './output.js';

function isPublic(address: string): boolean {
  if (!isIP(address) || address.includes('%')) return false;
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3));
}

// 在建立连接时解析并校验全部地址，避免二次解析造成 DNS 重绑定，保留原始 Host 和 TLS SNI。
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true }, (error, addresses) => {
    if (error) return callback(error, '');
    const [first] = addresses;
    if (!first || addresses.some(({ address }) => !isPublic(address))) {
      return callback(new Error('只允许访问公网地址'), '');
    }
    if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};

export async function webFetch(input: string, signal: AbortSignal): Promise<string> {
  const url = new URL(input);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('仅支持不含凭据的 HTTP 或 HTTPS 地址');
  }
  // 直接传入 IP 时 Node 不调用 lookup，需要单独校验。
  if (/(^|\.)(localhost|local)\.?$/i.test(host) || (isIP(host) && !isPublic(host))) {
    throw new Error('只允许访问公网地址');
  }

  const stop = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const client = url.protocol === 'https:' ? https : http;
  return new Promise<string>((resolve, reject) => {
    const request = client.get(url, { agent: false, lookup: publicLookup, signal: stop }, (response) => {
      const status = response.statusCode ?? 0;
      response.on('error', reject);
      // Node 的 HTTP 客户端默认不跟随重定向。
      if (status < 200 || status >= 300) {
        response.destroy();
        reject(new Error('HTTP ' + status));
        return;
      }
      const body = new ToolOutput();
      response.on('data', (chunk: Buffer) => {
        if (body.append(chunk)) {
          resolve(body.text());
          response.destroy();
        }
      });
      response.on('end', () => resolve(body.text()));
    });
    request.on('error', (error) => reject(stop.aborted ? new Error('网页请求超时') : error));
  });
}
