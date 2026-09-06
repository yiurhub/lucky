/** Live2D model3.json loader — main-process side.
 *
 *  Three concerns kept here because the backend doesn't expose them
 *  (no other client needs deep model introspection):
 *    - Resolve the .model3.json file for a persona id
 *    - Build the `live2d://<rel>` URL the renderer loads via PIXI
 *    - Parse motions / expressions / parts out of model3.json for the
 *      renderer's flyout UI (TTS buttons, expression picker, click hits)
 *
 *  Reads `~/.lucky/live2d/<persona>/**` directly via fs/promises — the
 *  main process already serves those files through the `live2d://`
 *  privileged scheme (protocol.ts), so owning the directory layout is
 *  consistent. Persona JSON itself comes over HTTP via personas.ts.
 */

import { readFile, readdir, access } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { MODEL_GLOBS, MODEL_SKIP_DIRS } from '@shared/app-config.js';
import type { Live2DModelResources, Persona, ModelInfo } from '@shared/types.js';
import { PATHS } from '../lucky-paths.js';

const MODEL_GLOB_RE = new RegExp('^' + MODEL_GLOBS[0].replace(/\./g, '\\.').replace(/\*/g, '[^/]+') + '$', 'i');

async function findModelInRoot(rootDir: string): Promise<string | null> {
  try {
    await access(rootDir);
  } catch {
    return null;
  }
  return walkForModel(rootDir, rootDir);
}

async function walkForModel(rootDir: string, currentDir: string): Promise<string | null> {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    if (e.isFile() && MODEL_GLOB_RE.test(String(e.name))) {
      return relative(rootDir, join(currentDir, String(e.name)))
        .split(sep)
        .join('/');
    }
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const name = String(e.name);
    if (MODEL_SKIP_DIRS.includes(name) || name.startsWith('.')) continue;
    const found = await walkForModel(rootDir, join(currentDir, name));
    if (found) return found;
  }
  return null;
}

export async function hasModel(personaId: string): Promise<boolean> {
  return (await getModelUrl(personaId)) !== null;
}

/** Resolve an arbitrary `live2d_model` value (a model dir name or a path
 *  under ~/.lucky/live2d) to a live2d:// URL. Same directory walk as
 *  getModelUrl, but for raw input — the persona editor's live preview
 *  calls this before the persona is saved. */
export async function resolveModelUrl(value: string): Promise<string | null> {
  if (!value) return null;
  const rel = await findModelInRoot(join(PATHS.live2d, value));
  if (!rel) return null;
  return `live2d://${value}/${rel}`;
}

/** Build the live2d:// URL the renderer loads.  Persona.live2d_model wins;
 *  otherwise scan ~/.lucky/live2d/<personaId>/.  Returns null when the
 *  persona has no installed model — the renderer then hides the stage. */
export async function getModelUrl(personaId: string): Promise<string | null> {
  // We only need the persona's live2d_model field; one targeted read keeps
  // this resolver independent of personas.ts (no HTTP hop in main process).
  let live2dModel: string | undefined;
  try {
    const raw = await readFile(PATHS.persona(personaId), 'utf-8');
    const p = JSON.parse(raw) as Persona;
    live2dModel = p.live2d_model;
  } catch {
    return null;
  }
  if (live2dModel) {
    const rel = await findModelInRoot(join(PATHS.live2d, live2dModel));
    if (rel) return `live2d://${live2dModel}/${rel}`;
  }
  const rel = await findModelInRoot(join(PATHS.live2d, personaId));
  if (!rel) return null;
  return `live2d://${personaId}/${rel}`;
}

interface Model3Json {
  FileReferences?: {
    DisplayInfo?: string;
    Expressions?: Array<{ Name?: string; File?: string }>;
    Motions?: Record<string, Array<{ File?: string }>>;
  };
}

async function getModelDescriptor(
  personaId: string
): Promise<{ path: string; json: Model3Json; persona: Persona } | null> {
  let persona: Persona;
  try {
    const raw = await readFile(PATHS.persona(personaId), 'utf-8');
    persona = JSON.parse(raw) as Persona;
  } catch {
    return null;
  }
  const root = persona.live2d_model ? join(PATHS.live2d, persona.live2d_model) : join(PATHS.live2d, personaId);
  const rel = await findModelInRoot(root);
  if (!rel) return null;
  const path = join(root, rel);
  return { path, json: JSON.parse(await readFile(path, 'utf-8')) as Model3Json, persona };
}

/** Loose `*.exp3.json` / `*.motion3.json` files dropped next to the
 *  model3.json. The FileReferences.Expressions/Motions keys are optional, so
 *  models packaged without them (resource files present but never listed)
 *  would otherwise look empty to the flyout — scan the folder as a fallback.
 *  `suffix` already includes the leading dot (e.g. `.exp3.json`). */
async function listLooseFiles(modelDir: string, suffix: string): Promise<string[]> {
  try {
    const entries = await readdir(modelDir, { withFileTypes: true });
    const re = new RegExp(suffix.replace(/\./g, '\\.') + '$', 'i');
    return entries
      .filter((e) => e.isFile() && re.test(e.name))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

export async function getModelResources(personaId: string): Promise<Live2DModelResources> {
  const descriptor = await getModelDescriptor(personaId);
  if (!descriptor) return { motions: [], expressions: [], parts: [] };
  const refs = descriptor.json.FileReferences;
  const modelDir = dirname(descriptor.path);
  let motions = Object.entries(refs?.Motions ?? {}).flatMap(([group, items]) =>
    (items ?? []).map((motion, index) => ({
      group,
      index,
      label: group || motion.File?.replace(/\.motion3\.json$/i, '') || `motion ${index + 1}`,
    }))
  );
  let expressions = (refs?.Expressions ?? [])
    .map((expression) => ({
      name: expression.Name || expression.File?.replace(/\.exp3\.json$/i, '') || '',
      file: expression.File || '',
    }))
    .filter((expression) => expression.name.length > 0 && expression.file.length > 0);
  // Fallback for models that omit the optional FileReferences keys: surface
  // the resource files actually on disk so the flyout isn't blank.
  if (motions.length === 0) {
    const files = await listLooseFiles(modelDir, '.motion3.json');
    motions = files.map((file, index) => ({ group: '', index, label: file.replace(/\.motion3\.json$/i, '') }));
  }
  if (expressions.length === 0) {
    const files = await listLooseFiles(modelDir, '.exp3.json');
    expressions = files.map((file) => ({ name: file.replace(/\.exp3\.json$/i, ''), file }));
  }
  let parts: Array<{ id: string; name?: string }> = [];
  if (refs?.DisplayInfo) {
    try {
      const display = JSON.parse(await readFile(join(dirname(descriptor.path), refs.DisplayInfo), 'utf-8')) as {
        Parts?: Array<{ Id?: string; Name?: string }>;
      };
      parts = (display.Parts ?? [])
        .filter((part): part is { Id: string; Name?: string } => typeof part.Id === 'string' && part.Id.length > 0)
        .map((part) => ({ id: part.Id, ...(part.Name ? { name: part.Name } : {}) }));
    } catch {
      /* optional display info */
    }
  }
  return { motions, expressions, parts };
}

/** Enumerate every installed Live2D model under ~/.lucky/live2d/. Used
 *  by the persona-create-modal's model picker; the backend equivalent
 *  (`GET /api/v1/live2d/models`) only returns the id+name list — we
 *  re-resolve URLs here to know which dirs actually have a model3.json. */
export async function listAvailableModels(): Promise<ModelInfo[]> {
  try {
    const dirs = await readdir(PATHS.live2d, { withFileTypes: true });
    const out: ModelInfo[] = [];
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const url = await getModelUrl(d.name);
      if (url) out.push({ id: d.name, name: d.name });
    }
    return out;
  } catch {
    return [];
  }
}
