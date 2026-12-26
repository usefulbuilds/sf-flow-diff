// Renders a comparison to preview/index.html so the canvas can be checked in a browser,
// without VS Code. Usage: node scripts/preview.mjs [before.xml after.xml]
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { buildViewModel } from '../dist/core.mjs';

const [before = 'samples/before.flow-meta.xml', after = 'samples/after.flow-meta.xml'] = process.argv.slice(2);
const read = (p) => (p === '-' ? undefined : readFileSync(p, 'utf8'));
const vm = buildViewModel({
  fileName: after.split('/').pop(),
  beforeLabel: 'HEAD',
  afterLabel: 'Working copy',
  before: read(before),
  after: read(after),
});

mkdirSync('preview', { recursive: true });
copyFileSync('media/webview.css', 'preview/webview.css');
copyFileSync('media/webview.js', 'preview/webview.js');
writeFileSync(
  'preview/index.html',
  `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Flow Diff preview</title>
<link rel="stylesheet" href="webview.css">
</head>
<body>
<div id="app"></div>
<script>window.__FLOW_DIFF_DATA__ = ${JSON.stringify(vm).replace(/</g, '\\u003c')};</script>
<script src="webview.js"></script>
</body>
</html>
`,
);
console.log(vm.error ? `error: ${vm.error}` : `preview/index.html written: ${JSON.stringify(vm.diff.counts)}`);
