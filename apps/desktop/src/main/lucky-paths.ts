import { homedir } from 'node:os';
import { join } from 'node:path';

const LUCKY = join(homedir(), '.lucky');

export const PATHS = {
  root: LUCKY,
  characters: join(LUCKY, 'characters'),
  live2d: join(LUCKY, 'live2d'),
  persona: (id: string) => join(LUCKY, 'characters', id, 'persona.json'),
};
