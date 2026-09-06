import type { ModelInfo } from '@shared/types';
import { getApiBaseUrl } from './base';

/** List the Live2D model directories the backend finds under ~/.lucky/live2d/.
 *  Used by the persona modal's Live2D-model dropdown so the option list comes
 *  from the backend (single owner of the on-disk model tree), not the
 *  Electron main process's local IPC. Empty list on any failure — the
 *  dropdown just shows its default option. */
export async function listLive2dModels(): Promise<ModelInfo[]> {
  const base = await getApiBaseUrl();
  try {
    const res = await fetch(`${base}/api/v1/live2d/models`);
    if (!res.ok) throw new Error(`live2d models ${res.status}`);
    const body = (await res.json()) as { models?: ModelInfo[] };
    return body.models ?? [];
  } catch {
    return [];
  }
}
