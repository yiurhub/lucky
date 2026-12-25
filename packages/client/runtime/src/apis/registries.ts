// Registries API — the unified install-source list through the provider RPC.
import type { AdapterMeta, BackendEnvelope, ManageableSource } from '@lucky/contracts/types.js'
import { invokeEnvelope } from '@lucky/client-runtime/remote/index.js'

/** Every install source with its enabled flag, plus the adapter catalog the
 *  manage-sources modal's dropdown reads. */
export function registryCatalog(): Promise<BackendEnvelope<{ sources: ManageableSource[]; adapters: AdapterMeta[] }>> {
  return invokeEnvelope('registry.catalog')
}

/** Replace the user's overrides; returns the refreshed list. */
export async function setRegistries(sources: ManageableSource[]): Promise<ManageableSource[] | null> {
  const r = await invokeEnvelope<{ sources: ManageableSource[] }>('registry.setSources', { sources })
  return r.ok ? r.data.sources : null
}
