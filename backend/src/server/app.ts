import cors from 'cors';
import express, { type ErrorRequestHandler, type Express } from 'express';
import type { AppConfig } from '../config/env.js';
import { createApi } from './api.js';

const localHosts = ['localhost', '127.0.0.1', '[::1]'];

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  // 不能把 JSON 解析错误、文件内容或路径直接回传给客户端。
  if (error.status === 400) return res.status(400).send('请求路径或 JSON 格式有误');
  if (error.status === 413) return res.status(413).send('请求体超过 1 MiB');
  if (error.status === 415) return res.status(415).send('不支持此请求格式');
  res.status(500).send('操作失败，请检查本地数据文件和读写权限');
};

export function createApp(config: AppConfig): Express {
  const app = express();
  app.disable('x-powered-by');
  app.enable('case sensitive routing');
  app.enable('strict routing');

  // 该单用户服务可以读写本机数据。仅接受本机页面和本机客户端的请求。
  const origins = new Set(localHosts.flatMap((host) => [
    `http://${host}:5173`, `http://${host}:${config.port}`,
  ]));
  app.use((req, res, next) => {
    const origin = req.get('Origin');
    if (!localHosts.includes(req.hostname) || (origin && !origins.has(origin))) {
      return res.status(403).send('不允许从此地址访问本地助理');
    }
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(cors({ origin: true, methods: ['GET', 'HEAD', 'PUT', 'POST', 'DELETE'] }));

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      model: config.llmModel,
      modelConfigured: config.llmApiKey.length > 0,
      workspaceDir: config.workspaceDir,
    });
  });

  app.use('/api', createApi(config));
  app.use((_req, res) => {
    res.status(404).type('text').send('404 Not Found');
  });
  app.use(handleError);

  return app;
}
