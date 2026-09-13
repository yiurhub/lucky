// Mirrored verbatim from dsh
// `@deepseek-ai/dsh-client-ui-conversation/src/client/context-occupancy.ts`
// (0.1.5-rc.2). The published package ships only `lib/`, and the runtime half
// is a `window.__ModuleLoader__` bundle that does not export this function —
// the `./src/*` subpath its package.json advertises resolves to files that
// are not in the tarball. Kept byte-identical so a dsh bump is a diff away.

import type { ContextPressureProjection } from '@deepseek-ai/dsh-token-meter/client';

/** Context usage rendered by conversation and Chat status surfaces. */
export interface ContextOccupancy {
  percent: number;
  usedTokens: number;
  contextWindow: number;
}

/**
 * Resolve bounded display occupancy from independently updated pressure fields.
 * @param pressure - latest token-meter projection.
 * @returns occupancy, or null until numerator and capacity are known.
 */
export function contextOccupancy(pressure: ContextPressureProjection | undefined): ContextOccupancy | null {
  const usedTokens = pressure?.projectedTokens ?? pressure?.pressureTokens;
  if (usedTokens === undefined || pressure?.contextWindow === undefined) return null;
  return {
    percent: Math.min(100, Math.round((usedTokens / pressure.contextWindow) * 100)),
    usedTokens,
    contextWindow: pressure.contextWindow,
  };
}
