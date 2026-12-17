/**
 * Proposed changes: what a builder changed that is not the builder's to change – the glossary, an ADR, a feature
 * spec, the harness files, another story – is taken off the story's branch before the gates run, and kept as a patch for
 * the user. The story then goes through the gates as it is without them: no event, no fix round, no block.
 *
 * Affected is every path `isProtected` names and every story file but the story's own, from the commits since the merge
 * base and from the working tree (untracked files too). A merge that is open is left alone: the paths there are the
 * integration branch's.
 *
 * The order is the one a crash survives: the patch is written, the state is saved, then the branch changes. A gate step that
 * is run again after a crash finds the paths still there and writes the same patch file again – the state names a file once.
 * A step that fails leaves the branch as it was (the gate `protected-paths` is red then, as before) and takes its own entry
 * back. Nothing here throws.
 */
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { escapeRegExp, glossaryAtBase, isProtected, STORY_FILE } from "./gates.ts";
import { git, why } from "./git.ts";
import type { Proposal } from "./types.ts";

/** The subject of the commit that takes the changes off the branch (`OWN_SUBJECT` in `gates.ts` knows it). */
export const SET_ASIDE_SUBJECT = "set aside proposed changes";

export interface SetAsideInput {
  /** The story's ID, `ST-NNN`. */
  id: string;
  worktree: string;
  /** The integration branch: the merge base with it is where the story began. */
  base: string;
  /** Where the patch goes (an absolute path, its directory is made) and how the state names it. */
  patchFile: string;
  stateFile: string;
  at: string;
  /** Saves the proposal in the state; called once the patch is written and before the branch changes. */
  save: (proposal: Proposal) => void;
  /** Takes it out again – the step failed and left the branch as it was. */
  forget: (file: string) => void;
}

export type SetAside = { ok: true; proposal: Proposal | null } | { ok: false; detail: string };

/** True for a path that is not the builder's to change: `isProtected`, or the story file of another story. */
export function isProposed(path: string, id: string, glossary: readonly string[]): boolean {
  if (isProtected(path, glossary)) return true;
  return STORY_FILE.test(path) && !new RegExp(`^docs/stories/${escapeRegExp(id)}(-[^/]*)?\\.md$`, "i").test(path);
}

const parseZ = (out: string): string[] => out.split("\0").filter(Boolean);

/**
 * The paths with a change in the working tree or the index, untracked ones too. A rename is its two paths (`--no-renames`):
 * both the old and the new one have to be taken off.
 */
function openPaths(worktree: string): { ok: true; paths: string[] } | { ok: false; detail: string } {
  const r = git(worktree, ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"]);
  if (!r.ok) return { ok: false, detail: `git status: ${why(r)}` };
  return { ok: true, paths: parseZ(r.stdout).filter((e) => e.length > 3).map((e) => e.slice(3)) };
}

/** The proposals with this one added; one with the same patch file is replaced – the state names a file once. */
export function withProposal(list: readonly Proposal[] | undefined, proposal: Proposal): Proposal[] {
  return [...(list ?? []).filter((p) => p.file !== proposal.file), proposal];
}

/**
 * Takes the proposed changes off the story's branch and writes them to a patch (the module's comment has the order).
 * `ok` with no proposal: nothing to set aside, or a merge stands open.
 */
export function setAside(input: SetAsideInput): SetAside {
  const { id, worktree } = input;
  const fail = (detail: string): SetAside => ({ ok: false, detail });
  if (git(worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok) return { ok: true, proposal: null };

  const base = git(worktree, ["merge-base", input.base, "HEAD"]);
  if (!base.ok) return fail(`git merge-base ${input.base} HEAD: ${why(base)}`);
  const mergeBase = base.stdout.trim();
  const committed = git(worktree, ["diff", "--name-only", "-z", "--no-renames", mergeBase, "HEAD"]);
  if (!committed.ok) return fail(`git diff ${mergeBase.slice(0, 10)} HEAD: ${why(committed)}`);
  const open = openPaths(worktree);
  if (!open.ok) return fail(open.detail);

  const glossary = glossaryAtBase(worktree, mergeBase);
  const affected = (list: readonly string[]): string[] => [...new Set(list)].filter((p) => isProposed(p, id, glossary)).sort();
  const paths = affected([...parseZ(committed.stdout), ...open.paths]);
  if (!paths.length) return { ok: true, proposal: null };
  const unsaved = affected(open.paths);

  // a) The patch: what the index holds of these paths against the merge base – the commits and the open changes together.
  if (unsaved.length) {
    const staged = git(worktree, ["add", "-A", "--", ...unsaved]);
    if (!staged.ok) return fail(`git add: ${why(staged)}`);
  }
  try {
    mkdirSync(dirname(input.patchFile), { recursive: true });
  } catch (error) {
    return fail(`the patch directory: ${error instanceof Error ? error.message : String(error)}`);
  }
  const diff = git(worktree, ["diff", "--cached", "--binary", "--no-renames", `--output=${input.patchFile}`, mergeBase, "--", ...paths]);
  if (!diff.ok) return fail(`git diff --cached: ${why(diff)}`);
  const written = statSync(input.patchFile, { throwIfNoEntry: false });
  const empty = !written || written.size === 0;
  const proposal: Proposal = { file: input.stateFile, paths, at: input.at };

  // b) The state – before the branch changes. A patch with nothing in it (the changes cancel out) is no proposal.
  const undo = (): void => {
    rmSync(input.patchFile, { force: true });
    if (!empty) input.forget(input.stateFile);
  };
  if (empty) rmSync(input.patchFile, { force: true });
  else {
    try {
      input.save(proposal);
    } catch (error) {
      rmSync(input.patchFile, { force: true });
      return fail(`the state could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // c) The branch: these paths as the merge base has them, in the index and on disk, and the commit when HEAD has more.
  const restored = git(worktree, ["restore", `--source=${mergeBase}`, "--staged", "--worktree", "--", ...paths]);
  if (!restored.ok) {
    undo();
    return fail(`git restore: ${why(restored)}`);
  }
  const differing = git(worktree, ["diff", "--cached", "--name-only", "-z", "--no-renames", "HEAD", "--", ...paths]);
  if (!differing.ok) {
    undo();
    return fail(`git diff --cached HEAD: ${why(differing)}`);
  }
  const rest = parseZ(differing.stdout);
  if (rest.length) {
    const made = git(worktree, ["commit", "-q", "-m", `${id}: ${SET_ASIDE_SUBJECT}`, "--", ...rest]);
    if (!made.ok) {
      undo();
      return fail(`git commit: ${why(made)}`);
    }
  }
  return { ok: true, proposal: empty ? null : proposal };
}

/** What a prompt shows of a patch at most, in characters. */
export const PATCH_MAX = 20_000;

/** The patch's text for a prompt: whole, or – above `max` characters – its start and a line that says where the rest is. */
export function patchText(file: string, max = PATCH_MAX): string | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  if (text.length <= max) return text;
  const at = text.lastIndexOf("\n", max);
  return `${text.slice(0, at > 0 ? at : max)}\n… (${text.length - (at > 0 ? at : max)} more characters; the patch is ${file})\n`;
}
