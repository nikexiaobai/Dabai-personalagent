import type { SandboxProviderType } from '@dabai/shared';
import { createE2BSandboxProvider } from './cloud/e2b.ts';
import { createDockerSandboxProvider } from './local/docker.ts';
import type { SandboxProvider } from './sandbox.ts';

export { normalizeSandboxPath, SANDBOX_WORKSPACE, type SandboxProvider } from './sandbox.ts';

export function createSandboxProvider(opts: {
  provider: SandboxProviderType;
  e2bApiKey: string;
  dockerImage: string;
}): SandboxProvider | null {
  if (opts.provider === 'off') return null;
  if (opts.provider === 'e2b') return createE2BSandboxProvider(opts.e2bApiKey);
  return createDockerSandboxProvider(opts.dockerImage);
}
