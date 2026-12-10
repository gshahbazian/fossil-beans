import cloudflare from '@cloudflare/oxlint-config'
import { defineConfig } from 'oxlint'

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    '/.output/',
    '/.tanstack/',
    '/.cloudflare/',
    '/.wrangler/',
    '/dist/',
    '/drizzle/',
    '/src/routeTree.gen.ts',
    '/worker-configuration.d.ts',
  ],
  jsPlugins: [
    ...(cloudflare.jsPlugins ?? []),
    '@tanstack/eslint-plugin-router',
    { name: 'fossil-beans', specifier: './tools/oxlint/no-prose-comments.ts' },
  ],
  rules: {
    '@tanstack/router/create-route-property-order': 'error',
    '@tanstack/router/route-param-names': 'error',
    'eslint/curly': ['error', 'multi-line'],
    'fossil-beans/no-prose-comments': 'error',
    'import/consistent-type-specifier-style': [
      'error',
      'prefer-top-level-if-only-type-imports',
    ],
    'typescript/array-type': 'off',
    'typescript/consistent-type-imports': [
      'error',
      { fixStyle: 'inline-type-imports' },
    ],
  },
  overrides: [
    {
      files: [
        'scripts/get-game-ids.ts',
        'src/server-entry.ts',
        'src/server/cache-purge.ts',
        'src/server/jobs/insert-games.ts',
      ],
      rules: { 'eslint/no-console': 'off' },
    },
    {
      files: ['drizzle.config.ts'],
      rules: { 'typescript/no-non-null-assertion': 'off' },
    },
    {
      files: ['src/server/db/index.ts'],
      rules: {
        'import/no-namespace': ['error', { ignore: ['./schema'] }],
      },
    },
    {
      files: ['src/routes/__root.tsx'],
      rules: {
        'unicorn/text-encoding-identifier-case': ['error', { withDash: true }],
      },
    },
  ],
})
