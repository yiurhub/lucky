// Pure resolution rules for the stage controller: expression definitions and
// motion group/index targeting. No pixi imports so tests cover the fallbacks
// without a renderer.

export interface RuntimeExpressionDef {
  Name: string
  File: string
}

export interface ConfiguredExpression {
  name: string
  file: string
}

/** Build the expression definitions registered with the runtime. Exact
 *  configured definitions win; otherwise configured names resolve against the
 *  model's own declared files (falling back to `${name}.exp3.json`) and any
 *  model-declared expressions not named in the config stay available. With
 *  neither, the model's own declarations are kept untouched. */
export function resolveExpressionDefinitions(
  configured: ConfiguredExpression[],
  expressionNames: string[],
  modelDefs: ReadonlyArray<{ Name?: string; File?: string }>,
): RuntimeExpressionDef[] {
  const own = modelDefs
    .filter((d): d is RuntimeExpressionDef =>
      typeof d.Name === 'string' && d.Name.length > 0 && typeof d.File === 'string' && d.File.length > 0)
    .map(d => ({ Name: d.Name, File: d.File }))
  if (configured.length > 0) {
    return configured
      .filter(d => d.name.length > 0 && d.file.length > 0)
      .map(d => ({ Name: d.name, File: d.file }))
  }
  if (expressionNames.length > 0) {
    const out: RuntimeExpressionDef[] = []
    const seen = new Set<string>()
    for (const name of expressionNames) {
      if (!name || seen.has(name)) continue
      seen.add(name)
      const declared = own.find(d => d.Name === name)
      out.push(declared ? { ...declared } : { Name: name, File: `${name}.exp3.json` })
    }
    for (const def of own) {
      if (seen.has(def.Name)) continue
      seen.add(def.Name)
      out.push(def)
    }
    return out
  }
  return own
}

/** Resolve a motion request against the model's real motion manager
 *  definitions. An empty or unknown group falls back to the first group that
 *  exists (loose motion files carry an empty group), and an out-of-range
 *  index falls back to that group's first motion; an omitted index stays
 *  undefined so the SDK starts a random motion. Returns null when the model
 *  exposes no motions at all. */
export function resolveMotionTarget(
  definitions: Record<string, unknown> | undefined,
  group: string,
  index?: number,
): { group: string; index: number | undefined } | null {
  const entries = Object.entries(definitions ?? {})
    .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]) && entry[1].length > 0)
  if (entries.length === 0) return null
  const exact = entries.find(([name]) => name === group)
  const chosen = exact ?? entries[0]
  const [resolvedGroup, motions] = chosen
  if (index === undefined) return { group: resolvedGroup, index: undefined }
  if (Number.isInteger(index) && index >= 0 && index < motions.length) {
    return { group: resolvedGroup, index }
  }
  return { group: resolvedGroup, index: 0 }
}
