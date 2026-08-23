import { SESSIONS_DIR } from "./config.mjs";
import { join } from "path";
import "fs";
import "fs/promises";
join(SESSIONS_DIR, "history.jsonl");
//#endregion
export {};
