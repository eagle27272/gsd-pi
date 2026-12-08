// Project/App: gsd-pi
// File Purpose: Process-level transaction wrapper for milestone merge closeout.

import { mergeMilestoneToMain, mergeMilestoneViaPullRequest } from "./auto-worktree-merge.js";
import { getMergeVia } from "./milestone-pull-request.js";
import { loadEffectiveGSDPreferences } from "./preferences.js";

export interface MilestoneMergeTransactionResult {
  pushed: boolean;
  codeFilesChanged: boolean;
  commitMessage?: string;
  prCreated?: boolean;
  /**
   * Set when the milestone was published as a pull request that has not
   * merged yet. The milestone is complete but not merged, and its local
   * branch is preserved.
   */
  awaitingPullRequestUrl?: string;
}

export interface MilestoneMergeTransactionInput {
  basePath: string;
  milestoneId: string;
  roadmapContent: string;
}

export type MilestoneMergeTransactionRunner = (
  basePath: string,
  milestoneId: string,
  roadmapContent: string,
) => MilestoneMergeTransactionResult;

export interface MilestoneMergeTransactionDeps {
  mergeMilestone: MilestoneMergeTransactionRunner;
}

export function runMilestoneMergeTransaction(
  deps: MilestoneMergeTransactionDeps,
  input: MilestoneMergeTransactionInput,
): MilestoneMergeTransactionResult {
  return deps.mergeMilestone(
    input.basePath,
    input.milestoneId,
    input.roadmapContent,
  );
}

export function createMilestoneMergeTransaction(
  mergeMilestone: MilestoneMergeTransactionRunner,
): MilestoneMergeTransactionRunner {
  return function mergeMilestoneTransaction(basePath, milestoneId, roadmapContent) {
    return runMilestoneMergeTransaction(
      { mergeMilestone },
      { basePath, milestoneId, roadmapContent },
    );
  };
}

type PreferenceLoader = (basePath: string) => { preferences?: Parameters<typeof getMergeVia>[0] } | null | undefined;

/**
 * Pick the merge primitive for the project: the pull-request gate when
 * `git.merge_via` is "pr", otherwise the local squash merge.
 */
export function createPreferenceMergeRunner(
  mergeLocally: MilestoneMergeTransactionRunner,
  mergeViaPullRequest: MilestoneMergeTransactionRunner,
  loadPreferences: PreferenceLoader = loadEffectiveGSDPreferences,
): MilestoneMergeTransactionRunner {
  return (basePath, milestoneId, roadmapContent) => {
    const prefs = loadPreferences(basePath)?.preferences;
    return getMergeVia(prefs) === "pr"
      ? mergeViaPullRequest(basePath, milestoneId, roadmapContent)
      : mergeLocally(basePath, milestoneId, roadmapContent);
  };
}

export const mergeMilestoneByPreference = createPreferenceMergeRunner(
  mergeMilestoneToMain,
  mergeMilestoneViaPullRequest,
);

/**
 * Production merge transaction adapter.
 *
 * This is the only production construction point that knows the legacy
 * `auto-worktree.ts` merge primitives. Lifecycle callers depend on the
 * transaction runner interface, not the legacy implementation module.
 */
export function createDefaultMilestoneMergeTransaction(
  mergeMilestone: MilestoneMergeTransactionRunner = mergeMilestoneByPreference,
): MilestoneMergeTransactionRunner {
  return createMilestoneMergeTransaction(mergeMilestone);
}
