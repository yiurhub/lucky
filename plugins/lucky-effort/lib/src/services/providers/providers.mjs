import { init_schemas } from "../../config/schemas.mjs";
import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import "fs";
import { join } from "path";
//#region src/services/providers/providers.ts
init_config();
init_schemas();
init_logger();
logger("providers");
join(getLuckyDir(), "providers.json");
//#endregion
export {};
