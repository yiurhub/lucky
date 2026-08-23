import "./schemas.mjs";
import { getLuckyDir } from "./defaults.mjs";
import "./migrations.mjs";
import "./env.mjs";
import { join } from "path";
import "fs";
join(getLuckyDir(), "config.json");
//#endregion
export { getLuckyDir };
