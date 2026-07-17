/** `react/compiler-runtime` ships the `c` slot-memoisation helper at runtime
 *  (React 19.2+), but `@types/react` does not declare it. The verbatim CC
 *  StructuredDiff files are React-Compiler output that imports `{ c as _c }`,
 *  so declare the export here for tsc — the runtime import resolves to the
 *  real module. */
declare module "react/compiler-runtime" {
  export function c(size: number): any[];
}
