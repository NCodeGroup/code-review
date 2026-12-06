// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// Fails a pull request that changes what the action's consumers run unless it adds its release, so that its merge tags
// and publishes it through tag-release.yml (ADR-1012). Where changelog.d/README.md exists, the release is an entry file
// in changelog.d/ that lists its changes and a `Release:` line in the pull request's description, which reaches the
// script as PR_BODY (ADR-1014); a new release section in CHANGELOG.md, newer than the base branch's, passes in either
// layout.
//
//   node tools/release-check.ts <base ref>
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { linesWithFences, listsChanges, releaseNotes } from './release-notes.ts';

// What a consumer's run of the action loads: action.yml, the engine, the prompts, the reviewers' charters, the learned
// guidance and pnpm's settings. package.json counts for its runtime dependencies, which action.yml installs with
// pnpm install --frozen-lockfile --prod, and for its packageManager field, the pnpm version it installs them with.
export const shippedPaths = ['action.yml', 'src/', 'prompts/', 'reviewers/', 'guidance/', 'pnpm-workspace.yaml'];

// The changed files a consumer runs, with "package.json dependencies" when the runtime dependencies changed and
// "package.json packageManager" when the pnpm version the action installs changed.
export function shippedChanges(files: readonly string[], basePackage?: string, headPackage?: string): string[] {
  const changed = files.filter((file) => shippedPaths.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p)));
  if (files.includes('package.json') && dependencies(basePackage) !== dependencies(headPackage))
    changed.push('package.json dependencies');
  if (files.includes('package.json') && packageManager(basePackage) !== packageManager(headPackage))
    changed.push('package.json packageManager');
  return changed;
}

function packageManager(packageJson: string | undefined): string {
  if (packageJson === undefined) return '';
  return (JSON.parse(packageJson) as { packageManager?: string }).packageManager ?? '';
}

function dependencies(packageJson: string | undefined): string {
  if (packageJson === undefined) return '{}';
  return JSON.stringify((JSON.parse(packageJson) as { dependencies?: unknown }).dependencies ?? {});
}

// The number of the changelog's newest release section, `## [1.2.3] - 2026-11-27`, as Publish-Release.ps1 reads it.
export function newestRelease(changelog: string): string | undefined {
  for (const [, line, inFence] of linesWithFences(changelog.split(/\r?\n/))) {
    const number = inFence ? undefined : /^## \[(\d+\.\d+\.\d+)\]/.exec(line)?.[1];
    if (number) return number;
  }
  return undefined;
}

function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x![i] !== y![i]) return x![i]! > y![i]!;
  return false;
}

// The version of the `Release:` line /ship-plan writes in a pull request's description, as
// .template/Publish-Release.ps1 reads it: alone on its line, with no prerelease label.
export function releaseLine(description: string): string | undefined {
  return /^Release:[ \t]*(v?\d+\.\d+\.\d+)[ \t]*\r?$/m.exec(description)?.[1];
}

// An entry file, where a plan writes its changelog entries once changelog.d/README.md exists (project-template
// ADR-0081): a Markdown file directly in changelog.d/, other than its README.
export function isEntryFile(file: string): boolean {
  return /^changelog\.d\/[^/]+\.md$/.test(file) && file !== 'changelog.d/README.md';
}

// What a pull request adds for an entry-file release, in a repository that has changelog.d/README.md.
export interface EntryRelease {
  // The entry files the pull request adds, with their text.
  files: readonly { name: string; text: string }[];
  // The pull request's description, where /ship-plan writes its Release: line.
  description: string;
}

// How many changed files the refusal names before it counts the rest.
const namedFiles = 5;

// A message as a workflow command's text: %, CR and LF escaped, so a file name can't end the annotation or start
// another command.
export function workflowCommandText(message: string): string {
  return message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

// Why the pull request can't merge as it is, or undefined: it changes nothing a consumer runs, its changelog's newest
// release section is newer than the base's and holds the release's changes, or, with entries, it adds an entry file
// that lists a change and its description has a Release: line.
export function releaseProblem(
  changed: readonly string[],
  baseChangelog: string,
  headChangelog: string,
  entries?: EntryRelease,
): string | undefined {
  if (!changed.length) return undefined;
  const before = newestRelease(baseChangelog);
  const after = newestRelease(headChangelog);
  if (after && (!before || newer(after, before))) {
    try {
      releaseNotes(headChangelog, after);
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  }
  const named =
    changed.length > namedFiles
      ? `${changed.slice(0, namedFiles).join(', ')} and ${changed.length - namedFiles} more`
      : changed.join(', ');
  if (entries) {
    const listed = entries.files.some((file) => listsChanges(file.text));
    const version = releaseLine(entries.description);
    if (listed && version) return undefined;
    const missing = [
      ...(listed ? [] : ['an entry file in changelog.d/ that lists its changes, as changelog.d/README.md says']),
      ...(version ? [] : ["a 'Release: v<x.y.z>' line in its description"]),
    ];
    return (
      `This pull request changes what the action's consumers run (${named}), so its merge must release it: ` +
      `add ${missing.join(', and ')}, and tag-release.yml publishes that version, or the next free one, when the pull ` +
      'request merges; a re-run reads the description its run started with, so push again after editing it (ADR-1014).'
    );
  }
  return (
    `This pull request changes what the action's consumers run (${named}), so its merge must release it: ` +
    `move CHANGELOG.md's [Unreleased] entries into a new '## [<version>] - YYYY-MM-DD' section newer than ${before ?? 'the last release'}, ` +
    'with its compare link, and tag-release.yml publishes that version when the pull request merges (ADR-1012).'
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const [base] = process.argv.slice(2);
    if (!base) throw new Error('Usage: node tools/release-check.ts <base ref>');
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
    // A file the base branch doesn't have is undefined; any other git failure, such as a missing object, throws.
    const atBase = (file: string) => {
      try {
        execFileSync('git', ['cat-file', '-e', `${base}:${file}`], { stdio: 'ignore' });
      } catch {
        return undefined;
      }
      return git('show', `${base}:${file}`);
    };
    const files = git('diff', '--name-only', `${base}...HEAD`).split('\n').filter(Boolean);
    const changed = shippedChanges(files, atBase('package.json'), readFileSync('package.json', 'utf8'));
    const changelog = readFileSync('CHANGELOG.md', 'utf8');
    const description = process.env['PR_BODY'] ?? '';
    const entries = existsSync('changelog.d/README.md')
      ? {
          files: git('diff', '--name-only', '--diff-filter=A', `${base}...HEAD`, '--', 'changelog.d/')
            .split('\n')
            .filter(isEntryFile)
            .map((name) => ({ name, text: readFileSync(name, 'utf8') })),
          description,
        }
      : undefined;
    const problem = releaseProblem(changed, atBase('CHANGELOG.md') ?? '', changelog, entries);
    if (problem) throw new Error(problem);
    console.log(
      changed.length
        ? `Release: ${releaseLine(description) ?? newestRelease(changelog)}, for ${changed.join(', ')}.`
        : 'Release: none needed; nothing a consumer runs changed.',
    );
  } catch (error) {
    console.error(`::error::${workflowCommandText((error as Error).message)}`);
    process.exitCode = 1;
  }
}
