import { createSandboxProvider, type SandboxProvider } from '@dabai/runner';
import { getSandboxVaultConfig } from '../../vault/secrets.ts';

let cachedSandboxProvider: SandboxProvider | null | undefined;

export function getSandboxProvider(): SandboxProvider | null {
  if (cachedSandboxProvider === undefined) {
    cachedSandboxProvider = createSandboxProvider(getSandboxVaultConfig());
  }
  return cachedSandboxProvider;
}
