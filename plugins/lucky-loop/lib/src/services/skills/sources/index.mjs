import { skillshAdapter } from "./skillsh.mjs";
import { githubAdapter } from "./github.mjs";
import { claudeMarketplaceAdapter } from "./claude-marketplace.mjs";
import { clawhubAdapter } from "./clawhub.mjs";
import { lobehubAdapter } from "./lobehub.mjs";
import { wellKnownAdapter } from "./well-known.mjs";
import { urlAdapter } from "./url.mjs";
//#region src/services/skills/sources/index.ts
const SKILL_ADAPTERS = {
	skillsh: skillshAdapter,
	github: githubAdapter,
	"claude-marketplace": claudeMarketplaceAdapter,
	clawhub: clawhubAdapter,
	lobehub: lobehubAdapter,
	"well-known": wellKnownAdapter,
	url: urlAdapter
};
//#endregion
export { SKILL_ADAPTERS };
