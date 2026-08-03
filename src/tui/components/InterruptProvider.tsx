import React, { useState, useContext, createContext, useCallback, useMemo, useSyncExternalStore, type FC } from "react";

// ── Interrupt types ──

/** One question in a CC-parity multi-question ask. Mirrors the upstream
 *  `AskUserQuestionTool` question shape; `multiSelect` is optional here (the
 *  backend omits it) and normalised to `false` at the render boundary. */
export interface AskQuestion {
  question: string;
  header: string;
  options: Array<{ label: string; description?: string; preview?: string }>;
  multiSelect?: boolean;
}

export type InterruptData = AskInterrupt | ToolApprovalInterrupt;

export interface AskInterrupt {
  type: "ask";
  /** CC-parity multi-question set. Matches the upstream `AskUserQuestionTool`
   *  shape verbatim — 1–4 questions, each with 2–4 options of `{label,
   *  description?, preview?}` and an optional `multiSelect` flag. Single-
   *  question asks ride as a one-element `questions` array. */
  questions: AskQuestion[];
}

export interface ToolApprovalInterrupt {
  type: "tool_approval";
  approvals: Array<{
    toolCallId: string;
    toolName: string;
    args: Record<string, unknown>;
    riskLevel: "low" | "medium" | "high";
    reason: string;
    /** Precomputed unified-diff preview for mutating file tools. */
    diff?: string;
    /** False ⇒ the "don't ask again" option is suppressed. */
    canAlwaysAllow?: boolean;
  }>;
}

export type InterruptResolve =
  | { type: "ask"; value: { answers: Record<string, string> } }
  | { type: "tool_approval"; value: {
      behavior: "allow" | "deny";
      option?: "accept-once" | "accept-session" | "reject";
      destination?: "userSettings" | "projectSettings" | "localSettings" | "session";
      feedback?: string;
    } };

// ── InterruptRenderer props (used by InterruptRenderer.tsx) ──

export interface InterruptRendererProps {
  data: InterruptData;
  onResolve: (resolve: InterruptResolve) => void;
  onActiveChange: (active: boolean) => void;
  /** Fires once on mount — used by ToolCallCard to flip `askInFlight=true`
   *  so GlobalInterrupt suppresses tool_approval overlays. */
  onMount?: () => void;
}

// ── Context: split by concern ──

interface InterruptActions {
  onResolve: (resolve: InterruptResolve) => void;
  resolvedIds: ReadonlySet<string>;
  /** toolCallId → user-visible label of the choice (e.g. "Option A", "custom text") */
  resolvedLabels: ReadonlyMap<string, string>;
  markResolved: (toolCallId: string, label: string) => void;
}

interface InterruptActiveState {
  isActive: boolean;
  setActive: (v: boolean) => void;
  /** ToolCallCard sets this while the ask picker is mounted; the
   *  GlobalInterrupt suppresses tool_approval overlays while true so a
   *  write approval never renders above an in-flight ask. */
  askInFlight: boolean;
  setAskInFlight: (v: boolean) => void;
}

const InterruptActionsCtx = createContext<InterruptActions | null>(null);
const InterruptActiveCtx = createContext<InterruptActiveState | null>(null);
const InterruptDataCtx = createContext<InterruptData | null>(null);

// Ref-based setter to break the circular dependency (adapter → provider → adapter).
// Bump a monotonic counter alongside the data so the consumer's
// useSyncExternalStore subscription always sees a changed snapshot — React 18
// batches external setState calls and the runtime's _notifySubscribers may
// not flush before GlobalInterrupt subscribes, leaving the InterruptProvider
// state stale. The counter is the CC-parity "queue length changed" signal.
let _setInterruptData: ((data: InterruptData | null) => void) | null = null;
export let _interruptVersion = 0;
export const _versionListeners = new Set<() => void>();

export function setInterruptDataGlobal(data: InterruptData | null): void {
  _setInterruptData?.(data);
  _interruptVersion++;
  for (const l of _versionListeners) l();
}

/** Build `InterruptData` from an `approval:pending` payload's approvals list
 *  (the same shape an `interrupt` StreamChunk carries). An all-ask batch
 *  becomes the ask surface; anything else becomes a tool-approval prompt.
 *  Used by the bus-driven approval surfacing (subagent / cron / task), which
 *  has no stream chunk to route through the chat adapter's toInterruptData. */
export function interruptDataFromApprovals(approvals: unknown[]): InterruptData | null {
  if (!Array.isArray(approvals) || approvals.length === 0) return null;
  if (approvals.every((a: any) => a && a.toolName === "ask")) {
    const questions = (approvals as any[])[0]?.args?.questions ?? [];
    return { type: "ask", questions: Array.isArray(questions) ? questions : [] };
  }
  return {
    type: "tool_approval",
    approvals: approvals.map((a: any) => ({
      toolCallId: String(a?.toolCallId ?? ""),
      toolName: String(a?.toolName ?? "tool"),
      args: (a?.args ?? {}) as Record<string, unknown>,
      riskLevel: (a?.riskLevel ?? "medium") as "low" | "medium" | "high",
      reason: String(a?.reason ?? ""),
      ...(typeof a?.diff === "string" ? { diff: a.diff } : {}),
      ...(typeof a?.canAlwaysAllow === "boolean" ? { canAlwaysAllow: a.canAlwaysAllow } : {}),
    })),
  };
}

export const InterruptProvider: FC<{
  onResolve: (resolve: InterruptResolve) => void;
  children: React.ReactNode;
}> = ({ onResolve, children }) => {
  const [isActive, setIsActive] = useState(false);
  const [askInFlight, setAskInFlight] = useState(false);
  const [resolvedSet, setResolvedSet] = useState<Set<string>>(new Set());
  const [resolvedLabelsMap, setResolvedLabelsMap] = useState<Map<string, string>>(new Map());
  const [interruptData, setInterruptData] = useState<InterruptData | null>(null);

  // CC parity: subscribe to the version counter so external setInterruptDataGlobal
  // calls (from the async generator, outside React's render cycle) force this
  // provider to re-render. Without this, React 18 batches the external setState
  // and the context value stays stale — children like GlobalInterrupt never see
  // the new interrupt data.
  useSyncExternalStore(
    (l) => { _versionListeners.add(l); return () => { _versionListeners.delete(l); }; },
    () => _interruptVersion,
    () => _interruptVersion,
  );

  // Register the global setter via useEffect (not during render) so it's
  // guaranteed to be set after the component mounts, not racing with the
  // adapter's first call from the async generator.
  React.useEffect(() => {
    _setInterruptData = setInterruptData;
    return () => { _setInterruptData = null; };
  }, [setInterruptData]);

  // `setActive` only toggles the display flag — it must NOT clear
  // `interruptData`. The async generator owns interruptData: it sets the
  // next approval's data via setInterruptDataGlobal BEFORE the renderer
  // mounts, and clears it via streamAgent when the whole interrupt chain
  // resolves. A renderer unmounting (its useEffect cleanup) fires in tree
  // order AFTER the next approval's mount effect — so clearing data here
  // would clobber approval #2's data with approval #1's unmount, unmounting
  // #2's card and hanging the turn on the second approval.
  const setActive = useCallback((v: boolean) => {
    setIsActive(v);
  }, []);
  const markResolved = useCallback((id: string, label: string) => {
    setResolvedSet((prev) => new Set(prev).add(id));
    setResolvedLabelsMap((prev) => new Map(prev).set(id, label));
  }, []);

  const actions = useMemo<InterruptActions>(
    () => ({ onResolve, resolvedIds: resolvedSet, resolvedLabels: resolvedLabelsMap, markResolved }),
    [onResolve, resolvedSet, resolvedLabelsMap, markResolved],
  );

  const activeState = useMemo<InterruptActiveState>(
    () => ({ isActive, setActive, askInFlight, setAskInFlight }),
    [isActive, setActive, askInFlight],
  );

  return (
    <InterruptActionsCtx.Provider value={actions}>
      <InterruptActiveCtx.Provider value={activeState}>
        <InterruptDataCtx.Provider value={interruptData}>
          {children}
        </InterruptDataCtx.Provider>
      </InterruptActiveCtx.Provider>
    </InterruptActionsCtx.Provider>
  );
};

// ── Hooks ──

export function useInterruptActions(): InterruptActions {
  const ctx = useContext(InterruptActionsCtx);
  if (!ctx) throw new Error("useInterruptActions must be used within InterruptProvider");
  return ctx;
}

export function useInterruptActive(): boolean {
  const state = useContext(InterruptActiveCtx);
  if (!state) throw new Error("useInterruptActive must be used within InterruptProvider");
  return state.isActive;
}

export function useSetInterruptActive(): (v: boolean) => void {
  const state = useContext(InterruptActiveCtx);
  if (!state) throw new Error("useSetInterruptActive must be used within InterruptProvider");
  return state.setActive;
}

/** True while the ask picker is mounted (any tool part with
 *  `interactive: "ask"` still has `done=false`). Used by GlobalInterrupt
 *  to suppress tool_approval overlays that would otherwise render on
 *  top of the ask picker. */
export function useAskInFlight(): boolean {
  const state = useContext(InterruptActiveCtx);
  return state?.askInFlight ?? false;
}

export function useSetAskInFlight(): (v: boolean) => void {
  const state = useContext(InterruptActiveCtx);
  if (!state) throw new Error("useSetAskInFlight must be used within InterruptProvider");
  return state.setAskInFlight;
}

export function useInterruptData(): InterruptData | null {
  return useContext(InterruptDataCtx);
}