import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { loadConfig } from './config/env.js';
import { createApp } from './server/app.js';

async function main(): Promise<void> {
  const config = loadConfig();
  await Promise.all([
    mkdir(config.sessionsDir, { recursive: true }),
    mkdir(config.skillsDir, { recursive: true }),
  ]);

  const app = createApp(config);

  serve(
    {
      fetch: app.fetch,
      port: config.port,
    },
    (info) => {
      console.log(
        `[dabai-backend] listening on http://localhost:${info.port} (model=${config.llmModel}, apiKey=${config.llmApiKey ? 'configured' : 'missing'})`,
      );
    },
  );
}

main().catch((err) => {
  console.error('[dabai-backend] fatal startup error:', err);
  process.exit(1);
});
