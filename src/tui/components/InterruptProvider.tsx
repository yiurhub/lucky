import React, { useState, useContext, createContext, useCallback, useMemo, type FC } from "react";

// ── Interrupt types ──

export type InterruptData = AskInterrupt | ToolApprovalInterrupt;

export interface AskInterrupt {
  type: "ask";
  message: string;
  options: string[];
}

export interface ToolApprovalInterrupt {
  type: "tool_approval";
  approvals: Array<{
    toolCallId: string;
    toolName: string;
    args: Record<string, unknown>;
    riskLevel: "low" | "medium" | "high";
    reason: string;
  }>;
}

export type InterruptResolve =
  | { type: "ask"; value: { selected?: number; custom?: string } }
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
}

const InterruptActionsCtx = createContext<InterruptActions | null>(null);
const InterruptActiveCtx = createContext<InterruptActiveState | null>(null);
const InterruptDataCtx = createContext<InterruptData | null>(null);

// Ref-based setter to break the circular dependency (adapter → provider → adapter)
let _setInterruptData: ((data: InterruptData | null) => void) | null = null;

export function setInterruptDataGlobal(data: InterruptData | null): void {
  _setInterruptData?.(data);
}

export const InterruptProvider: FC<{
  onResolve: (resolve: InterruptResolve) => void;
  children: React.ReactNode;
}> = ({ onResolve, children }) => {
  const [isActive, setIsActive] = useState(false);
  const [resolvedSet, setResolvedSet] = useState<Set<string>>(new Set());
  const [resolvedLabelsMap, setResolvedLabelsMap] = useState<Map<string, string>>(new Map());
  const [interruptData, setInterruptData] = useState<InterruptData | null>(null);

  // Register the global setter so the adapter can push interrupt data
  _setInterruptData = setInterruptData;

  const setActive = useCallback((v: boolean) => {
    setIsActive(v);
    if (!v) setInterruptData(null);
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
    () => ({ isActive, setActive }),
    [isActive, setActive],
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

export function useInterruptData(): InterruptData | null {
  return useContext(InterruptDataCtx);
}
