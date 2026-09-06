// className scoper for the settings panels' CSS modules. Each panel module
// keeps the original sheet's class text, so elements can keep their class
// lists verbatim; m() swaps the module's own tokens for their hashed names
// and leaves every other token (global chrome, primitives) untouched.
export function makeScoped(styles: Record<string, string>): (cls: string) => string {
  const cache = new Map<string, string>();
  return (cls: string): string => {
    let out = cache.get(cls);
    if (out === undefined) {
      out = cls
        .split(/\s+/)
        .map((t) => styles[t] ?? t)
        .join(' ');
      cache.set(cls, out);
    }
    return out;
  };
}
