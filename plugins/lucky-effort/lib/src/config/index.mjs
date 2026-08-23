import { __esmMin } from "../../_virtual/_rolldown/runtime.mjs";
import { init_schemas } from "./schemas.mjs";
import { getLuckyDir, init_defaults } from "./defaults.mjs";
import { init_migrations } from "./migrations.mjs";
import { init_env } from "./env.mjs";
import "fs";
import { join } from "path";
var init_config = __esmMin((() => {
	init_schemas();
	init_defaults();
	init_migrations();
	init_env();
	join(getLuckyDir(), "config.json");
}));
//#endregion
init_defaults();
init_env();
init_config();
export { getLuckyDir, init_config };
