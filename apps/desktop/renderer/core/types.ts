export interface ChatMessage {
  id: string;
  role: 'user' | 'ai';
  text: string;
  createdAt: number;
  /** Bubble router. `'tool'` marks a tool-status card; `'thinking'` marks a
   *  dsh Think row (committed reasoning phase — see `think`). The overlay
   *  renders both through the same bubble path as a prose reply. */
  kind?: 'tool' | 'thinking';
  /** Accumulated chain-of-thought text, only set on `kind: 'thinking'`.
   *  The store commits the live reasoning phase into a message when it
   *  retires (first prose token / tool call / stream end), so the Think
   *  row keeps its chronological slot as an old bubble instead of
   *  vanishing. */
  think?: string;
  /** Raw HTML payload rendered as an animated bubble (bypasses the markdown
   *  text path). Tool-status bubbles use this for a macOS-style spinner /
   *  checkmark instead of "执行中… / ✓ 完成" text. Produced by
   *  `toolBubbleAnime`, so the markup is trusted and the tool name escaped. */
  anime?: string;
}

export interface ToastMsg {
  id: string;
  text: string;
  expiresAt: number;
  /** If set, the toast renders a "重试" button that calls this on click. */
  onRetry?: () => void;
  /** 0..1 progress; when set, ToastItem renders an animated bar below the
   *  text and updates on every patch (used for the voice model download). */
  progress?: number;
  /** Toast visual variant. `'compaction-progress'` shows an animated
   *  shimmer bar; `'compaction-done'` shows the full summary text
   *  in an expandable area below the header; `'success'` swaps the
   *  warning glyph for a check. Absent = default toast. */
  kind?: 'compaction-progress' | 'compaction-done' | 'success';
  /** Full compaction summary text, only set on `kind: 'compaction-done'`. */
  summary?: string;
}
