// Project/App: gsd-pi
// File Purpose: Tests for the milestone merge transaction wrapper.

import test from "node:test";
import assert from "node:assert/strict";

import {
  createDefaultMilestoneMergeTransaction,
  createMilestoneMergeTransaction,
  runMilestoneMergeTransaction,
} from "../milestone-merge-transaction.js";

test("runMilestoneMergeTransaction delegates to the supplied merge runner", () => {
  const calls: unknown[][] = [];
  const result = runMilestoneMergeTransaction(
    {
      mergeMilestone: (basePath, milestoneId, roadmapContent) => {
        calls.push([basePath, milestoneId, roadmapContent]);
        return { pushed: true, codeFilesChanged: true, commitMessage: "merge M001" };
      },
    },
    {
      basePath: "/repo",
      milestoneId: "M001",
      roadmapContent: "# M001",
    },
  );

  assert.deepEqual(calls, [["/repo", "M001", "# M001"]]);
  assert.deepEqual(result, {
    pushed: true,
    codeFilesChanged: true,
    commitMessage: "merge M001",
  });
});

test("createMilestoneMergeTransaction returns a lifecycle-compatible runner", () => {
  const runner = createMilestoneMergeTransaction(() => ({
    pushed: false,
    codeFilesChanged: false,
  }));

  assert.deepEqual(runner("/repo", "M002", "# M002"), {
    pushed: false,
    codeFilesChanged: false,
  });
});

test("createDefaultMilestoneMergeTransaction hides the legacy merge adapter behind the transaction seam", () => {
  const calls: unknown[][] = [];
  const runner = createDefaultMilestoneMergeTransaction(
    (basePath, milestoneId, roadmapContent) => {
      calls.push([basePath, milestoneId, roadmapContent]);
      return {
        pushed: false,
        codeFilesChanged: true,
        commitMessage: "merge M003",
        prCreated: false,
      };
    },
  );

  assert.deepEqual(runner("/repo", "M003", "# M003"), {
    pushed: false,
    codeFilesChanged: true,
    commitMessage: "merge M003",
    prCreated: false,
  });
  assert.deepEqual(calls, [["/repo", "M003", "# M003"]]);
});

test("createPreferenceMergeRunner routes on git.merge_via", async () => {
  const { createPreferenceMergeRunner } = await import("../milestone-merge-transaction.js");
  const calls: string[] = [];
  const local = () => {
    calls.push("local");
    return { pushed: false, codeFilesChanged: true };
  };
  const viaPr = () => {
    calls.push("pr");
    return { pushed: true, codeFilesChanged: true, awaitingPullRequestUrl: "https://example.test/pull/1" };
  };
  const withPrefs = (git: { merge_via?: "local" | "pr" } | undefined) =>
    createPreferenceMergeRunner(local, viaPr, () => ({ preferences: { git } }));

  assert.equal(withPrefs({ merge_via: "pr" })("/repo", "M001", "# M001").awaitingPullRequestUrl, "https://example.test/pull/1");
  withPrefs({ merge_via: "local" })("/repo", "M001", "# M001");
  withPrefs(undefined)("/repo", "M001", "# M001");

  assert.deepEqual(calls, ["pr", "local", "local"]);
});
