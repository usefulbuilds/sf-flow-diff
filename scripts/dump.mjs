// Prints a comparison as text. Usage: node scripts/dump.mjs <before.xml> <after.xml>
import { readFileSync } from 'node:fs';
import { buildViewModel } from '../dist/core.mjs';

const [before, after] = process.argv.slice(2);
const vm = buildViewModel({
  fileName: after, beforeLabel: 'before', afterLabel: 'after',
  before: readFileSync(before, 'utf8'), after: readFileSync(after, 'utf8'),
});
if (vm.error) { console.error(vm.error); process.exit(1); }
const mark = { added: '+', removed: '-', modified: '~', unchanged: ' ' };
console.log(vm.diff.flowLabel, vm.diff.counts);
for (const c of vm.diff.settings) console.log(`  [flow] ${c.path}: ${c.before ?? '∅'} → ${c.after ?? '∅'}`);
for (const e of vm.diff.elements) {
  console.log(`${mark[e.status]} ${e.isNode ? 'node' : 'res '} ${e.typeLabel}: ${e.label} (${e.subtitle})${e.connectionOnly ? ' [connections only]' : ''}`);
  for (const c of e.changes) console.log(`      ${c.path}: ${c.before ?? '∅'} → ${c.after ?? '∅'}`);
}
console.log('edges:', vm.diff.edges.filter((e) => e.status !== 'unchanged').map((e) => `${mark[e.status]} ${e.source} → ${e.target}${e.label ? ` (${e.label})` : ''}`));
console.log('layout:', vm.layout.width, 'x', vm.layout.height, vm.layout.nodes.length, 'nodes', vm.layout.edges.length, 'edges');
