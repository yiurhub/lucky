/** Per-call cost from token counts — claude-code/hermes parity: each bucket
 *  is priced at its own per-1M-token rate from the model's catalog cost.
 *  Fresh input is the TOTAL input minus cacheRead+cacheWrite (LangChain
 *  `usage_metadata.input_tokens` is TOTAL for both Anthropic and OpenAI).
 *  Rates come from `Model.cost` (input / output / cache_read / cache_write);
 *  0 for every bucket when the model has no pricing. All fields are TEXT
 *  USD with 6 decimals (cc-switch stores money as strings). */
import { getEffectiveModelConfig } from '@/services/providers/providers.js';

export interface CallCosts {
  inputCostUsd: string;
  outputCostUsd: string;
  cacheReadCostUsd: string;
  cacheWriteCostUsd: string;
  totalCostUsd: string;
}

const fmt = (n: number) => n.toFixed(6);

type CostShape = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cache_read?: number;
  cache_write?: number;
};

export function computeCallCost(
  modelId: string | null | undefined,
  fresh: number,
  output: number,
  cacheRead: number,
  cacheWrite: number
): CallCosts {
  const c = modelId ? (getEffectiveModelConfig(modelId)?.model?.cost as CostShape | undefined) : undefined;
  const million = 1_000_000;
  // Model.cost 类型是 camelCase，但历史配置/部分来源可能是 snake_case —— 两者都读。
  const inputRate = c?.input ?? 0;
  const outputRate = c?.output ?? 0;
  const crRate = c?.cacheRead ?? c?.cache_read ?? 0;
  const cwRate = c?.cacheWrite ?? c?.cache_write ?? 0;
  const input = (fresh * inputRate) / million;
  const out = (output * outputRate) / million;
  const cr = (cacheRead * crRate) / million;
  const cw = (cacheWrite * cwRate) / million;
  return {
    inputCostUsd: fmt(input),
    outputCostUsd: fmt(out),
    cacheReadCostUsd: fmt(cr),
    cacheWriteCostUsd: fmt(cw),
    totalCostUsd: fmt(input + out + cr + cw),
  };
}
