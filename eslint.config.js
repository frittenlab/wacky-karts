import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/', 'coverage/', 'node_modules/', 'deploy/', 'raw-assets/', 'public/media/'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.browser,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Node-based build scripts (asset pipeline etc.)
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
  },
  {
    // M-20 (config split): sim modules take tuning from config/sim only.
    // The look half (config/render) and the composed barrel (config/index,
    // still imported as "<path>/config") are for render/, ui/ and the
    // bootstrap modules (main.ts, core/Game.ts, which reads
    // CONFIG.graphics.defaultQuality).
    files: ['src/**/*.ts'],
    ignores: ['src/config/**', 'src/render/**', 'src/ui/**', 'src/core/Game.ts', 'src/main.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              // Anchored so "../config/sim" stays allowed: group globs
              // partial-match and would flag it too.
              regex: '(^|/)config(/index|/render)?$',
              message:
                'Sim modules must import tuning from "<path>/config/sim" (M20); the render/look config is render-only.',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
