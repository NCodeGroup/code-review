// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// Reverts, verified from git (ADR-1016). A commit message's `This reverts commit <sha>` line only names a candidate: the
// revert is verified when the pull request's commits name that one commit, it is on the base branch at the merge base,
// and reverting it there gives the head, apart from the residue, the head's changes beyond the revert, which never touch
// a line the revert restores. A finding on the code the revert brings back is a note, not a thread, and leaves the
// verdict and the approval; a finding the rollback check raises, one on the residue and one off the lines the revert
// restores stay findings. Anything git can't confirm leaves the review a normal one.

import { git } from './gather.ts';
import type { Place, ReviewedFinding, Verdict } from './review.ts';
import { snapDistance } from './threads.ts';
import { settleVerdict } from './verdict.ts';

// What git says of a pull request whose commit messages name a reverted commit. The residue holds, per file, the head's
// lines that differ from the base with the commit reverted; a file with no line listed differs as a whole, such as a
// binary file or one the head deletes or renames. `restores` holds, the same way, the head's lines the revert restores.
export type RevertCheck =
  | { verified: true; commit: string; residue: Map<string, number[]>; restores: Map<string, number[]> }
  | { verified: false; commit?: string; reason: string };

// What the results keep of the check, for the summary comment and the check run.
export type RevertNote =
  | { verified: true; commit: string; residueFiles: string[] }
  | { verified: false; commit?: string; reason: string };

// The rollback check runs only on a verified revert, outside the roster, so selection never adds or skips it.
export const rollbackName = 'rollback';

const candidateLine = /^This reverts commit ([0-9a-f]{40})\b/gm;

// The commits the pull request's commit messages name as reverted, each once, in the order they first appear.
export function revertCandidates(messages: string): string[] {
  return [...new Set([...messages.matchAll(candidateLine)].map((match) => match[1]!))];
}

// Whether `commit` is an ancestor of `of`, or undefined when git can't tell, such as for a commit the checkout lacks.
function isAncestor(checkout: string, commit: string, of: string): boolean | undefined {
  try {
    git(checkout, ['merge-base', '--is-ancestor', commit, of]);
    return true;
  } catch (error) {
    return (error as { status?: unknown }).status === 1 ? false : undefined;
  }
}

// One file's section of a diff with no context: its old and new paths, undefined for /dev/null, and the lines its hunks
// change on each side. A hunk that only adds or only removes marks the two lines around the place it does so on the
// side it leaves alone. A section without hunks, such as a binary file or a pure rename, has `hunks` false.
interface Section {
  oldPath?: string;
  newPath?: string;
  hunks: boolean;
  old: number[];
  new: number[];
}

function rangeLines(start: number, count: number): number[] {
  if (count > 0) return Array.from({ length: count }, (_, i) => start + i);
  return [start, start + 1].filter((line) => line >= 1);
}

// The sections of a diff with no context, or undefined when one's path can't be read, such as one git quotes.
export function diffSections(diff: string): Section[] | undefined {
  const sections: Section[] = [];
  for (const part of diff.split(/^(?=diff --git )/m).filter((p) => p.startsWith('diff --git '))) {
    // Git ends the name of a path that has a space with a tab, so a reader can tell it from what follows.
    const minus = /^--- (?:a\/(.+?)|\/dev\/null)\t?$/m.exec(part);
    const plus = /^\+\+\+ (?:b\/(.+?)|\/dev\/null)\t?$/m.exec(part);
    const same = /^diff --git a\/(.+) b\/\1$/m.exec(part)?.[1];
    const oldPath = minus ? minus[1] : (/^rename from (.+)$/m.exec(part)?.[1] ?? same);
    const newPath = plus ? plus[1] : (/^rename to (.+)$/m.exec(part)?.[1] ?? same);
    if (oldPath === undefined && newPath === undefined) return undefined;
    const old: number[] = [];
    const added: number[] = [];
    let hunks = false;
    for (const hunk of part.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
      hunks = true;
      old.push(...rangeLines(Number(hunk[1]), hunk[2] === undefined ? 1 : Number(hunk[2])));
      added.push(...rangeLines(Number(hunk[3]), hunk[4] === undefined ? 1 : Number(hunk[4])));
    }
    sections.push({
      ...(oldPath === undefined ? {} : { oldPath }),
      ...(newPath === undefined ? {} : { newPath }),
      hunks,
      old,
      new: added,
    });
  }
  return sections;
}

// The lines one side of a diff changes, per file of that side: a file the diff adds or removes on the other side, or
// changes without hunks, is changed as a whole, with no line listed.
export function sideLines(sections: Section[], side: 'old' | 'new'): Map<string, number[]> {
  const lines = new Map<string, number[]>();
  for (const section of sections) {
    const own = side === 'old' ? section.oldPath : section.newPath;
    const file = own ?? (side === 'old' ? section.newPath : section.oldPath)!;
    const whole = own === undefined || !section.hunks;
    const found = whole ? [] : [...new Set(section[side])].sort((a, b) => a - b);
    const kept = lines.get(file);
    lines.set(file, kept && (kept.length === 0 || whole) ? [] : [...(kept ?? []), ...found]);
  }
  return lines;
}

// Whether two maps of changed lines share a line, or a file one of them changes as a whole.
function overlap(a: ReadonlyMap<string, number[]>, b: ReadonlyMap<string, number[]>): boolean {
  for (const [file, lines] of a) {
    const other = b.get(file);
    if (!other) continue;
    if (!lines.length || !other.length || lines.some((line) => other.includes(line))) return true;
  }
  return false;
}

// The head's lines the revert restores: those it changes from the merge base, less the residue's. A file the residue
// changes as a whole, or whose every changed line is the residue's, restores nothing.
function withoutResidue(
  changed: ReadonlyMap<string, number[]>,
  residue: ReadonlyMap<string, number[]>,
): Map<string, number[]> {
  const restores = new Map<string, number[]>();
  for (const [file, lines] of changed) {
    const own = residue.get(file);
    if (own && !own.length) continue;
    const kept = own ? lines.filter((line) => !own.includes(line)) : lines;
    if (lines.length && !kept.length) continue;
    restores.set(file, kept);
  }
  return restores;
}

// Checks the revert the pull request's commit messages name, in the checkout that holds its head and the base branch's
// history: undefined when no message names a reverted commit. Every reason names only the commit, never the pull
// request's text.
export function checkRevert(checkout: string, mergeBase: string, head: string): RevertCheck | undefined {
  let messages: string;
  try {
    messages = git(checkout, ['log', '--format=%B', `${mergeBase}..${head}`]);
  } catch {
    return { verified: false, reason: "the pull request's commit messages can't be read" };
  }
  const candidates = revertCandidates(messages);
  if (!candidates.length) return undefined;
  if (candidates.length > 1)
    return {
      verified: false,
      reason: `its commits name ${candidates.length} reverted commits, and only the revert of one commit is verified`,
    };
  const commit = candidates[0]!;
  const short = commit.slice(0, 7);
  const unverified = (reason: string): RevertCheck => ({ verified: false, commit, reason });
  const onBase = isAncestor(checkout, commit, mergeBase);
  if (onBase === undefined) return unverified(`${short} can't be read in the checkout`);
  if (!onBase) return unverified(`${short} isn't on the base branch at the merge base`);
  let parent: string | undefined;
  try {
    parent = git(checkout, ['rev-list', '--parents', '-n', '1', commit]).trim().split(' ')[1];
  } catch {
    return unverified(`${short}'s parent can't be read`);
  }
  if (!parent) return unverified(`${short} has no parent to revert to`);
  let tree: string;
  try {
    const merged = ['merge-tree', '--write-tree', '--no-messages', `--merge-base=${commit}`, mergeBase, parent];
    tree = git(checkout, merged).split('\n')[0]!.trim();
  } catch (error) {
    return unverified(
      (error as { status?: unknown }).status === 1
        ? `reverting ${short} at the merge base conflicts`
        : `git can't revert ${short} at the merge base`,
    );
  }
  const diff = (from: string, to: string) =>
    diffSections(
      git(checkout, ['diff', '-M', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=0', from, to]),
    );
  let reverted: Section[] | undefined;
  let beyond: Section[] | undefined;
  let changed: Section[] | undefined;
  try {
    reverted = diff(mergeBase, tree);
    beyond = diff(tree, head);
    changed = diff(mergeBase, head);
  } catch {
    return unverified(`git can't compare the head with ${short} reverted`);
  }
  if (!reverted || !beyond || !changed) return unverified(`a path that reverting ${short} changes can't be read`);
  if (!reverted.length) return unverified(`reverting ${short} at the merge base changes nothing`);
  if (overlap(sideLines(reverted, 'new'), sideLines(beyond, 'old')))
    return unverified(`the head changes lines that reverting ${short} restores, as a partial revert does`);
  const residue = sideLines(beyond, 'new');
  return { verified: true, commit, residue, restores: withoutResidue(sideLines(changed, 'new'), residue) };
}

// What the results keep of a check: the residue's files, not its lines.
export function revertNote(check: RevertCheck): RevertNote {
  return check.verified ? { verified: true, commit: check.commit, residueFiles: [...check.residue.keys()] } : check;
}

// How many residue files the rollback check's charter names before it counts the rest.
const namedResidueFiles = 20;

// The rollback check's charter on a verified revert: its prompt, then the commit it reverts and the residue's files,
// quoted, since their names are the pull request's text.
export function rollbackCharter(prompt: string, revert: Extract<RevertCheck, { verified: true }>): string {
  const files = [...revert.residue.keys()];
  const named = files
    .slice(0, namedResidueFiles)
    .map((file) => JSON.stringify(file))
    .join(', ');
  const more = files.length > namedResidueFiles ? ` and ${files.length - namedResidueFiles} more` : '';
  const residue = files.length
    ? `, apart from changes beyond the revert in ${files.length} file(s): ${named}${more}`
    : ', and nothing more';
  return `${prompt.trim()}\n\nThis pull request reverts commit ${revert.commit}, verified from git: its head is the base at the merge base with that commit reverted${residue}.`;
}

// Whether a place is in a file `lines` lists, within snapDistance of a line it lists there, or anywhere in it when it
// lists none.
function near(place: Place, lines: ReadonlyMap<string, number[]>): boolean {
  const listed = lines.get(place.file);
  if (!listed) return false;
  return !listed.length || listed.some((line) => Math.abs(line - place.line) <= snapDistance);
}

// Whether a finding sits on the residue: a place of it, its own or an "also at" one, in a file the residue changes,
// within snapDistance of a line it changes, or anywhere in a file it changes as a whole.
export function onResidue(
  finding: Pick<ReviewedFinding, 'file' | 'line' | 'places'>,
  residue: ReadonlyMap<string, number[]>,
): boolean {
  return [finding, ...(finding.places ?? [])].some((place) => near(place, residue));
}

// Whether a finding sits on the code the revert brings back: every place of it, its own and each "also at" one, within
// snapDistance of a line the revert restores, or anywhere in a file it restores as a whole.
export function onRestored(
  finding: Pick<ReviewedFinding, 'file' | 'line' | 'places'>,
  restores: ReadonlyMap<string, number[]>,
): boolean {
  return [finding, ...(finding.places ?? [])].every((place) => near(place, restores));
}

// On a verified revert, findings on the code it brings back leave the findings and the verdict: they are listed apart as
// notes, numbered B1, B2 and so on, and the rest are renumbered. A finding the rollback check raised stays, wherever it
// sits, and so does one with a place on the residue or off the lines the revert restores. When none stays, the summary
// says why the notes don't block.
export function settleRestored(
  findings: ReviewedFinding[],
  verdict: Verdict | undefined,
  summary: string,
  revert: RevertCheck | undefined,
): { findings: ReviewedFinding[]; restored: ReviewedFinding[]; verdict: Verdict | undefined; summary: string } {
  if (!revert?.verified) return { findings, restored: [], verdict, summary };
  const { residue, restores } = revert;
  const broughtBack = (f: ReviewedFinding) =>
    !f.reviewers.includes(rollbackName) && !onResidue(f, residue) && onRestored(f, restores);
  const restored = findings.filter(broughtBack);
  if (!restored.length) return { findings, restored: [], verdict, summary };
  const own = findings.filter((f) => !broughtBack(f)).map((f, i) => ({ ...f, id: `F${i + 1}` }));
  const notes =
    restored.length === 1
      ? '1 finding on the code it brings back is'
      : `${restored.length} findings on the code it brings back are`;
  return {
    findings: own,
    restored: restored.map((f, i) => ({ ...f, id: `B${i + 1}` })),
    verdict: settleVerdict(verdict, own, restored),
    summary: own.length
      ? summary
      : `No finding blocks this revert of ${revert.commit.slice(0, 7)}; ${notes} listed as notes.`,
  };
}
