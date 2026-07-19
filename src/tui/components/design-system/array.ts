export function intersperse<T, S>(items: T[], separator: (index: number) => S): Array<T | S> {
  const out: Array<T | S> = [];
  for (let i = 0; i < items.length; i++) {
    if (i > 0) out.push(separator(i));
    out.push(items[i]);
  }
  return out;
}

export function count<T>(arr: readonly T[], pred: (x: T) => unknown): number {
  let n = 0;
  for (const x of arr) n += +!!pred(x);
  return n;
}

export function uniq<T>(xs: Iterable<T>): T[] {
  return [...new Set(xs)];
}
