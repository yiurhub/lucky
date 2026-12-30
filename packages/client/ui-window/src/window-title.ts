/** The window title the shell passes in the document URL (`?title=`). Every
 *  standard window carries its declared preset/manifest title there; absent in
 *  a plain browser tab or a chrome-less document. */
export function windowTitle(search: string): string | undefined {
  const title = new URLSearchParams(search).get('title')
  return title === null || title === '' ? undefined : title
}
