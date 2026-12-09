import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/.next/**', '**/dist/**', 'prototype/**', 'docs/**', '**/next-env.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  // Command-line scripts a person runs and reads. The .mjs ones are Node, not browser.
  { files: ['**/scripts/**/*.ts'], rules: { 'no-console': 'off' } },
  {
    files: ['**/scripts/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', URL: 'readonly', Buffer: 'readonly' } },
    rules: { 'no-console': 'off' },
  },
  // The command-line tool: plain Node JavaScript, no build step.
  {
    files: ['packages/cli/src/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', globalThis: 'readonly' } },
  },
  // The Chrome extension: plain browser JavaScript, no build step.
  {
    files: ['apps/extension/src/**/*.js', 'apps/extension/dev/**/*.js'],
    languageOptions: {
      globals: {
        chrome: 'readonly', window: 'readonly', document: 'readonly', fetch: 'readonly', Response: 'readonly', URL: 'readonly',
        Blob: 'readonly', crypto: 'readonly', console: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly',
        Event: 'readonly', Node: 'readonly', structuredClone: 'readonly',
      },
    },
  },
);
