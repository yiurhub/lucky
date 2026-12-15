/** Compiler face of dsh's client UI primitives.
 *
 *  The shipped runtime entry is the package's own source (`/src/client/index.ts`
 *  export), which the web build compiles. Type-checking that tree would put
 *  dsh's React 19 and Node-free assumptions into lucky's program, so the same
 *  specifier resolves to the package's published client declarations instead. */
export * from '@deepseek-ai/dsh-client-ui-primitives/client'
