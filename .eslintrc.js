/**
 * ESLint flat config — TypeScript + comment hygiene + code-quality plugins;
 * formatting is Prettier's job (eslint-config-prettier disables stylistic
 * rules to avoid conflicts).
 *
 * dsh upstream has no published ESLint/Prettier preset to inherit (it lints
 * with oxlint); this file is lucky's source of truth for lint rules.
 */
import js from '@eslint/js';
import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import prettier from 'eslint-config-prettier';
import importX from 'eslint-plugin-import-x';
import promise from 'eslint-plugin-promise';
import sonarjs from 'eslint-plugin-sonarjs';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/', 'node_modules/', 'plugins/*/lib/', 'plugins/*/dist/'],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,
  importX.flatConfigs.recommended,
  promise.configs['flat/recommended'],
  sonarjs.configs.recommended,
  comments.recommended,
  prettier,

  {
    files: ['src/**/*.ts', 'plugins/*/src/**/*.ts'],
    plugins: {
      import: importX,
    },
    languageOptions: {
      parserOptions: {
        // Type-aware rules are enabled selectively below; the project service
        // covers both the src tree and the plugin workspaces in one pass.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
        },
      },
    },
    rules: {
      // ── comment hygiene ────────────────────────────────────────────────
      // Comments must carry content and explain intent, never narrate code.
      'spaced-comment': ['error', 'always', { markers: ['/'] }],
      'no-warning-comments': ['warn', { terms: ['todo', 'fixme', 'hack'], location: 'start' }],
      '@eslint-community/eslint-comments/require-description': ['error', { ignore: ['eslint-enable'] }],

      // ── code quality ───────────────────────────────────────────────────
      // sonarjs deep-analysis rules flag ~10k legacy sites; per the cleanup
      // plan they start as warnings and graduate to errors as dirs get
      // cleaned. Everything below stays an error.
      ...Object.fromEntries(Object.entries(sonarjs.configs.recommended.rules).map(([key]) => [key, 'warn'])),
      eqeqeq: ['error', 'smart'],
      curly: ['error', 'multi-line'],
      'no-var': 'error',
      'prefer-const': 'error',
      'object-shorthand': ['warn', 'always'],
      'prefer-template': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-debugger': 'error',

      // ── imports ────────────────────────────────────────────────────────
      'import/order': [
        'warn',
        {
          groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index'],
          'newlines-between': 'never',
        },
      ],
      // NodeNext .js specifiers over path aliases (@/*) are intentional;
      // tsc is the authority for resolution correctness.
      'import/no-unresolved': 'off',
      'import/no-cycle': ['error', { maxDepth: 4 }],

      // ── TypeScript ─────────────────────────────────────────────────────
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': ['warn', { fixToUnknown: false, ignoreRestArgs: true }],
      '@typescript-eslint/explicit-function-return-type': [
        'warn',
        { allowExpressions: true, allowTypedFunctionExpressions: true },
      ],
      '@typescript-eslint/naming-convention': [
        'warn',
        { selector: 'typeLike', format: ['PascalCase'] },
        { selector: 'enumMember', format: ['PascalCase'] },
        { selector: 'variableLike', format: ['camelCase', 'UPPER_CASE'], leadingUnderscore: 'allow' },
      ],
    },
  }
);
