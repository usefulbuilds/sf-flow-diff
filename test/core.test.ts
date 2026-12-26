import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildViewModel, type ElementDiff, type ViewModel } from '../src/core';
import { listBranches, readAtRef } from '../src/git';

const before = readFileSync('samples/before.flow-meta.xml', 'utf8');
const after = readFileSync('samples/after.flow-meta.xml', 'utf8');

const compare = (a: string | undefined, b: string | undefined): ViewModel =>
  buildViewModel({ fileName: 'x.flow-meta.xml', beforeLabel: 'HEAD', afterLabel: 'Working copy', before: a, after: b });

const element = (vm: ViewModel, key: string): ElementDiff => {
  const el = vm.diff!.elements.find((e) => e.key === key);
  assert.ok(el, `element ${key} not found`);
  return el;
};
const change = (el: ElementDiff, path: string) => el.changes.find((c) => c.path === path);

test('identical flows have no differences', () => {
  const vm = compare(before, before);
  assert.equal(vm.error, undefined);
  assert.deepEqual(vm.diff!.counts, { added: 0, removed: 0, modified: 0 });
  assert.equal(vm.diff!.settings.length, 0);
  assert.ok(vm.diff!.edges.every((e) => e.status === 'unchanged'));
});

test('reordered XML, reformatting and moved elements are not differences', () => {
  // Reverse the order of every top-level block and move every element on the canvas.
  const body = before.slice(before.indexOf('>', before.indexOf('<Flow')) + 1, before.lastIndexOf('</Flow>'));
  const blocks = body.match(/\n {4}<(\w+)>[\s\S]*?\n? {0,4}<\/\1>/g)!;
  assert.ok(blocks.length > 10);
  const shuffled = `<Flow xmlns="http://soap.sforce.com/2006/04/metadata">${blocks.reverse().join('')}\n</Flow>`
    .replace(/<locationX>\d+<\/locationX>/g, '<locationX>999</locationX>')
    .replace(/\n {8}/g, '\n\t\t');
  const vm = compare(before, shuffled);
  assert.equal(vm.error, undefined);
  assert.deepEqual(vm.diff!.counts, { added: 0, removed: 0, modified: 0 });
  assert.equal(vm.diff!.settings.length, 0);
});

test('reports added, removed and changed elements of the sample flow', () => {
  const vm = compare(before, after);
  assert.equal(vm.error, undefined);
  assert.deepEqual(vm.diff!.counts, { added: 4, removed: 2, modified: 4 });

  assert.equal(element(vm, 'Send_Notification').status, 'added');
  assert.equal(element(vm, 'Notify_Owner').status, 'removed');
  assert.equal(element(vm, 'EmailBody').status, 'removed');
  assert.equal(element(vm, 'Get_Contacts').status, 'unchanged', 'a moved element is unchanged');

  const decision = element(vm, 'Check_Deal_Size');
  assert.deepEqual(change(decision, 'Outcome “High Value” › Condition 1'), {
    path: 'Outcome “High Value” › Condition 1',
    before: '{!$Record.Amount} ≥ 50000',
    after: '{!$Record.Amount} ≥ 100000',
  });
  // A condition inserted in the middle is one addition, not a change to every later condition.
  assert.deepEqual(change(decision, 'Outcome “High Value” › Condition 2'), {
    path: 'Outcome “High Value” › Condition 2',
    before: undefined,
    after: '{!$Record.IsClosed} = false',
  });
  assert.equal(decision.changes.filter((c) => c.path.startsWith('Outcome “High Value”')).length, 2);
  assert.equal(change(decision, 'Connects to (Medium Value)')?.after, 'Create Follow-Up Task');

  const update = element(vm, 'Flag_Opportunity');
  assert.deepEqual(change(update, 'Set field “Priority__c”'), { path: 'Set field “Priority__c”', before: '"High"', after: '"Critical"' });
  assert.deepEqual(change(update, 'Connects to'), { path: 'Connects to', before: 'Notify Owner', after: 'Send Notification' });
  assert.equal(change(update, 'Connects to (Fault)')?.after, 'Flag Failed');

  const start = element(vm, '$start');
  assert.equal(change(start, 'Record trigger type')?.after, 'CreateAndUpdate');

  assert.deepEqual(vm.diff!.settings.map((c) => c.path), ['API version', 'Description']);
});

test('edges are marked added or removed, and every drawn node has a position', () => {
  const vm = compare(before, after);
  const status = (source: string, target: string) => vm.diff!.edges.find((e) => e.source === source && e.target === target)?.status;
  assert.equal(status('Flag_Opportunity', 'Notify_Owner'), 'removed');
  assert.equal(status('Flag_Opportunity', 'Send_Notification'), 'added');
  assert.equal(status('Flag_Opportunity', 'Flag_Failed'), 'added');
  assert.equal(status('$start', 'Get_Account'), 'unchanged');

  const nodes = vm.diff!.elements.filter((e) => e.isNode);
  assert.equal(vm.layout!.nodes.length, nodes.length);
  assert.equal(vm.layout!.edges.length, vm.diff!.edges.length);
  assert.ok(vm.layout!.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
});

test('a rewired element with no other change is flagged as connection-only', () => {
  const rewired = before.replace(
    '<targetReference>Get_Contacts</targetReference>',
    '<targetReference>Check_Deal_Size</targetReference>',
  );
  const vm = compare(before, rewired);
  const el = element(vm, 'Get_Account');
  assert.equal(el.status, 'modified');
  assert.equal(el.connectionOnly, true);
  assert.deepEqual(el.changes, [{ path: 'Connects to', before: 'Get Contacts', after: 'Check Deal Size' }]);
});

test('a flow that does not exist on the old side is entirely added', () => {
  const vm = compare(undefined, before);
  assert.equal(vm.error, undefined);
  assert.equal(vm.diff!.counts.removed + vm.diff!.counts.modified, 0);
  assert.ok(vm.diff!.elements.every((e) => e.status === 'added'));
  assert.ok(vm.diff!.edges.every((e) => e.status === 'added'));
});

test('XML entities are decoded, however many there are', () => {
  const vm = compare(before, before);
  const formula = element(vm, 'DiscountRate');
  assert.equal(formula.properties.find((p) => p.path === 'Expression')?.after, 'IF({!$Record.Amount} >= 50000, 0.10, 0.05)');

  const many = before.replace('IF({!$Record.Amount} &gt;= 50000, 0.10, 0.05)', 'A &amp;&amp; B &lt; &quot;C&quot; &#39;D&#x27; '.repeat(1500).trim());
  const big = compare(before, many);
  assert.equal(big.error, undefined);
  const expression = change(element(big, 'DiscountRate'), 'Expression')!.after!;
  assert.ok(expression.startsWith(`A && B < "C" 'D'`));
});

test('broken XML is reported with its position instead of a misleading diff', () => {
  const vm = compare(before, after.replace('</decisions>', ''));
  assert.equal(vm.diff, undefined);
  assert.match(vm.error!, /Working copy version is not valid XML \(line \d+/);

  const notFlow = compare(before, '<CustomObject><label>x</label></CustomObject>');
  assert.match(notFlow.error!, /not Salesforce Flow metadata/);
});

test('legacy flows without a start element still get a start node', () => {
  const legacy = '<Flow><startElementReference>A</startElementReference><assignments><name>A</name><label>A</label></assignments></Flow>';
  const vm = compare(legacy, legacy);
  assert.equal(element(vm, '$start').isNode, true);
  assert.equal(vm.diff!.edges.length, 1);
});

test('git: reads a file at HEAD, at a branch, and reports a file that is new', async () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'flow-diff-')));
  const run = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const dir = join(repo, 'force-app', 'main', 'default', 'flows');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'Opportunity_Review.flow-meta.xml');

  run('init', '-q', '-b', 'main');
  writeFileSync(file, before);
  assert.equal(await readAtRef(file, 'HEAD'), undefined, 'no commits yet');

  run('add', '.');
  run('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'first');
  writeFileSync(file, after);
  assert.equal(await readAtRef(file, 'HEAD'), before);
  assert.equal(await readAtRef(file, 'main'), before);
  assert.deepEqual(await listBranches(file), ['main']);

  const untracked = join(dir, 'New.flow-meta.xml');
  writeFileSync(untracked, before);
  assert.equal(await readAtRef(untracked, 'HEAD'), undefined);
  await assert.rejects(readAtRef(file, 'no-such-branch'), /not a branch, tag or commit/);

  const outside = join(realpathSync(mkdtempSync(join(tmpdir(), 'flow-diff-plain-'))), 'A.flow-meta.xml');
  writeFileSync(outside, before);
  await assert.rejects(readAtRef(outside, 'HEAD'), /not inside a git repository/);
});
