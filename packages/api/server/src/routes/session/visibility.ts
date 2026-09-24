/** Which sessions the console lists — the rule the sessions route applies to
 *  dsh's own list, kept beside the route and free of its imports so it can be
 *  checked on its own.
 *
 *  Every session that has had a turn is a row. A session with none yet (dsh's
 *  own `sessionListMetadata.blank` bit) is a seat rather than a row, and dsh
 *  presents it only while it is the current one. For lucky two things make it
 *  current: it IS the bound seat, or lucky created it here — every console
 *  create carries a persona and that binding lands in config.json's personas
 *  map (session/config.ts). A blank session that is neither was opened in dsh's
 *  own window and left behind: it never becomes an empty row in the console. */
export function isVisibleSession(
  row: { id: string; blank: boolean; active: boolean },
  bindings: Readonly<Record<string, string | undefined>>,
): boolean {
  return !row.blank || row.active || bindings[row.id] !== undefined
}
