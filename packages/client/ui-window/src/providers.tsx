/** Per-document providers shared by the windows that need the stores and the
 *  query cache. One query client per document, so the console and agents
 *  windows share the cache instead of forking it. */

import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StoresProvider } from '@lucky/client-runtime/stores/index.js'

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5000, retry: 1 } },
})

export function WindowProviders({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <StoresProvider>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </StoresProvider>
  )
}
