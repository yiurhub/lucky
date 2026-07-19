export type FocusNavOptions = { enabled?: boolean; onDownAtBottom?: () => void; [key: string]: any };
export function useFocusNav(count: number, options?: FocusNavOptions): [number, (n: number) => void, any] {
  return [0, () => {}, { idx: 0 }];
}
