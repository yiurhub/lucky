import { base, desktopBlock, ignores } from '../../eslint.config.js';

export default [ignores, ...base, ...desktopBlock(['**/*.{ts,tsx}'])];
