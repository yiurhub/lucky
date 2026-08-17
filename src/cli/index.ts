import { Command } from "commander";
import pkg from "../../package.json" with { type: "json" };
import { registerCommands } from "./commands/register.js";

export const program = new Command();

program
  .name("lucky")
  .description("AI Agent with TUI, WebSocket API, and Firecracker sandbox")
  .version(pkg.version, "-v, --version");

registerCommands(program);

export default program;