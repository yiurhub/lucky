/** Permission rules API — CRUD for permission patterns across layers. */

import { Hono } from "hono";
import { z } from "zod";
import { loadConfig, writeConfig } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("permissions-route");

const app = new Hono();

const AddRuleSchema = z.object({
  pattern: z.string().min(1).max(500),
  decision: z.enum(["allow", "deny"]),
  layer: z.enum(["session", "project", "local", "user", "policy"]).default("session"),
  /** Optional: index in the layer's array to insert at (default: append) */
  index: z.number().int().optional(),
});

const DeleteRuleSchema = z.object({
  layer: z.enum(["session", "project", "local", "user", "policy"]),
  index: z.number().int(),
});

// GET /api/v1/permissions — list all rules by layer
app.get("/", (c) => {
  const cfg = loadConfig();
  const perm = cfg.permissions;
  return c.json({
    session: perm.session ?? [],
    project: perm.project ?? [],
    local: perm.local ?? [],
    user: perm.user ?? [],
    policy: perm.policy ?? [],
  });
});

// POST /api/v1/permissions — add a rule to a layer
app.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = AddRuleSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  }

  const cfg = loadConfig();
  const { pattern, decision, layer, index } = parsed.data;
  const newRule = { pattern, decision, createdAt: Date.now() };

  const rules = (cfg.permissions as any)[layer] ?? [];
  if (typeof index === "number" && index >= 0 && index <= rules.length) {
    rules.splice(index, 0, newRule);
  } else {
    rules.push(newRule);
  }
  (cfg.permissions as any)[layer] = rules;

  try {
    writeConfig(cfg);
    log.info({ pattern, decision, layer }, "Permission rule added");
    return c.json({ ok: true, rule: newRule, layer, count: rules.length }, 201);
  } catch (e: any) {
    log.error({ err: e?.message }, "Failed to save permission rule");
    return c.json({ error: "failed to save", message: e?.message }, 500);
  }
});

// DELETE /api/v1/permissions — remove a rule from a layer by index
app.delete("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = DeleteRuleSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  }

  const cfg = loadConfig();
  const { layer, index } = parsed.data;
  const rules = (cfg.permissions as any)[layer] ?? [];

  if (index < 0 || index >= rules.length) {
    return c.json({ error: "index out of bounds", layer, index, count: rules.length }, 400);
  }

  const removed = rules.splice(index, 1)[0];
  (cfg.permissions as any)[layer] = rules;

  try {
    writeConfig(cfg);
    log.info({ pattern: removed.pattern, layer, index }, "Permission rule deleted");
    return c.json({ ok: true, removed, layer, count: rules.length });
  } catch (e: any) {
    log.error({ err: e?.message }, "Failed to delete permission rule");
    return c.json({ error: "failed to save", message: e?.message }, 500);
  }
});

// POST /api/v1/permissions/match — test a tool call against current rules
const MatchSchema = z.object({
  toolName: z.string(),
  args: z.record(z.unknown()).optional(),
});

app.post("/match", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = MatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  }

  const { toolName, args = {} } = parsed.data;
  const cfg = loadConfig();
  const perm = cfg.permissions;

  // Pattern matching logic (mirrors nodes.ts)
  const buildOperand = (n: string, a: Record<string, unknown>): string => {
    const parts: string[] = [n];
    for (const [k, v] of Object.entries(a)) {
      if (v === undefined || v === null) continue;
      parts.push(`${k}:${typeof v === "string" ? v : JSON.stringify(v).slice(0, 60)}`);
    }
    return parts.join(" ");
  };
  const operand = buildOperand(toolName, args);
  const matches = (pattern: string): boolean => {
    const [pTool, ...pParts] = pattern.split("(");
    if (pTool.trim() !== toolName) return false;
    if (pParts.length === 0) return true;
    const pPattern = pParts.join("(").replace(")", "");
    if (pPattern === "*" || pPattern.trim() === "*") return true;
    const operandArgs = operand.slice(toolName.length);
    if (!pPattern.includes("*")) return operandArgs.includes(pPattern);
    const [prefix, suffix] = pPattern.split("*");
    if (prefix && !operandArgs.startsWith(prefix)) return false;
    if (suffix && !operandArgs.endsWith(suffix)) return false;
    return true;
  };

  for (const layer of ["session", "project", "local", "user", "policy"] as const) {
    const rules = (perm as any)[layer] ?? [];
    if (!Array.isArray(rules)) continue;
    for (const rule of rules) {
      if (typeof rule?.pattern === "string" && matches(rule.pattern)) {
        return c.json({ match: true, layer, decision: rule.decision, pattern: rule.pattern });
      }
    }
  }

  return c.json({ match: false, operand });
});

export default app;
