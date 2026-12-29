import { once } from 'node:events';
import { ensureDataDirectory } from './config/data-path.js';
import { loadConfig } from './config/env.js';
import { createApp } from './server/app.js';

async function main(): Promise<void> {
  const config = loadConfig();
  await ensureDataDirectory(config.dataDir);
  await Promise.all([
    ensureDataDirectory(config.sessionsDir),
    ensureDataDirectory(config.skillsDir),
  ]);

  const app = createApp(config);
  const server = app.listen(config.port, '127.0.0.1');
  await once(server, 'listening');

  console.log(
    `[dabai-backend] listening on http://localhost:${config.port} (model=${config.llmModel}, apiKey=${config.llmApiKey ? 'configured' : 'missing'})`,
  );
}

main().catch((err) => {
  console.error('[dabai-backend] fatal startup error:', err);
  process.exit(1);
});
