import { Command } from "commander";
import chalk from "chalk";
import {
  importFile,
  importDirectory,
  searchKnowledge,
  listKnowledge,
  getKnowledgeStats,
  deleteKnowledge,
} from "../../services/knowledge.js";

export function createKnowledgeCommand(): Command {
  const knowledgeCmd = new Command("knowledge");
  knowledgeCmd.description("Knowledge base management commands");

  // lucky knowledge import <path> [name]
  knowledgeCmd
    .command("import")
    .arguments("<path> [name]")
    .description("Import a file or directory into the knowledge base")
    .action(async (path: string, name?: string) => {
      try {
        const stats = await getKnowledgeStats();
        const isDir = path.includes("*") || path.includes("?") ||
          (await import("fs")).statSync(path).isDirectory?.();

        if (isDir) {
          console.log(chalk.blue(`Importing directory: ${path}`));
          const ids = await importDirectory(path);
          console.log(chalk.green(`Successfully imported ${ids.length} files to knowledge base`));
          console.log(chalk.gray(`Index location: ${stats.indexPath}`));
        } else {
          console.log(chalk.blue(`Importing file: ${path}`));
          const id = await importFile(path, name);
          console.log(chalk.green(`Successfully imported file as document: ${id}`));
          console.log(chalk.gray(`Index location: ${stats.indexPath}`));
        }
      } catch (error) {
        console.error(chalk.red(`Error importing: ${error instanceof Error ? error.message : error}`));
        process.exit(1);
      }
    });

  // lucky knowledge search <query>
  knowledgeCmd
    .command("search")
    .arguments("<query>")
    .description("Search the knowledge base semantically")
    .option("-l, --limit <number>", "Maximum number of results", "10")
    .action(async (query: string, options: { limit: string }) => {
      try {
        const limit = parseInt(options.limit, 10) || 10;
        console.log(chalk.blue(`Searching for: "${query}"`));
        console.log(chalk.gray("─".repeat(60)));

        const results = await searchKnowledge(query, limit);

        if (results.length === 0) {
          console.log(chalk.yellow("No results found"));
          return;
        }

        for (let i = 0; i < results.length; i++) {
          const result = results[i];
          console.log(chalk.cyan(`${i + 1}. ${result.name}`));
          console.log(chalk.gray(`   Type: ${result.docType} | Score: ${result.score.toFixed(4)}`));
          // Show first 200 chars of content
          const preview = result.content.substring(0, 200);
          console.log(chalk.white(preview));
          if (result.content.length > 200) {
            console.log(chalk.gray("   [...]"));
          }
          console.log();
        }

        console.log(chalk.gray(`Found ${results.length} result(s)`));
      } catch (error) {
        console.error(chalk.red(`Error searching: ${error instanceof Error ? error.message : error}`));
        process.exit(1);
      }
    });

  // lucky knowledge list
  knowledgeCmd
    .command("list")
    .description("List all documents in the knowledge base")
    .action(async () => {
      try {
        const stats = await getKnowledgeStats();
        const documents = await listKnowledge();

        console.log(chalk.blue("Knowledge Base Contents"));
        console.log(chalk.gray("─".repeat(60)));
        console.log(chalk.gray(`Index location: ${stats.indexPath}`));
        console.log(chalk.gray(`Total documents: ${stats.documents}`));
        console.log(chalk.gray("─".repeat(60)));

        if (documents.length === 0) {
          console.log(chalk.yellow("No documents in knowledge base"));
          console.log(chalk.gray("Use 'lucky knowledge import <path>' to add documents"));
          return;
        }

        for (let i = 0; i < documents.length; i++) {
          const doc = documents[i];
          console.log(chalk.cyan(`${i + 1}. ${doc.name}`));
          console.log(chalk.gray(`   URI: ${doc.uri}`));
          console.log(chalk.gray(`   Type: ${doc.docType}`));
          console.log(chalk.gray(`   Content length: ${doc.content.length} chars`));
          console.log();
        }
      } catch (error) {
        console.error(chalk.red(`Error listing: ${error instanceof Error ? error.message : error}`));
        process.exit(1);
      }
    });

  // lucky knowledge delete <id>
  knowledgeCmd
    .command("delete")
    .arguments("<id>")
    .description("Delete a document from the knowledge base")
    .action(async (id: string) => {
      try {
        await deleteKnowledge(id);
        console.log(chalk.green(`Deleted document: ${id}`));
      } catch (error) {
        console.error(chalk.red(`Error deleting: ${error instanceof Error ? error.message : error}`));
        process.exit(1);
      }
    });

  // lucky knowledge stats
  knowledgeCmd
    .command("stats")
    .description("Show knowledge base statistics")
    .action(async () => {
      try {
        const stats = await getKnowledgeStats();
        console.log(chalk.blue("Knowledge Base Statistics"));
        console.log(chalk.gray("─".repeat(40)));
        console.log(chalk.white(`Documents: ${stats.documents}`));
        console.log(chalk.white(`Index path: ${stats.indexPath}`));
      } catch (error) {
        console.error(chalk.red(`Error getting stats: ${error instanceof Error ? error.message : error}`));
        process.exit(1);
      }
    });

  return knowledgeCmd;
}