/** The consolidated dsh token stylesheet and every input it was read from. */
export interface DshTokenSheets {
  readonly css: string
  readonly files: readonly string[]
}

/**
 * Read the dsh design-token sheets out of the installed theme package's client bundle.
 * @returns The stylesheet text plus its source files.
 */
export function dshTokenSheets(): DshTokenSheets
