import { getLuckyDir } from "../../../config/defaults.mjs";
import { init_config } from "../../../config/index.mjs";
import "../../../services/bootstrap/events.mjs";
import "../../tools/bash/shell.mjs";
import "@langchain/core/messages";
import { join } from "path";
import "fs/promises";
//#region src/agents/coordinator/dispatch/task.ts
init_config();
join(getLuckyDir(), "bg-tasks");
//#endregion
export {};
