import { base, ignores, serverBlock } from '../../eslint.config.js';

export default [ignores, ...base, ...serverBlock(['src/**/*.ts'])];
