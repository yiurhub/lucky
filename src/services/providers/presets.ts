/** Provider preset table + curated model fallback. Used by the `lucky init`
 *  wizard's provider/key/model flow (`src/tui/wizard/init.tsx`) and the
 *  `/api/v1/providers/catalog` browse source (`src/api/routes/core/provider.ts`).
 *
 *  Base set is a 1:1 port of cc-switch's `hermesProviderPresets` (the app
 *  lucky's runtime is aligned with), plus the official/local providers lucky
 *  actually ships (anthropic / openai / gemini / xai / ollama / lmstudio).
 *  Field mapping from cc-switch: `settingsConfig.name` → id (underscores
 *  become dashes), `settingsConfig.base_url` → baseUrl, `api_mode`
 *  (`chat_completions` → `openai`, `anthropic_messages` → `anthropic-messages`)
 *  → api, `apiKeyUrl` → docUrl, plus `websiteUrl` / `icon` / `iconColor` /
 *  `category` copied verbatim. Presets whose protocol lucky has no transport
 *  for (`codex_responses`, bedrock) or that require template variables
 *  (KAT-Coder's ${ENDPOINT_ID}) are excluded.
 *
 *  `keyEnvVar` is used by the wizard to detect a pre-existing key in the
 *  shell/env and pre-fill the prompt, not to store the key. Per the init
 *  design, captured keys are written inline to `config.json`, not `.env`. */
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
   *  Absent for local no-auth providers and third-party keys without a shell
   *  convention. */
  keyEnvVar?: string;
  /** False for local servers that need no key (ollama, lmstudio). */
  authRequired: boolean;
  /** "Get a key at …" hint shown beside the picker / key prompt. */
  docUrl?: string;
  /** Provider homepage — the card's external link. */
  websiteUrl?: string;
  /** Brand icon name — resolved by the frontend icon registry (cc-switch port). */
  icon?: string;
  /** Icon tint (hex) for monochrome inline-SVG icons. */
  iconColor?: string;
  /** Category badge: official | cn_official | aggregator | third_party | custom. */
  category?: string;
}

/** Order = picker order. Tier 1: the providers lucky actually runs by default
 *  (minimax is the default model's host and uses the Anthropic Messages API
 *  via the `/anthropic` path). Base URLs are upstream's `inference_base_url`
 *  values; `api` is derived from each provider's wire protocol. Gemini uses
 *  its OpenAI-compatible endpoint since lucky has no native Gemini transport.
 *
 *  Full upstream `PROVIDER_REGISTRY` api_key port (auth.py:176). OAuth/external
 *  providers (nous, openai-codex, xai-oauth, qwen-oauth, copilot-acp,
 *  minimax-oauth, bedrock, azure-foundry) are excluded — they require flows
 *  lucky doesn't support yet. */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  // ── Tier 1: primary inference providers ────────────────────────────
  { id: "minimax", name: "MiniMax (global)", baseUrl: "https://api.minimax.io/anthropic", api: "anthropic-messages", keyEnvVar: "MINIMAX_API_KEY", authRequired: true, docUrl: "https://platform.minimax.io", websiteUrl: "https://platform.minimax.io", icon: "minimax", iconColor: "#FF6B6B", category: "cn_official" },
  { id: "minimax-cn", name: "MiniMax (China)", baseUrl: "https://api.minimaxi.com/anthropic", api: "anthropic-messages", keyEnvVar: "MINIMAX_CN_API_KEY", authRequired: true, docUrl: "https://platform.minimaxi.com", websiteUrl: "https://platform.minimaxi.com", icon: "minimax", iconColor: "#FF6B6B", category: "cn_official" },
  { id: "anthropic", name: "Anthropic (Claude)", baseUrl: "https://api.anthropic.com", api: "anthropic-messages", keyEnvVar: "ANTHROPIC_API_KEY", authRequired: true, docUrl: "https://console.anthropic.com", websiteUrl: "https://www.anthropic.com", icon: "anthropic", category: "official" },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", api: "openai", keyEnvVar: "OPENAI_API_KEY", authRequired: true, docUrl: "https://platform.openai.com/api-keys", websiteUrl: "https://openai.com", icon: "openai", category: "official" },
  { id: "gemini", name: "Google AI Studio (Gemini)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", api: "openai", keyEnvVar: "GEMINI_API_KEY", authRequired: true, docUrl: "https://aistudio.google.com", websiteUrl: "https://aistudio.google.com", icon: "gemini", category: "official" },
  { id: "xai", name: "xAI (Grok)", baseUrl: "https://api.x.ai/v1", api: "openai", keyEnvVar: "XAI_API_KEY", authRequired: true, docUrl: "https://console.x.ai", websiteUrl: "https://x.ai", icon: "xai", category: "official" },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com", api: "openai", keyEnvVar: "DEEPSEEK_API_KEY", authRequired: true, docUrl: "https://platform.deepseek.com/api_keys", websiteUrl: "https://platform.deepseek.com", icon: "deepseek", iconColor: "#4D6BFE", category: "cn_official" },
  { id: "zai", name: "Z.AI / GLM", baseUrl: "https://api.z.ai/api/paas/v4", api: "openai", keyEnvVar: "GLM_API_KEY", authRequired: true, docUrl: "https://z.ai", websiteUrl: "https://z.ai", icon: "zhipu", iconColor: "#0F62FE", category: "cn_official" },
  { id: "kimi", name: "Kimi / Moonshot", baseUrl: "https://api.moonshot.ai/v1", api: "openai", keyEnvVar: "KIMI_API_KEY", authRequired: true, docUrl: "https://platform.moonshot.ai", websiteUrl: "https://platform.moonshot.ai", icon: "kimi", iconColor: "#6366F1", category: "cn_official" },
  { id: "kimi-cn", name: "Kimi / Moonshot (China)", baseUrl: "https://api.moonshot.cn/v1", api: "openai", keyEnvVar: "KIMI_CN_API_KEY", authRequired: true, docUrl: "https://platform.moonshot.cn", websiteUrl: "https://platform.moonshot.cn", icon: "kimi", iconColor: "#6366F1", category: "cn_official" },
  { id: "kimi-for-coding", name: "Kimi For Coding", baseUrl: "https://api.kimi.com/coding/", api: "anthropic-messages", authRequired: true, docUrl: "https://www.kimi.com/code/", websiteUrl: "https://www.kimi.com/code/", icon: "kimi", iconColor: "#6366F1", category: "cn_official" },
  { id: "alibaba", name: "Qwen Cloud (DashScope)", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", api: "openai", keyEnvVar: "DASHSCOPE_API_KEY", authRequired: true, docUrl: "https://dashscope.console.aliyun.com", websiteUrl: "https://dashscope.console.aliyun.com", icon: "alibaba", category: "cn_official" },
  { id: "copilot", name: "GitHub Copilot", baseUrl: "https://models.inference.ai.azure.com", api: "openai", keyEnvVar: "GITHUB_TOKEN", authRequired: true, docUrl: "https://github.com/settings/tokens", websiteUrl: "https://github.com/features/copilot", icon: "githubcopilot", category: "third_party" },
  // ── Tier 2: regional / specialized (cc-switch hermes cn_official) ──
  { id: "zhipu", name: "Zhipu GLM", baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4", api: "openai", authRequired: true, docUrl: "https://www.bigmodel.cn/claude-code", websiteUrl: "https://open.bigmodel.cn", icon: "zhipu", iconColor: "#0F62FE", category: "cn_official" },
  { id: "bailian", name: "Bailian", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", api: "openai", authRequired: true, docUrl: "https://bailian.console.aliyun.com", websiteUrl: "https://bailian.console.aliyun.com", icon: "bailian", iconColor: "#624AFF", category: "cn_official" },
  { id: "bailian-coding", name: "Bailian For Coding", baseUrl: "https://coding.dashscope.aliyuncs.com/apps/anthropic", api: "anthropic-messages", authRequired: true, docUrl: "https://bailian.console.aliyun.com", websiteUrl: "https://bailian.console.aliyun.com", icon: "bailian", iconColor: "#624AFF", category: "cn_official" },
  { id: "stepfun", name: "StepFun", baseUrl: "https://api.stepfun.ai/v1", api: "openai", keyEnvVar: "STEPFUN_API_KEY", authRequired: true, docUrl: "https://platform.stepfun.ai/interface-key", websiteUrl: "https://platform.stepfun.ai", icon: "stepfun", iconColor: "#005AFF", category: "cn_official" },
  { id: "xiaomi", name: "Xiaomi MiMo", baseUrl: "https://api.xiaomimimo.com/v1", api: "openai", keyEnvVar: "XIAOMI_API_KEY", authRequired: true, docUrl: "https://platform.xiaomimimo.com/#/console/api-keys", websiteUrl: "https://platform.xiaomimimo.com", icon: "xiaomimimo", iconColor: "#000000", category: "cn_official" },
  { id: "siliconflow", name: "SiliconFlow", baseUrl: "https://api.siliconflow.cn/v1", api: "openai", authRequired: true, docUrl: "https://cloud.siliconflow.cn", websiteUrl: "https://siliconflow.cn", icon: "siliconflow", iconColor: "#6E29F6", category: "aggregator" },
  { id: "siliconflow-en", name: "SiliconFlow en", baseUrl: "https://api.siliconflow.com/v1", api: "openai", authRequired: true, docUrl: "https://siliconflow.com", websiteUrl: "https://siliconflow.com", icon: "siliconflow", iconColor: "#000000", category: "aggregator" },
  { id: "modelscope", name: "ModelScope", baseUrl: "https://api-inference.modelscope.cn/v1", api: "openai", authRequired: true, docUrl: "https://modelscope.cn", websiteUrl: "https://modelscope.cn", icon: "modelscope", iconColor: "#624AFF", category: "aggregator" },
  { id: "doubao-seed", name: "DouBaoSeed", baseUrl: "https://ark.cn-beijing.volces.com/api/compatible", api: "anthropic-messages", authRequired: true, docUrl: "https://console.volcengine.com/ark", websiteUrl: "https://console.volcengine.com/ark", icon: "doubao", iconColor: "#3370FF", category: "cn_official" },
  { id: "volcengine-agentplan", name: "火山Agentplan", baseUrl: "https://ark.cn-beijing.volces.com/api/coding", api: "anthropic-messages", authRequired: true, docUrl: "https://www.volcengine.com/product/ark", websiteUrl: "https://www.volcengine.com", icon: "huoshan", iconColor: "#3370FF", category: "cn_official" },
  { id: "byteplus", name: "BytePlus", baseUrl: "https://ark.ap-southeast.bytepluses.com/api/coding", api: "anthropic-messages", authRequired: true, docUrl: "https://www.byteplus.com/en/product/modelark", websiteUrl: "https://www.byteplus.com", icon: "byteplus", iconColor: "#3370FF", category: "cn_official" },
  { id: "longcat", name: "Longcat", baseUrl: "https://api.longcat.chat/openai/v1", api: "openai", authRequired: true, docUrl: "https://longcat.chat/platform/api_keys", websiteUrl: "https://longcat.chat/platform", icon: "longcat", iconColor: "#29E154", category: "cn_official" },
  { id: "bailing", name: "BaiLing", baseUrl: "https://api.tbox.cn/api/anthropic", api: "anthropic-messages", authRequired: true, docUrl: "https://alipaytbox.yuque.com/sxs0ba/ling/get_started", websiteUrl: "https://alipaytbox.yuque.com/sxs0ba/ling/get_started", category: "cn_official" },
  // ── Tier 3: aggregators + third-party (cc-switch hermes port) ──────
  { id: "openrouter", name: "OpenRouter (aggregator)", baseUrl: "https://openrouter.ai/api/v1", api: "openai", keyEnvVar: "OPENROUTER_API_KEY", authRequired: true, docUrl: "https://openrouter.ai/keys", websiteUrl: "https://openrouter.ai", icon: "openrouter", iconColor: "#6366F1", category: "aggregator" },
  { id: "nvidia", name: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com", api: "openai", authRequired: true, docUrl: "https://build.nvidia.com/settings/api-keys", websiteUrl: "https://build.nvidia.com", icon: "nvidia", iconColor: "#000000", category: "aggregator" },
  { id: "together", name: "Together AI", baseUrl: "https://api.together.xyz/v1", api: "openai", authRequired: true, docUrl: "https://api.together.ai/settings/api-keys", websiteUrl: "https://together.ai", icon: "together", iconColor: "#0F6FFF", category: "aggregator" },
  { id: "huggingface", name: "Hugging Face", baseUrl: "https://router.huggingface.co/v1", api: "openai", keyEnvVar: "HF_TOKEN", authRequired: true, docUrl: "https://huggingface.co/settings/tokens", websiteUrl: "https://huggingface.co", icon: "huggingface", category: "aggregator" },
  { id: "nous", name: "Nous Research", baseUrl: "https://inference-api.nousresearch.com/v1", api: "openai", authRequired: true, docUrl: "https://portal.nousresearch.com/", websiteUrl: "https://nousresearch.com", icon: "hermes", iconColor: "#7C3AED", category: "official" },
  { id: "novita", name: "Novita AI", baseUrl: "https://api.novita.ai/v3/openai", api: "openai", authRequired: true, docUrl: "https://novita.ai", websiteUrl: "https://novita.ai", icon: "novita", iconColor: "#000000", category: "aggregator" },
  { id: "aihubmix", name: "AiHubMix", baseUrl: "https://aihubmix.com/v1", api: "openai", authRequired: true, docUrl: "https://aihubmix.com", websiteUrl: "https://aihubmix.com", icon: "aihubmix", iconColor: "#006FFB", category: "aggregator" },
  { id: "cherryin", name: "CherryIN", baseUrl: "https://open.cherryin.net", api: "anthropic-messages", authRequired: true, docUrl: "https://open.cherryin.ai/console/token", websiteUrl: "https://open.cherryin.ai", icon: "cherryin", category: "aggregator" },
  { id: "eflowcode", name: "E-FlowCode", baseUrl: "https://e-flowcode.cc", api: "anthropic-messages", authRequired: true, docUrl: "https://e-flowcode.cc", websiteUrl: "https://e-flowcode.cc", icon: "eflowcode", iconColor: "#000000", category: "third_party" },
  { id: "therouter", name: "TheRouter", baseUrl: "https://api.therouter.ai/v1", api: "openai", authRequired: true, docUrl: "https://dashboard.therouter.ai", websiteUrl: "https://therouter.ai", category: "aggregator" },
  { id: "amux", name: "Amux", baseUrl: "https://api.amux.ai/v1", api: "openai", authRequired: true, docUrl: "https://amux.ai", websiteUrl: "https://amux.ai", icon: "amux", category: "aggregator" },
  { id: "packycode", name: "PackyCode", baseUrl: "https://www.packyapi.ai", api: "anthropic-messages", authRequired: true, docUrl: "https://www.packyapi.ai/register", websiteUrl: "https://www.packyapi.ai", icon: "packycode", category: "third_party" },
  { id: "zetaapi", name: "ZetaAPI", baseUrl: "https://api.zetaapi.ai/v1", api: "openai", authRequired: true, docUrl: "https://zetaapi.ai", websiteUrl: "https://zetaapi.ai", icon: "zetaapi", category: "aggregator" },
  { id: "apinebula", name: "APINebula", baseUrl: "https://apinebula.ai/v1", api: "openai", authRequired: true, docUrl: "https://apinebula.ai", websiteUrl: "https://apinebula.ai", icon: "apinebula", category: "third_party" },
  { id: "aicodemirror", name: "AICodeMirror", baseUrl: "https://api.aicodemirror.ai/api/claudecode", api: "anthropic-messages", authRequired: true, docUrl: "https://www.aicodemirror.ai/register", websiteUrl: "https://www.aicodemirror.ai", icon: "aicodemirror", iconColor: "#000000", category: "third_party" },
  { id: "aigocode", name: "AIGoCode", baseUrl: "https://api.aigocode.app", api: "anthropic-messages", authRequired: true, docUrl: "https://aigocode.app", websiteUrl: "https://aigocode.app", icon: "aigocode", iconColor: "#5B7FFF", category: "third_party" },
  { id: "aicoding", name: "AICoding", baseUrl: "https://api.aicoding.inc", api: "anthropic-messages", authRequired: true, docUrl: "https://aicoding.inc", websiteUrl: "https://aicoding.inc", icon: "aicoding", iconColor: "#000000", category: "third_party" },
  { id: "subrouter", name: "SubRouter", baseUrl: "https://subrouter.ai/v1", api: "openai", authRequired: true, docUrl: "https://subrouter.ai/register", websiteUrl: "https://subrouter.ai", icon: "subrouter", category: "aggregator" },
  { id: "apikeyfun", name: "APIKEY.FUN", baseUrl: "https://api.apikey.fun", api: "anthropic-messages", authRequired: true, docUrl: "https://apikey.fun/register", websiteUrl: "https://apikey.fun", icon: "apikeyfun", category: "third_party" },
  { id: "code0", name: "Code0", baseUrl: "https://code0.ai/v1", api: "openai", authRequired: true, docUrl: "https://code0.ai", websiteUrl: "https://code0.ai", icon: "code0", category: "aggregator" },
  { id: "teamorouter", name: "TeamoRouter", baseUrl: "https://api.teamorouter.com/v1", api: "openai", authRequired: true, docUrl: "https://teamorouter.com", websiteUrl: "https://teamorouter.com", icon: "teamorouter", category: "aggregator" },
  { id: "claudecn", name: "ClaudeCN", baseUrl: "https://claudecn.top", api: "anthropic-messages", authRequired: true, docUrl: "https://claudecn.top", websiteUrl: "https://claudecn.top", icon: "claudecn", category: "third_party" },
  { id: "runapi", name: "RunAPI", baseUrl: "https://runapi.co", api: "anthropic-messages", authRequired: true, docUrl: "https://runapi.co/register", websiteUrl: "https://runapi.co", icon: "runapi", category: "aggregator" },
  { id: "shengsuanyun", name: "Shengsuanyun", baseUrl: "https://router.shengsuanyun.com/api/v1", api: "openai", authRequired: true, docUrl: "https://www.shengsuanyun.com", websiteUrl: "https://www.shengsuanyun.com", icon: "shengsuanyun", category: "aggregator" },
  { id: "nekocode", name: "NekoCode", baseUrl: "https://nekocode.ai/v1", api: "openai", authRequired: true, docUrl: "https://nekocode.ai", websiteUrl: "https://nekocode.ai", icon: "nekocode", category: "aggregator" },
  { id: "a6api", name: "A6API", baseUrl: "https://api.a6api.com/v1", api: "openai", authRequired: true, docUrl: "https://a6api.com", websiteUrl: "https://www.a6api.com", icon: "a6api", category: "aggregator" },
  { id: "atlascloud", name: "AtlasCloud", baseUrl: "https://api.atlascloud.ai/v1", api: "openai", authRequired: true, docUrl: "https://www.atlascloud.ai", websiteUrl: "https://www.atlascloud.ai", icon: "atlascloud", category: "aggregator" },
  { id: "compshare", name: "Compshare", baseUrl: "https://api.modelverse.cn/v1", api: "openai", authRequired: true, docUrl: "https://www.compshare.cn", websiteUrl: "https://www.compshare.cn", icon: "ucloud", iconColor: "#000000", category: "aggregator" },
  { id: "compshare-coding", name: "Compshare Coding Plan", baseUrl: "https://cp.compshare.cn/v1", api: "openai", authRequired: true, docUrl: "https://www.compshare.cn", websiteUrl: "https://www.compshare.cn", icon: "ucloud", iconColor: "#000000", category: "aggregator" },
  { id: "ccsub", name: "CCSub", baseUrl: "https://www.ccsub.net/v1", api: "openai", authRequired: true, docUrl: "https://www.ccsub.net", websiteUrl: "https://www.ccsub.net", icon: "ccsub", category: "aggregator" },
  { id: "sssaicode", name: "SSSAiCode", baseUrl: "https://node-hk.sssaicodeapi.com/api", api: "anthropic-messages", authRequired: true, docUrl: "https://sssaicodeapi.com", websiteUrl: "https://sssaicodeapi.com", icon: "sssaicode", iconColor: "#000000", category: "third_party" },
  { id: "micu", name: "Micu", baseUrl: "https://www.micuapi.ai", api: "anthropic-messages", authRequired: true, docUrl: "https://www.micuapi.ai", websiteUrl: "https://www.micuapi.ai", icon: "micu", iconColor: "#000000", category: "third_party" },
  { id: "rightcode", name: "RightCode", baseUrl: "https://www.rightapi.ai/claude", api: "anthropic-messages", authRequired: true, docUrl: "https://www.rightapi.ai", websiteUrl: "https://www.rightapi.ai", icon: "rc", iconColor: "#E96B2C", category: "third_party" },
  { id: "etok", name: "ETok.ai", baseUrl: "https://api.etok.ai", api: "anthropic-messages", authRequired: true, docUrl: "https://etok.ai", websiteUrl: "https://etok.ai", icon: "etok", iconColor: "#000000", category: "third_party" },
  { id: "cubence", name: "Cubence", baseUrl: "https://api.cubence.com", api: "anthropic-messages", authRequired: true, docUrl: "https://cubence.com", websiteUrl: "https://cubence.com", icon: "cubence", iconColor: "#000000", category: "third_party" },
  { id: "crazyrouter", name: "CrazyRouter", baseUrl: "https://cn.crazyrouter.com", api: "anthropic-messages", authRequired: true, docUrl: "https://www.crazyrouter.com", websiteUrl: "https://www.crazyrouter.com", icon: "crazyrouter", iconColor: "#000000", category: "third_party" },
  { id: "dmxapi", name: "DMXAPI", baseUrl: "https://www.dmxapi.cn/v1", api: "openai", authRequired: true, docUrl: "https://www.dmxapi.cn", websiteUrl: "https://www.dmxapi.cn", category: "aggregator" },
  { id: "qiniu", name: "Qiniu", baseUrl: "https://api.qnaigc.com/v1", api: "openai", authRequired: true, docUrl: "https://www.qiniu.com", websiteUrl: "https://www.qiniu.com", icon: "qiniu", category: "aggregator" },
  { id: "pipellm", name: "PIPELLM", baseUrl: "https://cc-api.pipellm.ai", api: "anthropic-messages", authRequired: true, docUrl: "https://code.pipellm.ai", websiteUrl: "https://code.pipellm.ai", icon: "pipellm", category: "aggregator" },
  // ── Local servers — no key needed ──────────────────────────────────
  { id: "ollama", name: "Ollama (local)", baseUrl: "http://127.0.0.1:11434/v1", api: "ollama", authRequired: false, docUrl: "https://ollama.com", websiteUrl: "https://ollama.com", icon: "ollama", category: "custom" },
  { id: "lmstudio", name: "LM Studio (local)", baseUrl: "http://127.0.0.1:1234/v1", api: "openai", authRequired: false, docUrl: "https://lmstudio.ai", websiteUrl: "https://lmstudio.ai", category: "custom" },
];

/** Static model lists per preset id, keyed by provider identity (same endpoint
 *  + auth). Used when the live `/models` probe fails or returns nothing, so
 *  the user still gets a sensible picker. Aggregators without a bounded
 *  catalogue and local (`ollama`/`lmstudio`) presets have no curated list —
 *  live fetch is the source. */
export const CURATED_MODELS: Readonly<Record<string, readonly string[]>> = {
  minimax: ["MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.5", "MiniMax-M2.1", "MiniMax-M2"],
  "minimax-cn": ["MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.5", "MiniMax-M2.1", "MiniMax-M2"],
  anthropic: ["claude-fable-5", "claude-opus-4-8", "claude-sonnet-5", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5", "claude-opus-4-5-20251101", "claude-sonnet-4-5-20250929", "claude-opus-4-20250514", "claude-sonnet-4-20250514", "claude-haiku-4-5-20251001"],
  openai: ["gpt-5.6-sol", "gpt-5.6-sol-pro", "gpt-5.6-terra", "gpt-5.6-terra-pro", "gpt-5.6-luna", "gpt-5.6-luna-pro", "gpt-5.5", "gpt-5.5-pro", "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano", "gpt-5-mini", "gpt-5.3-codex", "gpt-4.1", "gpt-4o", "gpt-4o-mini"],
  deepseek: ["deepseek-v4-pro", "deepseek-v4-flash", "deepseek-chat", "deepseek-reasoner"],
  zai: ["glm-5.2", "glm-5.1", "glm-5", "glm-5v-turbo", "glm-5-turbo", "glm-4.7", "glm-4.5", "glm-4.5-flash"],
  kimi: ["kimi-k2.7-code", "kimi-k2.6", "kimi-k2.5", "kimi-for-coding", "kimi-k2-thinking", "kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
  "kimi-cn": ["kimi-k2.6", "kimi-k2.5", "kimi-k2-thinking", "kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
  "kimi-for-coding": ["kimi-for-coding"],
  alibaba: ["qwen3.7-max", "qwen3.6-plus", "kimi-k2.5", "qwen3.5-plus", "qwen3-coder-plus", "qwen3-coder-next", "glm-5", "glm-4.7", "MiniMax-M2.5"],
  copilot: ["gpt-5.4", "claude-sonnet-4.6", "gemini-3.1-pro-preview", "gpt-5.4-mini", "gpt-4.1", "gpt-4o"],
  zhipu: ["glm-5.1"],
  bailian: ["qwen3-coder-plus", "qwen3-max"],
  "bailian-coding": ["qwen3-coder-plus", "qwen3-max"],
  stepfun: ["step-3.5-flash", "step-3.5-flash-2603"],
  xiaomi: ["mimo-v2.5-pro", "mimo-v2.5", "mimo-v2-pro", "mimo-v2-omni", "mimo-v2-flash"],
  siliconflow: ["Pro/MiniMaxAI/MiniMax-M2.7"],
  "siliconflow-en": ["MiniMaxAI/MiniMax-M2.7"],
  modelscope: ["ZhipuAI/GLM-5.1"],
  "doubao-seed": ["doubao-seed-2-1-pro-260628"],
  "volcengine-agentplan": ["ark-code-latest"],
  byteplus: ["ark-code-latest"],
  longcat: ["LongCat-2.0"],
  bailing: ["Ling-2.5-1T"],
  openrouter: ["anthropic/claude-opus-5", "anthropic/claude-sonnet-5", "anthropic/claude-haiku-4-5", "openai/gpt-5.6-sol", "google/gemini-3.6-flash"],
  nvidia: ["moonshotai/kimi-k2.5", "nvidia/nemotron-3-ultra-550b-a55b", "nvidia/nemotron-3-super-120b-a12b", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "z-ai/glm-5.2", "minimaxai/minimax-m3"],
  together: ["Qwen/Qwen3-Coder-480B-A35B-Instruct", "deepseek-ai/DeepSeek-V3.2", "meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8"],
  huggingface: ["moonshotai/Kimi-K2.5", "Qwen/Qwen3.5-397B-A17B", "Qwen/Qwen3.5-35B-A3B", "deepseek-ai/DeepSeek-V3.2", "MiniMaxAI/MiniMax-M2.5", "zai-org/GLM-5", "XiaomiMiMo/MiMo-V2-Flash", "moonshotai/Kimi-K2-Thinking", "moonshotai/Kimi-K2.6"],
  nous: ["Hermes-4-405B", "Hermes-4-70B"],
  novita: ["zai-org/glm-5.1"],
  aihubmix: ["gpt-5.6-sol"],
  cherryin: ["anthropic/claude-opus-5", "anthropic/claude-sonnet-5"],
  eflowcode: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  therouter: ["openai/gpt-5.6-sol", "openai/gpt-5.4-mini", "openai/gpt-5.4-nano"],
  amux: ["gpt-5.6-sol"],
  packycode: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  zetaapi: ["gpt-5.6-sol"],
  apinebula: ["gpt-5.6-sol"],
  aicodemirror: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  aigocode: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  aicoding: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  subrouter: ["gpt-5.6-sol"],
  apikeyfun: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"],
  code0: ["gpt-5.6-sol"],
  teamorouter: ["gpt-5.6-sol"],
  claudecn: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"],
  runapi: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"],
  shengsuanyun: ["openai/gpt-5.6-sol"],
  nekocode: ["gpt-5.6-sol"],
  a6api: ["gpt-5.6-sol"],
  atlascloud: ["zai-org/glm-5.1"],
  compshare: ["gpt-5.6-sol"],
  "compshare-coding": ["gpt-5.6-sol"],
  ccsub: ["gpt-5.6-sol"],
  sssaicode: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  micu: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  rightcode: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  etok: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  cubence: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  crazyrouter: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
  dmxapi: ["gpt-5.6-sol"],
  qiniu: ["gpt-5.6-sol"],
  pipellm: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
};

/** Look up a preset by id (the providers key). */
export function getPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id);
}
