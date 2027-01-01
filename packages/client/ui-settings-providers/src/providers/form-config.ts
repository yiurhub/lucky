// react-query layer for the provider source's add-provider form vocabulary —
// wire formats, vendor categories and Anthropic auth slots with the labels
// the source extracts from its own app.
import { useQuery } from '@tanstack/react-query'
import type { ProviderFormConfig } from '@lucky/providers/presets.js'
import { providerFormConfig } from '@lucky/client-runtime/apis/providers.js'

const FORM_CONFIG_KEY = ['providerFormConfig'] as const

/** Form vocabulary extracted by the provider source; undefined until it lands
 *  or when no source supplies it. Disabled while the form is closed. */
export function useProviderFormConfig(enabled: boolean): ProviderFormConfig | undefined {
  const query = useQuery({
    queryKey: FORM_CONFIG_KEY,
    queryFn: providerFormConfig,
    staleTime: 60_000,
    retry: 1,
    enabled,
  })
  return query.data ?? undefined
}
