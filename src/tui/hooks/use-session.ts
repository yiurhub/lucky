export type Session = { id: string; persona?: string; model?: string };
export function useSession(): { currentSession: Session | null; switchSession: (id: string) => void; newSession: () => void } {
  return { currentSession: { id: "main" }, switchSession: () => {}, newSession: () => {} };
}
