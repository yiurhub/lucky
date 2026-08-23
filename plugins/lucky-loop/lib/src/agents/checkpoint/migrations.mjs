import logger, { init_logger } from "../../utils/logger.mjs";
import "../../services/session/blobs.mjs";
import { init_codec } from "./codec.mjs";
import { init_schema } from "./schema.mjs";
import "./fts.mjs";
import "fs";
import "node:zlib";
import "better-sqlite3";
//#region src/agents/checkpoint/migrations.ts
init_logger();
init_codec();
init_schema();
logger("checkpoint");
//#endregion
export {};
