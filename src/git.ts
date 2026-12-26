import { execFile } from 'node:child_process';
import * as path from 'node:path';

export class NotARepositoryError extends Error {}
export class GitMissingError extends Error {}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') reject(new GitMissingError('Git was not found. Install git, or add it to your PATH, to compare with a commit.'));
      else if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout);
    });
  });
}


/** Path of a file relative to the root of its repository, as git writes it. */
async function repoPath(file: string): Promise<{ cwd: string; relative: string }> {
  const cwd = path.dirname(file);
  let prefix: string;
  try {
    // Asking git avoids mismatches from symlinks and drive-letter casing.
    prefix = (await git(cwd, ['rev-parse', '--show-prefix'])).trim();
  } catch (e) {
    if (e instanceof GitMissingError) throw e;
    throw new NotARepositoryError(`${path.basename(file)} is not inside a git repository.`);
  }
  return { cwd, relative: prefix + path.basename(file) };
}

/**
 * Contents of a file at a commit, branch or tag. Returns undefined when the
 * file does not exist there (for example a flow that has not been committed
 * yet), and throws when the ref itself is unknown.
 */
export async function readAtRef(file: string, ref: string): Promise<string | undefined> {
  const { cwd, relative } = await repoPath(file);
  try {
    await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  } catch {
    // A repository with no commits has no HEAD: everything in it is new.
    if (ref === 'HEAD') return undefined;
    throw new Error(`"${ref}" is not a branch, tag or commit in this repository.`);
  }
  try {
    return await git(cwd, ['show', `${ref}:${relative}`]);
  } catch {
    return undefined;
  }
}

/** Local and remote branches, most recently committed first. */
export async function listBranches(file: string): Promise<string[]> {
  const { cwd } = await repoPath(file);
  const out = await git(cwd, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']);
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.endsWith('/HEAD'));
}
