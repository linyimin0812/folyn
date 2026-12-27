import { createAdapter, type CliAdapter } from '@folyn/cli-adapter';

// Keep Pi's RPC child alive between turns. Resume IDs belong to the store.
const adapters = new Map<string, CliAdapter>();

export function getAdapterForSession(sessionId: string, id: string): CliAdapter {
  const existing = adapters.get(sessionId);
  if (existing) {
    if (existing.id !== id) throw new Error('CLI session belongs to another adapter');
    return existing;
  }
  const adapter = createAdapter(id);
  adapters.set(sessionId, adapter);
  return adapter;
}

export async function releaseAdapter(sessionId: string) {
  const adapter = adapters.get(sessionId);
  adapters.delete(sessionId);
  await adapter?.stop();
}
