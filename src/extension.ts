import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildViewModel, type ViewModel } from './core';
import { listBranches, readAtRef } from './git';

const FLOW_FILE = /\.flow(-meta\.xml)?$/i;

/** Where the "before" side of a comparison comes from. */
type Baseline = { kind: 'ref'; ref: string } | { kind: 'file'; uri: vscode.Uri };

/** What the webview last reported drawing. */
interface Rendered {
  times: number;
  nodes: number;
  changes: number;
  error?: string;
}

interface OpenPanel {
  panel: vscode.WebviewPanel;
  refresh(): Promise<ViewModel>;
  rendered: Rendered;
}

const panels = new Map<string, OpenPanel>();

/** Commands can be run from the explorer, an editor tab, or the palette. */
function targetUri(arg: unknown): vscode.Uri | undefined {
  if (arg instanceof vscode.Uri) return arg;
  const resource = (arg as { resourceUri?: unknown } | undefined)?.resourceUri;
  if (resource instanceof vscode.Uri) return resource;
  return vscode.window.activeTextEditor?.document.uri;
}

function flowUri(arg: unknown): vscode.Uri | undefined {
  const uri = targetUri(arg);
  if (!uri || uri.scheme !== 'file' || !FLOW_FILE.test(uri.fsPath)) {
    void vscode.window.showWarningMessage('Flow Diff works on Salesforce Flow files (.flow-meta.xml). Open one, or right-click it in the Explorer.');
    return undefined;
  }
  return uri;
}

/** Current text of a file, including unsaved edits if it is open in an editor. */
async function readWorkingCopy(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (open) return open.getText();
  try {
    return new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}

async function compute(uri: vscode.Uri, baseline: Baseline): Promise<ViewModel> {
  const fileName = path.basename(uri.fsPath);
  const beforeLabel = baseline.kind === 'ref' ? baseline.ref : path.basename(baseline.uri.fsPath);
  const afterLabel = baseline.kind === 'ref' ? 'Working copy' : fileName;
  try {
    const [before, after] = await Promise.all([
      baseline.kind === 'ref' ? readAtRef(uri.fsPath, baseline.ref) : readWorkingCopy(baseline.uri),
      readWorkingCopy(uri),
    ]);
    return buildViewModel({ fileName, beforeLabel, afterLabel, before, after });
  } catch (e) {
    return { fileName, beforeLabel, afterLabel, error: e instanceof Error ? e.message : String(e) };
  }
}

function html(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', name));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${asset('webview.css')}">
<title>Flow Diff</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${asset('webview.js')}"></script>
</body>
</html>`;
}

/** Opens the flow's XML and selects the element with the given API name. */
async function reveal(uri: vscode.Uri, name: string): Promise<void> {
  const document = await vscode.workspace.openTextDocument(uri);
  const at = document.getText().indexOf(`<name>${name}</name>`);
  const editor = await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false });
  if (at < 0) return;
  const start = document.positionAt(at + '<name>'.length);
  const range = new vscode.Range(start, document.positionAt(at + '<name>'.length + name.length));
  editor.selection = new vscode.Selection(range.start, range.end);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
}

async function show(context: vscode.ExtensionContext, uri: vscode.Uri, baseline: Baseline): Promise<ViewModel> {
  const key = `${uri.toString()}::${baseline.kind === 'ref' ? baseline.ref : baseline.uri.toString()}`;
  const existing = panels.get(key);
  if (existing) {
    existing.panel.reveal();
    return existing.refresh();
  }

  const panel = vscode.window.createWebviewPanel('flowDiff', `Flow Diff: ${path.basename(uri.fsPath).replace(FLOW_FILE, '')}`, vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
  });

  let ready = false;
  let latest: ViewModel | undefined;
  const post = () => {
    if (ready && latest) void panel.webview.postMessage({ type: 'data', payload: latest });
  };
  const refresh = async () => {
    latest = await compute(uri, baseline);
    post();
    return latest;
  };

  const record: OpenPanel = { panel, refresh, rendered: { times: 0, nodes: 0, changes: 0 } };

  // Recompute when the flow changes, whether typed in the editor or written to disk by another tool.
  let timer: NodeJS.Timeout | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), 250);
  };
  const watched = new Set([uri.toString(), ...(baseline.kind === 'file' ? [baseline.uri.toString()] : [])]);
  const folder = new vscode.RelativePattern(vscode.Uri.file(path.dirname(uri.fsPath)), path.basename(uri.fsPath));
  const watcher = vscode.workspace.createFileSystemWatcher(folder);
  const subscriptions: vscode.Disposable[] = [
    watcher,
    watcher.onDidChange(schedule),
    watcher.onDidCreate(schedule),
    watcher.onDidDelete(schedule),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (watched.has(e.document.uri.toString())) schedule();
    }),
    panel.webview.onDidReceiveMessage((message: { type?: string; name?: string; nodes?: number; changes?: number; error?: string }) => {
      if (message.type === 'ready') {
        ready = true;
        post();
      } else if (message.type === 'reveal' && typeof message.name === 'string') {
        void reveal(uri, message.name);
      } else if (message.type === 'rendered') {
        record.rendered = { times: record.rendered.times + 1, nodes: message.nodes ?? 0, changes: message.changes ?? 0, error: message.error };
        if (message.error && !latest?.error) console.error(`Flow Diff webview: ${message.error}`);
      }
    }),
  ];
  panel.onDidDispose(() => {
    clearTimeout(timer);
    panels.delete(key);
    for (const s of subscriptions) s.dispose();
  });

  panels.set(key, record);
  panel.webview.html = html(panel.webview, context.extensionUri);
  return refresh();
}

async function pickRef(uri: vscode.Uri): Promise<string | undefined> {
  let branches: string[];
  try {
    branches = await listBranches(uri.fsPath);
  } catch (e) {
    void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    return undefined;
  }
  const pick = vscode.window.createQuickPick();
  pick.title = 'Compare flow with…';
  pick.placeholder = 'Pick a branch, or type a commit, tag or expression such as HEAD~2';
  const base: vscode.QuickPickItem[] = [{ label: 'HEAD', description: 'last commit' }, ...branches.map((label) => ({ label }))];
  pick.items = base;
  // Anything typed that is not a listed branch is offered as-is, so commits and tags work too.
  pick.onDidChangeValue((value) => {
    const typed = value.trim();
    pick.items = typed && !base.some((i) => i.label === typed) ? [{ label: typed, description: 'use what I typed' }, ...base] : base;
  });
  return new Promise((resolve) => {
    pick.onDidAccept(() => {
      resolve(pick.selectedItems[0]?.label);
      pick.hide();
    });
    pick.onDidHide(() => {
      resolve(undefined);
      pick.dispose();
    });
    pick.show();
  });
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    // Not contributed to the palette: lets the integration test see what each open panel drew.
    vscode.commands.registerCommand('flowDiff.internal.state', () => [...panels.entries()].map(([key, p]) => ({ key, ...p.rendered }))),
    vscode.commands.registerCommand('flowDiff.compareWithHead', async (arg?: unknown) => {
      const uri = flowUri(arg);
      return uri && show(context, uri, { kind: 'ref', ref: 'HEAD' });
    }),
    // `ref` lets other extensions and keybindings skip the picker.
    vscode.commands.registerCommand('flowDiff.compareWithRef', async (arg?: unknown, ref?: string) => {
      const uri = flowUri(arg);
      if (!uri) return undefined;
      const chosen = typeof ref === 'string' && ref ? ref : await pickRef(uri);
      return chosen ? show(context, uri, { kind: 'ref', ref: chosen }) : undefined;
    }),
    vscode.commands.registerCommand('flowDiff.compareWithFile', async (arg?: unknown, other?: vscode.Uri) => {
      const uri = flowUri(arg);
      if (!uri) return undefined;
      const picked =
        other instanceof vscode.Uri
          ? [other]
          : await vscode.window.showOpenDialog({
              title: 'Compare flow with… (this file is treated as the older version)',
              defaultUri: vscode.Uri.file(path.dirname(uri.fsPath)),
              canSelectMany: false,
              filters: { 'Flow metadata': ['xml', 'flow'] },
            });
      return picked?.[0] ? show(context, uri, { kind: 'file', uri: picked[0] }) : undefined;
    }),
  );
}

export function deactivate(): void {
  for (const { panel } of panels.values()) panel.dispose();
}
