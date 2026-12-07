import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', 'docs/evidence/**', '.local/**', '**/playwright-report/**', '**/test-results/**', 'examples/reference-game.js', 'examples/imported-live/**'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended.map(config => ({ ...config, files: ['**/*.{ts,tsx}'] })),
  {
    files: ['**/*.{mjs,js}'],
    languageOptions: { globals: Object.fromEntries([
      'Buffer', 'Blob', 'FormData', 'console', 'process', 'fetch', 'performance', 'AbortSignal', 'URL', 'URLSearchParams',
      'document', 'window', 'location', 'HTMLCanvasElement', 'Image', 'AudioContext', 'requestAnimationFrame',
      'cancelAnimationFrame', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
      'addEventListener', 'parent', 'devicePixelRatio', 'structuredClone', 'crypto', 'TextDecoder', 'TextEncoder',
    ].map(name => [name, 'readonly'])) },
  },
);
