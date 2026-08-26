import { Command } from 'commander';
import chalk from 'chalk';
import { searchKnowledge, listKnowledgeBases, addKnowledge, getKnowledgeStats } from '@/services/memory/knowledge.js';

export function createKnowledgeCommand(): Command {
  const knowledgeCmd = new Command('knowledge').description('Knowledge base management');

  knowledgeCmd
    .command('search')
    .arguments('<query>')
    .description('Search knowledge base')
    .action(async (query: string) => {
      try {
        const results = await searchKnowledge(query);
        if (results.length === 0) {
          console.log(chalk.yellow('No results'));
          return;
        }
        for (let i = 0; i < results.length; i++) {
          const r = results[i];
          console.log(chalk.cyan(`${i + 1}. ${r.name}`));
          console.log(chalk.white(r.content.substring(0, 200)));
          if (r.content.length > 200) console.log(chalk.gray('   [...]'));
          console.log();
        }
        console.log(chalk.gray(`Found ${results.length} result(s)`));
      } catch (e: any) {
        console.error(chalk.red(e.message));
      }
    });

  knowledgeCmd
    .command('list')
    .description('List knowledge bases')
    .action(async () => {
      try {
        const stats = await getKnowledgeStats();
        console.log(chalk.blue('Knowledge Bases'));
        console.log(chalk.gray('─'.repeat(40)));
        console.log(chalk.white(`Characters: ${stats.characters.join(', ') || '(none)'}`));
        console.log(chalk.white(`Documents: ${stats.documents}`));
      } catch (e: any) {
        console.error(chalk.red(e.message));
      }
    });

  knowledgeCmd
    .command('add')
    .arguments('<charId> <name> <content>')
    .description('Add knowledge entry')
    .action(async (charId: string, name: string, content: string) => {
      try {
        const doc = await addKnowledge(charId, name, content);
        console.log(chalk.green(`Added: ${doc.name} for character ${charId}`));
      } catch (e: any) {
        console.error(chalk.red(e.message));
      }
    });

  knowledgeCmd
    .command('stats')
    .description('Knowledge stats')
    .action(async () => {
      try {
        const stats = await getKnowledgeStats();
        console.log(chalk.white(`Characters: ${stats.characters.length}`));
        console.log(chalk.white(`Documents: ${stats.documents}`));
      } catch (e: any) {
        console.error(chalk.red(e.message));
      }
    });

  return knowledgeCmd;
}
