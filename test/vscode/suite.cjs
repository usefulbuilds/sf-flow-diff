// Runs inside a real VS Code extension host. Started by test/vscode/run.mjs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, check, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(150);
  }
}

const state = () => vscode.commands.executeCommand('flowDiff.internal.state');
const panelFor = async (suffix) => (await state()).find((p) => p.key.endsWith(suffix));

exports.run = async function run() {
  const repo = process.env.FLOW_DIFF_TEST_REPO;
  const samples = process.env.FLOW_DIFF_SAMPLES;
  const file = path.join(repo, 'force-app', 'main', 'default', 'flows', 'Opportunity_Review.flow-meta.xml');
  const uri = vscode.Uri.file(file);
  const log = (line) => console.log(`[flow-diff test] ${line}`);

  // 1. Working copy against HEAD.
  const vm = await vscode.commands.executeCommand('flowDiff.compareWithHead', uri);
  assert.equal(vm.error, undefined);
  assert.equal(vm.beforeLabel, 'HEAD');
  assert.deepEqual(vm.diff.counts, { added: 4, removed: 2, modified: 4 });
  const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs);
  assert.ok(tabs().some((t) => t.input instanceof vscode.TabInputWebview && t.label === 'Flow Diff: Opportunity_Review'), 'webview tab is open');
  log('compareWithHead returned the expected diff and opened a tab');

  // 2. The webview script really ran under the content security policy and drew the canvas.
  const drawn = await until('the webview to draw', async () => {
    const p = await panelFor('::HEAD');
    return p && p.times > 0 ? p : undefined;
  });
  assert.equal(drawn.error, undefined);
  assert.equal(drawn.nodes, 13);
  assert.equal(drawn.changes, 7);
  log(`webview drew ${drawn.nodes} nodes, ${drawn.changes} changed`);

  // 3. Another tool rewrites the file on disk: the open panel updates by itself.
  fs.writeFileSync(file, fs.readFileSync(path.join(samples, 'before.flow-meta.xml')));
  const refreshed = await until('the panel to refresh after the file changed on disk', async () => {
    const p = await panelFor('::HEAD');
    return p && p.times > drawn.times && p.changes === 0 ? p : undefined;
  });
  assert.equal(refreshed.nodes, 10);
  log('panel refreshed on its own after the file changed on disk');

  // 4. Unsaved edits in an editor count as the working copy.
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document);
  const at = document.getText().indexOf('<numberValue>50000.0</numberValue>');
  assert.ok(at > 0);
  await editor.edit((b) => b.replace(new vscode.Range(document.positionAt(at), document.positionAt(at + 34)), '<numberValue>75000.0</numberValue>'));
  assert.ok(document.isDirty);
  const dirty = await vscode.commands.executeCommand('flowDiff.compareWithHead', uri);
  assert.deepEqual(dirty.diff.counts, { added: 0, removed: 0, modified: 1 });
  const changed = dirty.diff.elements.find((e) => e.key === 'Check_Deal_Size');
  assert.equal(changed.changes[0].after, '{!$Record.Amount} ≥ 75000');
  log('unsaved editor changes are compared');
  await vscode.commands.executeCommand('workbench.action.files.revert');

  // 5. Against a named branch, and against another file.
  const branch = await vscode.commands.executeCommand('flowDiff.compareWithRef', uri, 'main');
  assert.equal(branch.beforeLabel, 'main');
  assert.equal(branch.error, undefined);
  const other = await vscode.commands.executeCommand('flowDiff.compareWithFile', uri, vscode.Uri.file(path.join(samples, 'after.flow-meta.xml')));
  assert.equal(other.beforeLabel, 'after.flow-meta.xml');
  assert.deepEqual(other.diff.counts, { added: 2, removed: 4, modified: 4 });
  log('compareWithRef and compareWithFile work');

  // 6. Problems are shown in the panel, not thrown.
  const bad = await vscode.commands.executeCommand('flowDiff.compareWithRef', uri, 'no-such-branch');
  assert.match(bad.error, /not a branch, tag or commit/);
  const newFile = path.join(path.dirname(file), 'Brand_New.flow-meta.xml');
  fs.copyFileSync(path.join(samples, 'after.flow-meta.xml'), newFile);
  const fresh = await vscode.commands.executeCommand('flowDiff.compareWithHead', vscode.Uri.file(newFile));
  assert.equal(fresh.error, undefined);
  assert.ok(fresh.diff.elements.every((e) => e.status === 'added'));
  const notAFlow = await vscode.commands.executeCommand('flowDiff.compareWithHead', vscode.Uri.file(path.join(repo, 'README.md')));
  assert.equal(notAFlow, undefined);
  log('unknown ref, uncommitted flow and non-flow file are handled');

  // 7. Every open panel drew without a script error.
  await until('all panels to draw', async () => (await state()).every((p) => p.times > 0));
  for (const p of await state()) {
    if (!p.key.endsWith('no-such-branch')) assert.equal(p.error, undefined, `${p.key}: ${p.error}`);
  }
  log(`all ${(await state()).length} panels drew`);
  log('PASSED');
};
