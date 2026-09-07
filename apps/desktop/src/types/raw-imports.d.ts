/** Vite `?raw` suffix — inlines the imported file's content as a string. */
declare module '*?raw' {
  const content: string;
  export default content;
}
