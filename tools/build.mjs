import { build } from 'esbuild';
await build({
  entryPoints: ['src/worker.js'], bundle: true, format: 'esm', minify: true, platform: 'browser',
  conditions: ['worker', 'browser'], outfile: 'site/_worker.js', legalComments: 'none', logLevel: 'warning',
});
console.log('built site/_worker.js');
