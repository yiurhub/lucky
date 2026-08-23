import "./schemas.mjs";
import { getLuckyDir } from "./defaults.mjs";
import "./migrations.mjs";
import "./env.mjs";
import "fs";
import { join } from "path";
join(getLuckyDir(), "config.json");
//#endregion
export { getLuckyDir };
