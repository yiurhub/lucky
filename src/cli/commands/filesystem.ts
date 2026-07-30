import { Command } from "commander";

const SESSION_OPTION = { flags: "-s, --session <id>", description: "Session ID", defaultValue: "main" };

/** `lucky write|read|find|history|diff|rollback` — filesystem snapshot ops.
 *  Lazy `await import` per action (matches the factory pattern in knowledge/mcp). */
export function createFilesystemCommands(): Command {
  const fsCmd = new Command("fs").description("Filesystem snapshot operations (write/read/find/history/diff/rollback)");

  fsCmd
    .command("write")
    .arguments("<path> <content>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Write content to a file (with git version tracking)")
    .action(async (path: string, content: string, options: { session: string }) => {
      const { writeFile } = await import("@/services/filesystem/filesystem.js");
      await writeFile(path, content, options.session);
    });

  fsCmd
    .command("read")
    .arguments("<path>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Read file content")
    .action(async (path: string, options: { session: string }) => {
      const { readFile } = await import("@/services/filesystem/filesystem.js");
      await readFile(path, options.session);
    });

  fsCmd
    .command("find")
    .arguments("<keyword>")
    .description("Search files by keyword")
    .action(async (keyword: string) => {
      const { findFiles } = await import("@/services/filesystem/filesystem.js");
      await findFiles(keyword);
    });

  fsCmd
    .command("history")
    .arguments("<path>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("View file version history")
    .action(async (path: string, options: { session: string }) => {
      const { fileHistory } = await import("@/services/filesystem/filesystem.js");
      await fileHistory(options.session);
    });

  fsCmd
    .command("diff")
    .arguments("<path> <v1> <v2>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Show differences between versions")
    .action(async (path: string, v1: string, v2: string, options: { session: string }) => {
      const { diff } = await import("@/services/filesystem/filesystem.js");
      await diff(path, v1, v2, options.session);
    });

  fsCmd
    .command("rollback")
    .arguments("<path> <version>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Rollback file to a specific version")
    .action(async (path: string, version: string, options: { session: string }) => {
      const { rollback } = await import("@/services/filesystem/filesystem.js");
      await rollback(path, version, options.session);
    });

  return fsCmd;
}