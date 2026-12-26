// Integration test: launches a separate, throwaway instance of the locally installed
// VS Code (own profile, no other extensions) with this extension loaded.
// Usage: node test/vscode/run.mjs ["/path/to/VS Code executable"]
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const candidates = [
  process.argv[2],
  '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
  '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
].filter(Boolean);
const executable = candidates.find((p) => existsSync(p));
if (!executable) throw new Error('VS Code executable not found. Pass its path as the first argument.');

// VS Code opens a unix socket inside its profile folder, and socket paths are limited to
// about 100 characters, so the folder names here are short. Set FLOW_DIFF_TMP if the
// system temp folder is itself too deep.
const tmp = realpathSync(mkdtempSync(join(process.env.FLOW_DIFF_TMP ?? tmpdir(), 'fd-')));
const repo = join(tmp, 'repo');
const flows = join(repo, 'force-app', 'main', 'default', 'flows');
mkdirSync(flows, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
const flow = join(flows, 'Opportunity_Review.flow-meta.xml');

git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'README.md'), '# test\n');
copyFileSync(join(root, 'samples', 'before.flow-meta.xml'), flow);
git('add', '.');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'first');
copyFileSync(join(root, 'samples', 'after.flow-meta.xml'), flow);

const result = spawnSync(
  executable,
  [
    repo,
    `--extensionDevelopmentPath=${root}`,
    `--extensionTestsPath=${join(root, 'test', 'vscode', 'suite.cjs')}`,
    `--user-data-dir=${join(tmp, 'ud')}`,
    `--extensions-dir=${join(tmp, 'ext')}`,
    '--disable-extensions',
    '--disable-workspace-trust',
    '--disable-updates',
    '--skip-welcome',
    '--skip-release-notes',
    '--no-sandbox',
  ],
  { encoding: 'utf8', env: { ...process.env, FLOW_DIFF_TEST_REPO: repo, FLOW_DIFF_SAMPLES: join(root, 'samples') }, timeout: 180000 },
);
const output = `${result.stdout}\n${result.stderr}`;
console.log(output.split('\n').filter((l) => /flow-diff test|Error|AssertionError|Timed out|expected|actual/.test(l)).join('\n'));
console.log(`VS Code exited with code ${result.status}${result.signal ? ` (signal ${result.signal})` : ''}`);
process.exit(result.status === 0 && output.includes('[flow-diff test] PASSED') ? 0 : 1);
