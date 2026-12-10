import { defineConfig } from 'tsup';
export default defineConfig([
  { entry: { browser: 'src/browser.ts' }, format: ['esm'], platform: 'browser', dts: true, clean: true, outExtension: () => ({ js: '.mjs' }), noExternal: ['fast-xml-parser'], target: 'es2022' },
  { entry: { cli: 'src/cli/index.ts' }, format: ['esm'], platform: 'node', outExtension: () => ({ js: '.mjs' }), noExternal: ['fast-xml-parser'], banner: { js: '#!/usr/bin/env node' }, target: 'node18' }
]);
