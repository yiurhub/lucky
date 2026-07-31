/** Provider preset table + curated model fallback — direct port of hermes's
 *  `PROVIDER_REGISTRY` (api_key subset, `hermes_cli/auth.py:176`) and
 *  `_PROVIDER_MODELS` (`hermes_cli/models.py:191`). Used by the `lucky init`
 *  wizard's provider/key/model flow (`src/tui/wizard/init.tsx`).
 *
 *  Each preset's `api` follows lucky's protocol convention
 *  (`factory/llm.ts:23`: `openai`|`ollama` → ChatOpenAI, else ChatAnthropic).
 *  `keyEnvVar` mirrors hermes's `api_key_env_vars[0]` — the wizard uses it to
 *  detect a pre-existing key in the shell/env and pre-fill the prompt (hermes
 *  step 2 of `_model_flow_api_key_provider`), not to store the key. Per the
 *  init design, captured keys are written inline to `config.json`, not `.env`. */
import type { Provider } from "@/config/schemas.js";

export interface ProviderPreset {
  /** Slug; doubles as the `config.models.providers` key and the provider half
   *  of `defaults.model.primary` (`"<id>/<modelId>"`). */
  id: string;
  /** Display name for the picker row. */
  name: string;
  /** Default inference base URL (hermes `inference_base_url`). */
  baseUrl: string;
  /** API protocol: `openai` (also covers OpenAI-compatible + ollama-style) or
   *  `anthropic-messages`. */
  api: Provider["api"];
  /** Preferred env var holding the key, if any (hermes `api_key_env_vars[0]`).
   *  Absent for local no-auth providers. */
  keyEnvVar?: string;
  /** False for local servers that need no key (ollama, lmstudio). */
  authRequired: boolean;
  /** "Get a key at …" hint shown beside the picker / key prompt. */
  docUrl?: string;
}

/** High-value api_key providers + the two local servers. Order = picker order.
 *  Base URLs are hermes's `inference_base_url` values; `api` is derived from
 *  each provider's wire protocol (minimax/anthropic use the Anthropic Messages
 *  API via the `/anthropic` path; the rest are OpenAI-compatible). Gemini uses
 *  its OpenAI-compatible endpoint since lucky has no native Gemini transport. */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: "minimax", name: "MiniMax (global)", baseUrl: "https://api.minimax.io/anthropic", api: "anthropic-messages", keyEnvVar: "MINIMAX_API_KEY", authRequired: true, docUrl: "https://platform.minimaxi.com" },
  { id: "minimax-cn", name: "MiniMax (China)", baseUrl: "https://api.minimaxi.com/anthropic", api: "anthropic-messages", keyEnvVar: "MINIMAX_CN_API_KEY", authRequired: true },
  { id: "anthropic", name: "Anthropic (Claude)", baseUrl: "https://api.anthropic.com", api: "anthropic-messages", keyEnvVar: "ANTHROPIC_API_KEY", authRequired: true, docUrl: "https://console.anthropic.com" },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", api: "openai", keyEnvVar: "OPENAI_API_KEY", authRequired: true, docUrl: "https://platform.openai.com/api-keys" },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", api: "openai", keyEnvVar: "DEEPSEEK_API_KEY", authRequired: true, docUrl: "https://platform.deepseek.com" },
  { id: "zai", name: "Z.AI / GLM", baseUrl: "https://api.z.ai/api/paas/v4", api: "openai", keyEnvVar: "GLM_API_KEY", authRequired: true, docUrl: "https://z.ai" },
  { id: "kimi", name: "Kimi / Moonshot", baseUrl: "https://api.moonshot.ai/v1", api: "openai", keyEnvVar: "KIMI_API_KEY", authRequired: true, docUrl: "https://platform.moonshot.ai" },
  { id: "kimi-cn", name: "Kimi / Moonshot (China)", baseUrl: "https://api.moonshot.cn/v1", api: "openai", keyEnvVar: "KIMI_CN_API_KEY", authRequired: true },
  { id: "alibaba", name: "Qwen Cloud (DashScope)", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", api: "openai", keyEnvVar: "DASHSCOPE_API_KEY", authRequired: true, docUrl: "https://dashscope.console.aliyun.com" },
  { id: "xai", name: "xAI (Grok)", baseUrl: "https://api.x.ai/v1", api: "openai", keyEnvVar: "XAI_API_KEY", authRequired: true, docUrl: "https://console.x.ai" },
  { id: "openrouter", name: "OpenRouter (aggregator)", baseUrl: "https://openrouter.ai/api/v1", api: "openai", keyEnvVar: "OPENROUTER_API_KEY", authRequired: true, docUrl: "https://openrouter.ai/keys" },
  { id: "gemini", name: "Google AI Studio (Gemini)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", api: "openai", keyEnvVar: "GEMINI_API_KEY", authRequired: true, docUrl: "https://aistudio.google.com" },
  { id: "nvidia", name: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com/v1", api: "openai", keyEnvVar: "NVIDIA_API_KEY", authRequired: true },
  { id: "fireworks", name: "Fireworks AI", baseUrl: "https://api.fireworks.ai/inference/v1", api: "openai", keyEnvVar: "FIREWORKS_API_KEY", authRequired: true },
  { id: "huggingface", name: "Hugging Face", baseUrl: "https://router.huggingface.co/v1", api: "openai", keyEnvVar: "HF_TOKEN", authRequired: true },
  // Local servers — no key, live /models probe is the only model source.
  { id: "ollama", name: "Ollama (local)", baseUrl: "http://127.0.0.1:11434/v1", api: "ollama", authRequired: false, docUrl: "https://ollama.com" },
  { id: "lmstudio", name: "LM Studio (local)", baseUrl: "http://127.0.0.1:1234/v1", api: "openai", authRequired: false, docUrl: "https://lmstudio.ai" },
];

/** Static model lists per preset id — a 1:1 transcription of hermes's
 *  `_PROVIDER_MODELS` (`hermes_cli/models.py:191`), keyed by provider identity
 *  (same endpoint + auth). Used when the live `/models` probe fails or returns
 *  nothing, so the user still gets a sensible picker.
 *
 *  Mapping notes (lucky preset id → hermes dict key):
 *  - `openai` (api_key-direct, api.openai.com) → hermes `openai-api`, the full
 *    current list incl. gpt-5.6-* — not the older `openai` counting list.
 *  - `kimi`/`kimi-cn` (api.moonshot.ai/.cn, api_key) → hermes `moonshot`
 *    (identical endpoint + auth; its list == `kimi-coding-cn`).
 *  - `alibaba` (dashscope-intl compatible-mode/v1 — hermes's documented classic
 *    DashScope override target) → hermes `alibaba`.
 *  - `xai` (hermes `_xai_curated_models()` is dynamic off the models.dev cache)
 *    → its `_XAI_STATIC_FALLBACK` (models.py:126), the no-cache static value.
 *  Aggregator (`openrouter`/`fireworks`) and local (`ollama`/`lmstudio`)
 *  presets have no hermes key and no curated list — live fetch is the source. */
export const CURATED_MODELS: Readonly<Record<string, readonly string[]>> = {
  minimax: ["MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.5", "MiniMax-M2.1", "MiniMax-M2"],
  "minimax-cn": ["MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.5", "MiniMax-M2.1", "MiniMax-M2"],
  anthropic: ["claude-fable-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-4-6", "claude-opus-4-5-20251101", "claude-sonnet-4-5-20250929", "claude-opus-4-20250514", "claude-sonnet-4-20250514", "claude-haiku-4-5-20251001"],
  openai: ["gpt-5.6-sol", "gpt-5.6-sol-pro", "gpt-5.6-terra", "gpt-5.6-terra-pro", "gpt-5.6-luna", "gpt-5.6-luna-pro", "gpt-5.5", "gpt-5.5-pro", "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano", "gpt-5-mini", "gpt-5.3-codex", "gpt-4.1", "gpt-4o", "gpt-4o-mini"],
  deepseek: ["deepseek-v4-pro", "deepseek-v4-flash", "deepseek-chat", "deepseek-reasoner"],
  zai: ["glm-5.2", "glm-5.1", "glm-5", "glm-5v-turbo", "glm-5-turbo", "glm-4.7", "glm-4.5", "glm-4.5-flash"],
  kimi: ["kimi-k2.6", "kimi-k2.5", "kimi-k2-thinking", "kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
  "kimi-cn": ["kimi-k2.6", "kimi-k2.5", "kimi-k2-thinking", "kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
  alibaba: ["qwen3.7-max", "qwen3.6-plus", "kimi-k2.5", "qwen3.5-plus", "qwen3-coder-plus", "qwen3-coder-next", "glm-5", "glm-4.7", "MiniMax-M2.5"],
  xai: ["grok-build-0.1", "grok-4.5", "grok-4.3", "grok-4.20-0309-reasoning", "grok-4.20-0309-non-reasoning", "grok-4.20-multi-agent-0309"],
  gemini: ["gemini-3.1-pro-preview", "gemini-3-pro-preview", "gemini-3.5-flash", "gemini-3.1-flash-lite-preview"],
  nvidia: ["nvidia/nemotron-3-ultra-550b-a55b", "nvidia/nemotron-3-super-120b-a12b", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "z-ai/glm-5.2", "moonshotai/kimi-k2.6", "minimaxai/minimax-m3"],
  huggingface: ["moonshotai/Kimi-K2.5", "Qwen/Qwen3.5-397B-A17B", "Qwen/Qwen3.5-35B-A3B", "deepseek-ai/DeepSeek-V3.2", "MiniMaxAI/MiniMax-M2.5", "zai-org/GLM-5", "XiaomiMiMo/MiMo-V2-Flash", "moonshotai/Kimi-K2-Thinking", "moonshotai/Kimi-K2.6"],
};

/** Look up a preset by id (the providers key). */
export function getPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id);
}
