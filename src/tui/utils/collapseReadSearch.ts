/** CC `utils/collapseReadSearch.ts` 1:1 port — the read/search collapse pass
 *  that runs over the thread before rendering (CC runs it in `Messages.tsx`).
 *
 *  Lucky adapts CC's per-block message model to its row model: a whole
 *  assistant message is a collapse candidate only when EVERY content part is
 *  a collapsible tool call (Read / Grep / Glob / read-class Bash) — mixed
 *  messages (text + tool calls) render flat. Consecutive candidate messages
 *  accumulate into one group (CC's cross-message grouping), summarised as
 *  "Read N files, Searched for N patterns, Listed N directories" with a
 *  latest-path ⎿ hint while active. A group is broken by any other message.
 *
 *  Rules verbatim from CC:
 *   - Reads count UNIQUE file paths (fall back to operation count for
 *     path-less bash reads); searches/lists count operations.
 *   - Bash classification is `isSearchOrReadBashCommand`: every non-neutral
 *     pipeline part must be a search/read/list command.
 *   - A tool call without `result` is in flight and makes its group "active"
 *     (present tense + ellipsis, CC `isActiveGroup`).
 *   - Pending-approval calls never collapse: lucky's approval dialog renders
 *     inside the tool card.
 */
import type { ThreadMessageLike } from "@/tui/stubs/aui-react-ink.js";

// CC BashTool.tsx verbatim command sets.
const BASH_SEARCH_COMMANDS = new Set(["find", "grep", "rg", "ag", "ack", "locate", "which", "whereis"]);
const BASH_READ_COMMANDS = new Set(["cat", "head", "tail", "less", "more", "wc", "stat", "file", "strings", "jq", "awk", "cut", "sort", "uniq", "tr"]);
const BASH_LIST_COMMANDS = new Set(["ls", "tree", "du"]);
const BASH_SEMANTIC_NEUTRAL_COMMANDS = new Set(["echo", "printf", "true", "false", ":"]);

/** CC `isSearchOrReadBashCommand` — every non-neutral pipeline part must be
 *  a search/read/list command for the compound to collapse. */
export function isSearchOrReadBashCommand(command: string): { isSearch: boolean; isRead: boolean; isList: boolean } {
  const parts = command.split(/&&|\|\||\||;/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return { isSearch: false, isRead: false, isList: false };
  let hasSearch = false;
  let hasRead = false;
  let hasList = false;
  let hasNonNeutralCommand = false;
  for (const part of parts) {
    const baseCommand = part.split(/\s+/)[0] ?? "";
    if (!baseCommand) continue;
    if (BASH_SEMANTIC_NEUTRAL_COMMANDS.has(baseCommand)) continue;
    hasNonNeutralCommand = true;
    const isPartSearch = BASH_SEARCH_COMMANDS.has(baseCommand);
    const isPartRead = BASH_READ_COMMANDS.has(baseCommand);
    const isPartList = BASH_LIST_COMMANDS.has(baseCommand);
    if (!isPartSearch && !isPartRead && !isPartList) {
      return { isSearch: false, isRead: false, isList: false };
    }
    if (isPartSearch) hasSearch = true;
    if (isPartRead) hasRead = true;
    if (isPartList) hasList = true;
  }
  if (!hasNonNeutralCommand) return { isSearch: false, isRead: false, isList: false };
  return { isSearch: hasSearch, isRead: hasRead, isList: hasList };
}

type PartInfo = { isCollapsible: boolean; isSearch: boolean; isRead: boolean; isList: boolean };

function classifyPart(part: any): PartInfo {
  const name = part?.toolName;
  if (name === "read") return { isCollapsible: true, isSearch: false, isRead: true, isList: false };
  if (name === "grep" || name === "glob" || name === "web_search") return { isCollapsible: true, isSearch: true, isRead: false, isList: false };
  if (name === "bash") {
    const cmd = part?.args?.command;
    if (typeof cmd === "string") {
      const r = isSearchOrReadBashCommand(cmd);
      return { isCollapsible: r.isSearch || r.isRead || r.isList, ...r };
    }
  }
  return { isCollapsible: false, isSearch: false, isRead: false, isList: false };
}

function argsOf(part: any): Record<string, unknown> {
  return part?.args && typeof part.args === "object" ? (part.args as Record<string, unknown>) : {};
}

/** CC `commandAsHint` — clean the command into a `$ `-prefixed multi-line hint. */
function commandAsHint(command: string): string {
  const cleaned = "$ " + command
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "")
    .join("\n");
  return cleaned.length > 100 ? cleaned.slice(0, 99) + "…" : cleaned;
}

export type CollapsedReadSearch = {
  type: "collapsed_read_search";
  readCount: number;
  searchCount: number;
  listCount: number;
  readFilePaths: string[];
  searchArgs: string[];
  latestDisplayHint?: string;
  active: boolean;
  /** Underlying tool-call parts, in order (rendered when expanded). */
  parts: any[];
  key: string;
};

interface GroupAccumulator {
  parts: any[];
  readFilePaths: Set<string>;
  searchArgs: string[];
  searchCount: number;
  readOperationCount: number;
  listCount: number;
  latestDisplayHint?: string;
  active: boolean;
}

function createEmptyGroup(): GroupAccumulator {
  return { parts: [], readFilePaths: new Set(), searchArgs: [], searchCount: 0, readOperationCount: 0, listCount: 0, latestDisplayHint: undefined, active: false };
}

function collectPart(part: any, g: GroupAccumulator): void {
  const info = classifyPart(part);
  const a = argsOf(part);
  if (info.isSearch) {
    g.searchCount++;
    const pattern = a.pattern ?? a.glob ?? a.query;
    if (typeof pattern === "string" && pattern) {
      g.searchArgs.push(pattern);
      g.latestDisplayHint = a.path ? `${a.path}: ${pattern}` : `"${pattern}"`;
    }
  } else if (info.isList) {
    g.listCount++;
    if (typeof a.command === "string") g.latestDisplayHint = commandAsHint(a.command);
  } else {
    const path = a.file_path ?? a.path ?? a.file;
    if (typeof path === "string" && path) {
      g.readFilePaths.add(path);
      g.latestDisplayHint = path;
    } else {
      g.readOperationCount++;
      if (typeof a.command === "string") g.latestDisplayHint = commandAsHint(a.command);
    }
  }
}

/** CC `createCollapsedGroup` — reads count UNIQUE paths (op count only as
 *  fallback for path-less bash reads); searches/lists count operations. */
function createCollapsedGroup(g: GroupAccumulator): CollapsedReadSearch {
  return {
    type: "collapsed_read_search",
    readCount: g.readFilePaths.size > 0 ? g.readFilePaths.size : g.readOperationCount,
    searchCount: g.searchCount,
    listCount: g.listCount,
    readFilePaths: [...g.readFilePaths],
    searchArgs: g.searchArgs,
    latestDisplayHint: g.latestDisplayHint,
    active: g.active,
    parts: g.parts,
    key: `collapsed-${g.parts[0]?.toolCallId ?? "rs"}`,
  };
}

export type CollapsedRow =
  | CollapsedReadSearch
  | { type: "msg"; msg: ThreadMessageLike }
  | { type: "part"; part: any; source: ThreadMessageLike };

/** A message containing ANY collapsible part is processed per-part (CC
 *  collapses per content block); messages with none pass through whole. */
function hasCollapsiblePart(msg: ThreadMessageLike): boolean {
  if (msg.role !== "assistant") return false;
  const parts = Array.isArray(msg.content) ? msg.content : [];
  for (const p of parts) {
    if (p?.type === "tool-call" && classifyPart(p).isCollapsible) return true;
  }
  return false;
}

/** CC `collapseReadSearchGroups` — pre-render pass over the whole thread.
 *  Messages without collapsible parts pass through by reference (per-row
 *  memo stays valid); messages WITH collapsible parts are processed
 *  per-part: collapsible tool calls accumulate into a group, text /
 *  reasoning / non-collapsible tool calls break the group and render as
 *  their own part rows (CC per-block collapsing). */
export function collapseReadSearchGroups(
  messages: ThreadMessageLike[],
  pendingApprovalIds: ReadonlySet<string>,
): CollapsedRow[] {
  const out: CollapsedRow[] = [];
  let group = createEmptyGroup();

  const flush = (): void => {
    if (group.parts.length === 0) return;
    out.push(createCollapsedGroup(group));
    group = createEmptyGroup();
  };

  for (const msg of messages) {
    if (!hasCollapsiblePart(msg)) {
      flush();
      out.push({ type: "msg", msg });
      continue;
    }
    const parts = Array.isArray(msg.content) ? msg.content : [];
    for (const part of parts) {
      if (part?.type === "text") {
        flush();
        out.push({ type: "part", part, source: msg });
        continue;
      }
      if (part?.type === "reasoning") {
        flush();
        out.push({ type: "part", part, source: msg });
        continue;
      }
      if (part?.type !== "tool-call") continue;
      const info = classifyPart(part);
      const pending = pendingApprovalIds.has(part.toolCallId);
      if (!info.isCollapsible || pending) {
        // CC isNonCollapsibleToolUse: Write/Edit/… breaks the group.
        flush();
        out.push({ type: "part", part, source: msg });
        continue;
      }
      if (part.result === undefined) group.active = true;
      group.parts.push(part);
      collectPart(part, group);
    }
  }
  flush();
  return out;
}

/** CC `CollapsedReadSearchContent` summary text — the verb/plural assembly
 *  (present tense + ellipsis while active, past tense + dim when done). */
export function readSearchSummaryText(g: CollapsedReadSearch): string {
  const parts: string[] = [];
  if (g.searchCount > 0) {
    const verb = g.active ? (parts.length === 0 ? "Searching for" : "searching for") : (parts.length === 0 ? "Searched for" : "searched for");
    parts.push(`${verb} ${g.searchCount} ${g.searchCount === 1 ? "pattern" : "patterns"}`);
  }
  if (g.readCount > 0) {
    const verb = g.active ? (parts.length === 0 ? "Reading" : "reading") : (parts.length === 0 ? "Read" : "read");
    parts.push(`${verb} ${g.readCount} ${g.readCount === 1 ? "file" : "files"}`);
  }
  if (g.listCount > 0) {
    const verb = g.active ? (parts.length === 0 ? "Listing" : "listing") : (parts.length === 0 ? "Listed" : "listed");
    parts.push(`${verb} ${g.listCount} ${g.listCount === 1 ? "directory" : "directories"}`);
  }
  return parts.length > 0 ? parts.join(", ") + (g.active ? "…" : "") : (g.active ? "Reading…" : "Read files");
}
