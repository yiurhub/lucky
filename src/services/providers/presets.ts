/** Provider preset table + curated model fallback — direct port of upstream's
 *  `PROVIDER_REGISTRY` (api_key subset, `upstream_cli/auth.py:176`) and
 *  `_PROVIDER_MODELS` (`upstream_cli/models.py:191`). Used by the `lucky init`
 *  wizard's provider/key/model flow (`src/tui/wizard/init.tsx`).
 *
 *  Each preset's `api` follows lucky's protocol convention
 *  (`factory/llm.ts:23`: `openai`|`ollama` → ChatOpenAI, else ChatAnthropic).
 *  `keyEnvVar` mirrors upstream's `api_key_env_vars[0]` — the wizard uses it to
 *  detect a pre-existing key in the shell/env and pre-fill the prompt (upstream
 *  step 2 of `_model_flow_api_key_provider`), not to store the key. Per the
 *  init design, captured keys are written inline to `config.json`, not `.env`. */
import type { Provider } from "@/config/schemas.js";

export interface ProviderPreset {
  /** Slug; doubles as the `config.models.providers` key and the provider half
   *  of `defaults.model.primary` (`"<id>/<modelId>"`). */
  id: string;
  /** Display name for the picker row. */
  name: string;
  /** Default inference base URL (upstream `inference_base_url`). */
  baseUrl: string;
  /** API protocol: `openai` (also covers OpenAI-compatible + ollama-style) or
   *  `anthropic-messages`. */
  api: Provider["api"];
  /** Preferred env var holding the key, if any (upstream `api_key_env_vars[0]`).
   *  Absent for local no-auth providers. */
  keyEnvVar?: string;
  /** False for local servers that need no key (ollama, lmstudio). */
  authRequired: boolean;
  /** "Get a key at …" hint shown beside the picker / key prompt. */
  docUrl?: string;
}

/** High-value api_key providers + the two local servers. Order = picker order.
 *  Base URLs are upstream's `inference_base_url` values; `api` is derived from
 *  each provider's wire protocol (minimax/anthropic use the Anthropic Messages
 *  API via the `/anthropic` path; the rest are OpenAI-compatible). Gemini uses
 *  its OpenAI-compatible endpoint since lucky has no native Gemini transport. */
/** High-value api_key providers + the two local servers. Order = picker order.
 *  Base URLs are upstream's `inference_base_url` values; `api` is derived from
 *  each provider's wire protocol (minimax/anthropic use the Anthropic Messages
 *  API via the `/anthropic` path; the rest are OpenAI-compatible). Gemini uses
 *  its OpenAI-compatible endpoint since lucky has no native Gemini transport.
 *
 *  Full upstream `PROVIDER_REGISTRY` api_key port (auth.py:176). OAuth/external
 *  providers (nous, openai-codex, xai-oauth, qwen-oauth, copilot-acp,
 *  minimax-oauth, bedrock, azure-foundry) are excluded — they require flows
 *  lucky doesn't support yet. */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  // ── Tier 1: primary inference providers ────────────────────────────
  { id: "minimax", name: "MiniMax (global)", baseUrl: "https://api.minimax.io/anthropic", api: "anthropic-messages", keyEnvVar: "MINIMAX_API_KEY", authRequired: true, docUrl: "https://platform.minimaxi.com" },
  { id: "minimax-cn", name: "MiniMax (China)", baseUrl: "https://api.minimaxi.com/anthropic", api: "anthropic-messages", keyEnvVar: "MINIMAX_CN_API_KEY", authRequired: true },
  { id: "anthropic", name: "Anthropic (Claude)", baseUrl: "https://api.anthropic.com", api: "anthropic-messages", keyEnvVar: "ANTHROPIC_API_KEY", authRequired: true, docUrl: "https://console.anthropic.com" },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", api: "openai", keyEnvVar: "OPENAI_API_KEY", authRequired: true, docUrl: "https://platform.openai.com/api-keys" },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", api: "openai", keyEnvVar: "DEEPSEEK_API_KEY", authRequired: true, docUrl: "https://platform.deepseek.com" },
  { id: "zai", name: "Z.AI / GLM", baseUrl: "https://api.z.ai/api/paas/v4", api: "openai", keyEnvVar: "GLM_API_KEY", authRequired: true, docUrl: "https://z.ai" },
  { id: "kimi", name: "Kimi / Moonshot", baseUrl: "https://api.moonshot.ai/v1", api: "openai", keyEnvVar: "KIMI_API_KEY", authRequired: true, docUrl: "https://platform.moonshot.ai" },
  { id: "kimi-cn", name: "Kimi / Moonshot (China)", baseUrl: "https://api.moonshot.cn/v1", api: "openai", keyEnvVar: "KIMI_CN_API_KEY", authRequired: true },
  { id: "kimi-coding", name: "Kimi Coding", baseUrl: "https://api.moonshot.ai/v1", api: "openai", keyEnvVar: "KIMI_CODING_API_KEY", authRequired: true },
  { id: "alibaba", name: "Qwen Cloud (DashScope)", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", api: "openai", keyEnvVar: "DASHSCOPE_API_KEY", authRequired: true, docUrl: "https://dashscope.console.aliyun.com" },
  { id: "alibaba-coding-plan", name: "Alibaba Coding Plan", baseUrl: "https://coding-intl.dashscope.aliyuncs.com/v1", api: "openai", keyEnvVar: "ALIBABA_CODING_PLAN_API_KEY", authRequired: true },
  { id: "xai", name: "xAI (Grok)", baseUrl: "https://api.x.ai/v1", api: "openai", keyEnvVar: "XAI_API_KEY", authRequired: true, docUrl: "https://console.x.ai" },
  { id: "gemini", name: "Google AI Studio (Gemini)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", api: "openai", keyEnvVar: "GEMINI_API_KEY", authRequired: true, docUrl: "https://aistudio.google.com" },
  // ── Tier 2: regional / specialized ─────────────────────────────────
  { id: "stepfun", name: "StepFun", baseUrl: "https://api.stepfun.com/v1", api: "openai", keyEnvVar: "STEPFUN_API_KEY", authRequired: true },
  { id: "xiaomi", name: "Xiaomi MiMo", baseUrl: "https://api.xiaomimimo.com/v1", api: "openai", keyEnvVar: "XIAOMI_API_KEY", authRequired: true },
  { id: "tencent-tokenhub", name: "Tencent TokenHub", baseUrl: "https://tokenhub.tencentmaas.com/v1", api: "openai", keyEnvVar: "TOKENHUB_API_KEY", authRequired: true },
  { id: "arcee", name: "Arcee AI", baseUrl: "https://api.arcee.ai/api/v1", api: "openai", keyEnvVar: "ARCEEAI_API_KEY", authRequired: true },
  { id: "gmi", name: "GMI Cloud", baseUrl: "https://api.gmi-serving.com/v1", api: "openai", keyEnvVar: "GMI_API_KEY", authRequired: true },
  { id: "opencode-zen", name: "OpenCode Zen", baseUrl: "https://opencode.ai/zen/v1", api: "openai", keyEnvVar: "OPENCODE_ZEN_API_KEY", authRequired: true },
  { id: "opencode-go", name: "OpenCode Go", baseUrl: "https://opencode.ai/zen/go/v1", api: "openai", keyEnvVar: "OPENCODE_GO_API_KEY", authRequired: true },
  { id: "kilocode", name: "Kilo Code", baseUrl: "https://api.kilo.ai/api/gateway", api: "openai", keyEnvVar: "KILOCODE_API_KEY", authRequired: true },
  { id: "copilot", name: "GitHub Copilot", baseUrl: "https://models.inference.ai.azure.com", api: "openai", keyEnvVar: "GITHUB_TOKEN", authRequired: true },
  // ── Tier 3: aggregators + infrastructure ───────────────────────────
  { id: "nvidia", name: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com/v1", api: "openai", keyEnvVar: "NVIDIA_API_KEY", authRequired: true },
  { id: "openrouter", name: "OpenRouter (aggregator)", baseUrl: "https://openrouter.ai/api/v1", api: "openai", keyEnvVar: "OPENROUTER_API_KEY", authRequired: true, docUrl: "https://openrouter.ai/keys" },
  { id: "fireworks", name: "Fireworks AI", baseUrl: "https://api.fireworks.ai/inference/v1", api: "openai", keyEnvVar: "FIREWORKS_API_KEY", authRequired: true },
  { id: "huggingface", name: "Hugging Face", baseUrl: "https://router.huggingface.co/v1", api: "openai", keyEnvVar: "HF_TOKEN", authRequired: true },
  // ── Local servers — no key needed ──────────────────────────────────
  { id: "ollama", name: "Ollama (local)", baseUrl: "http://127.0.0.1:11434/v1", api: "ollama", authRequired: false, docUrl: "https://ollama.com" },
  { id: "lmstudio", name: "LM Studio (local)", baseUrl: "http://127.0.0.1:1234/v1", api: "openai", authRequired: false, docUrl: "https://lmstudio.ai" },
];

/** Static model lists per preset id — a 1:1 transcription of upstream's
 *  `_PROVIDER_MODELS` (`upstream_cli/models.py:191`), keyed by provider identity
 *  (same endpoint + auth). Used when the live `/models` probe fails or returns
 *  nothing, so the user still gets a sensible picker.
 *
 *  Mapping notes (lucky preset id → upstream dict key):
 *  - `openai` (api_key-direct, api.openai.com) → upstream `openai-api`, the full
 *    current list incl. gpt-5.6-* — not the older `openai` counting list.
 *  - `kimi`/`kimi-cn` (api.moonshot.ai/.cn, api_key) → upstream `moonshot`
 *    (identical endpoint + auth; its list == `kimi-coding-cn`).
 *  - `alibaba` (dashscope-intl compatible-mode/v1 — upstream's documented classic
 *    DashScope override target) → upstream `alibaba`.
 *  - `xai` (upstream `_xai_curated_models()` is dynamic off the models.dev cache)
 *    → its `_XAI_STATIC_FALLBACK` (models.py:126), the no-cache static value.
 *  Aggregator (`openrouter`/`fireworks`) and local (`ollama`/`lmstudio`)
 *  presets have no upstream key and no curated list — live fetch is the source. */
export const CURATED_MODELS: Readonly<Record<string, readonly string[]>> = {
  minimax: ["MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.5", "MiniMax-M2.1", "MiniMax-M2"],
  "minimax-cn": ["MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.5", "MiniMax-M2.1", "MiniMax-M2"],
  anthropic: ["claude-fable-5", "claude-opus-4-8", "claude-sonnet-5", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5", "claude-opus-4-5-20251101", "claude-sonnet-4-5-20250929", "claude-opus-4-20250514", "claude-sonnet-4-20250514", "claude-haiku-4-5-20251001"],
  openai: ["gpt-5.6-sol", "gpt-5.6-sol-pro", "gpt-5.6-terra", "gpt-5.6-terra-pro", "gpt-5.6-luna", "gpt-5.6-luna-pro", "gpt-5.5", "gpt-5.5-pro", "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano", "gpt-5-mini", "gpt-5.3-codex", "gpt-4.1", "gpt-4o", "gpt-4o-mini"],
  deepseek: ["deepseek-v4-pro", "deepseek-v4-flash", "deepseek-chat", "deepseek-reasoner"],
  zai: ["glm-5.2", "glm-5.1", "glm-5", "glm-5v-turbo", "glm-5-turbo", "glm-4.7", "glm-4.5", "glm-4.5-flash"],
  kimi: ["kimi-k2.7-code", "kimi-k2.6", "kimi-k2.5", "kimi-for-coding", "kimi-k2-thinking", "kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
  "kimi-cn": ["kimi-k2.6", "kimi-k2.5", "kimi-k2-thinking", "kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
  "kimi-coding": ["kimi-k2.7-code", "kimi-k2.6", "kimi-k2.5", "kimi-for-coding", "kimi-k2-thinking", "kimi-k2-thinking-turbo", "kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
  alibaba: ["qwen3.7-max", "qwen3.6-plus", "kimi-k2.5", "qwen3.5-plus", "qwen3-coder-plus", "qwen3-coder-next", "glm-5", "glm-4.7", "MiniMax-M2.5"],
  "alibaba-coding-plan": ["qwen3.7-max", "qwen3.6-plus", "kimi-k2.5", "qwen3.5-plus", "qwen3-coder-plus", "qwen3-coder-next", "glm-5", "glm-4.7", "MiniMax-M2.5"],
  xai: ["grok-build-0.1", "grok-4.5", "grok-4.3", "grok-4.20-0309-reasoning", "grok-4.20-0309-non-reasoning", "grok-4.20-multi-agent-0309"],
  gemini: ["gemini-3.1-pro-preview", "gemini-3-pro-preview", "gemini-3.5-flash", "gemini-3.1-flash-lite-preview"],
  nvidia: ["nvidia/nemotron-3-ultra-550b-a55b", "nvidia/nemotron-3-super-120b-a12b", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "z-ai/glm-5.2", "moonshotai/kimi-k2.6", "minimaxai/minimax-m3"],
  huggingface: ["moonshotai/Kimi-K2.5", "Qwen/Qwen3.5-397B-A17B", "Qwen/Qwen3.5-35B-A3B", "deepseek-ai/DeepSeek-V3.2", "MiniMaxAI/MiniMax-M2.5", "zai-org/GLM-5", "XiaomiMiMo/MiMo-V2-Flash", "moonshotai/Kimi-K2-Thinking", "moonshotai/Kimi-K2.6"],
  // ── New upstream api_key providers ───────────────────────────────────
  stepfun: ["step-3.5-flash", "step-3.5-flash-2603"],
  xiaomi: ["mimo-v2.5-pro", "mimo-v2.5", "mimo-v2-pro", "mimo-v2-omni", "mimo-v2-flash"],
  "tencent-tokenhub": ["hy3-preview"],
  arcee: ["trinity-large-thinking", "trinity-large-preview", "trinity-mini"],
  gmi: ["zai-org/GLM-5.1-FP8", "deepseek-ai/DeepSeek-V3.2", "moonshotai/Kimi-K2.5", "google/gemini-3.1-flash-lite-preview", "anthropic/claude-sonnet-4.6", "openai/gpt-5.4"],
  "opencode-zen": [
    "kimi-k2.5", "kimi-k2.6", "gpt-5.5", "gpt-5.5-pro", "gpt-5.4-pro", "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano",
    "gpt-5.3-codex", "gpt-5.3-codex-spark", "gpt-5.2", "gpt-5.2-codex", "gpt-5.1", "gpt-5.1-codex",
    "gpt-5.1-codex-max", "gpt-5.1-codex-mini", "gpt-5", "gpt-5-codex", "gpt-5-nano",
    "claude-fable-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-opus-4-5", "claude-opus-4-1",
    "claude-sonnet-4-6", "claude-sonnet-4-5", "claude-sonnet-4", "claude-haiku-4-5",
    "gemini-3.5-flash", "gemini-3.1-pro", "gemini-3-flash",
    "minimax-m3", "minimax-m2.7", "minimax-m2.5", "glm-5.2", "glm-5.1", "glm-5",
    "kimi-k2.7-code", "deepseek-v4-pro", "deepseek-v4-flash", "deepseek-v4-flash-free",
    "qwen3.7-plus", "qwen3.6-plus", "qwen3.5-plus", "grok-build-0.1", "big-pickle",
    "mimo-v2.5-free", "north-mini-code-free", "nemotron-3-ultra-free",
  ],
  "opencode-go": [
    "kimi-k2.7-code", "kimi-k2.6", "kimi-k2.5", "glm-5.2", "glm-5.1", "glm-5",
    "mimo-v2.5-pro", "mimo-v2.5", "mimo-v2-pro", "mimo-v2-omni",
    "minimax-m3", "minimax-m2.7", "minimax-m2.5", "deepseek-v4-pro", "deepseek-v4-flash",
    "qwen3.7-max", "qwen3.7-plus", "qwen3.6-plus", "qwen3.5-plus",
  ],
  kilocode: ["anthropic/claude-opus-4.6", "anthropic/claude-sonnet-4.6", "openai/gpt-5.4", "google/gemini-3-pro-preview", "google/gemini-3-flash-preview"],
  copilot: ["gpt-5.4", "claude-sonnet-4.6", "gemini-3.1-pro-preview", "gpt-5.4-mini", "gpt-4.1", "gpt-4o"],
};

/** Look up a preset by id (the providers key). */
export function getPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id);
}
