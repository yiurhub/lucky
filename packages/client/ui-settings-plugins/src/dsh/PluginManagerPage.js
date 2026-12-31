// Runtime proxy to dsh's own PluginManagerPage source. Vite compiles the dsh
// TSX directly; the sibling .d.ts keeps tsc from type-checking dsh's
// React-19-typed sources inside lucky's React-18 program.
export { PluginManagerPage } from '@deepseek-ai/dsh-client-ui-plugin-manager/src/client/PluginManagerPage.tsx'
