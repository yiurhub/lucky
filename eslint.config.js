/**
 * Shared ESLint flat config — one rule set for apps/*, plugins/* and
 * scripts/. Formatting is Prettier's job (eslint-config-prettier disables
 * stylistic rules to avoid conflicts). Workspaces import the exported
 * blocks with minimal per-app overrides; the default export is the
 * repo-wide config used by the root `lint` script.
 */
import js from '@eslint/js';
import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import importX from 'eslint-plugin-import-x';
import promise from 'eslint-plugin-promise';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import sonarjs from 'eslint-plugin-sonarjs';
import tseslint from 'typescript-eslint';

export const ignores = {
  ignores: [
    '**/node_modules/',
    '**/dist/',
    '**/out/',
    '**/lib/',
    '**/release/',
    '**/coverage/',
    // Third-party minified SDK blob — never lint it. Pattern is cwd-relative
    // in flat config, so scope it under ** to work from root and workspace.
    '**/renderer/public/**',
  ],
};

/** Rule set shared by every TS/TSX file in the monorepo. */
export const base = tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  importX.flatConfigs.recommended,
  promise.configs['flat/recommended'],
  comments.recommended,
  prettier,
  {
    // Plain JS sources (root scripts, config files) run on bare Node.
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // CommonJS build scripts use require by design.
    files: ['**/*.cjs'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    plugins: {
      sonarjs,
    },
    settings: {
      // import-x v4 native resolver key; tsc stays the authority for
      // resolution correctness (NodeNext .js specifiers / path aliases).
      'import-x/resolver': { typescript: { alwaysTryTypes: true } },
    },
    rules: {
      'import-x/no-unresolved': 'off',
      'import-x/order': [
        'warn',
        {
          groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index'],
          'newlines-between': 'never',
        },
      ],

      // ── comment hygiene ──────────────────────────────────────────────
      // Comments must carry content and explain intent, never narrate code.
      'spaced-comment': ['error', 'always', { markers: ['/'] }],
      'no-warning-comments': ['warn', { terms: ['todo', 'fixme', 'hack'], location: 'start' }],

      // ── code quality ─────────────────────────────────────────────────
      // sonarjs deep-analysis rules flag thousands of legacy sites; they
      // stay warnings until their directories get cleaned.
      ...Object.fromEntries(Object.entries(sonarjs.configs.recommended.rules ?? {}).map(([key]) => [key, 'warn'])),
      // Side-effect-only .then() callbacks are idiomatic across the desktop
      // renderer; forcing a return there is churn without bug value.
      'promise/always-return': 'warn',
      eqeqeq: ['error', 'smart'],
      // Best-effort IO swallows errors in empty catch blocks by design.
      'no-empty': ['error', { allowEmptyCatch: true }],
      curly: ['error', 'multi-line'],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-cond-assign': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-debugger': 'error',

      // ── TypeScript ───────────────────────────────────────────────────
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Single-extends interfaces are load-bearing in plugins — cordis
      // context merging is expressed exactly that way.
      '@typescript-eslint/no-empty-object-type': ['error', { allowInterfaces: 'with-single-extends' }],
      '@typescript-eslint/no-unused-expressions': 'warn',
      '@typescript-eslint/no-explicit-any': ['warn', { ignoreRestArgs: true }],
      '@typescript-eslint/naming-convention': [
        'warn',
        { selector: 'typeLike', format: ['PascalCase'] },
        { selector: 'enumMember', format: ['PascalCase'] },
        { selector: 'variableLike', format: ['camelCase', 'UPPER_CASE'], leadingUnderscore: 'allow' },
      ],
    },
  },
);

/** Type-aware + deep-analysis rules for the backend tree. */
const commentsPlugin = comments.recommended.plugins['@eslint-community/eslint-comments'];
export const serverBlock = (files) =>
  tseslint.config({
    files,
    plugins: {
      '@eslint-community/eslint-comments': commentsPlugin,
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
      },
    },
    rules: {
      '@eslint-community/eslint-comments/require-description': ['error', { ignore: ['eslint-enable'] }],
      'object-shorthand': ['warn', 'always'],
      'prefer-template': 'warn',
      'import-x/no-cycle': ['error', { maxDepth: 4 }],
      '@typescript-eslint/explicit-function-return-type': [
        'warn',
        { allowExpressions: true, allowTypedFunctionExpressions: true },
      ],
    },
  });

/** React rules for the desktop renderer/main trees. */
export const desktopBlock = (files) =>
  tseslint.config({
    files,
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': 'warn',
      'no-useless-assignment': 'warn',
    },
  });

export default tseslint.config(
  ignores,
  ...base,
  ...serverBlock(['apps/server/src/**/*.ts']),
  ...desktopBlock(['apps/desktop/**/*.{ts,tsx}']),
);
