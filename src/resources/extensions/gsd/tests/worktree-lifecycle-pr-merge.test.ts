// Project/App: gsd-pi
// File Purpose: Lifecycle-level tests for a milestone that is awaiting its pull request (git.merge_via "pr").
//
// The merge transaction is injected, so these pin how Worktree Lifecycle turns an
// "awaiting pull request" transaction result into a typed, non-failing exit.

import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  WorktreeLifecycle,
  type WorktreeLifecycleDeps,
  type WorktreeLifecycleTestOverrides,
} from "../worktree-lifecycle.ts";
import { WorktreeStateProjection } from "../worktree-state-projection.ts";
import type { AutoSession } from "../auto/session.ts";

type TestDeps = WorktreeLifecycleDeps & WorktreeLifecycleTestOverrides;

const PR_URL = "https://example.test/o/r/pull/3";

function makeSession(basePath: string): AutoSession {
  return {
    basePath,
    originalBasePath: basePath,
    currentMilestoneId: "M001",
    milestoneStartShas: new Map(),
  } as unknown as AutoSession;
}

function makeNotifyCtx(): {
  notify: (msg: string, level?: "info" | "warning" | "error" | "success") => void;
  calls: Array<{ msg: string; level?: string }>;
} {
  const calls: Array<{ msg: string; level?: string }> = [];
  return { notify: (msg, level) => { calls.push({ msg, level }); }, calls };
}

describe("exitMilestone with an open pull request", () => {
  let baseDir: string;
  let roadmapPath: string;
  const savedCwd = process.cwd();

  beforeEach(() => {
    baseDir = mkdtempSync(join(tmpdir(), "wt-lifecycle-pr-"));
    mkdirSync(join(baseDir, ".gsd", "phases", "01-m001"), { recursive: true });
    roadmapPath = join(baseDir, ".gsd", "phases", "01-m001", "01-ROADMAP.md");
    writeFileSync(roadmapPath, "# M001\n");
    writeFileSync(join(baseDir, ".gsd", "preferences.md"), "## Git\n- isolation: worktree\n");
  });

  afterEach(() => {
    try { process.chdir(savedCwd); } catch { /* best-effort */ }
    rmSync(baseDir, { recursive: true, force: true });
  });

  function makeDeps(teardowns: Array<{ preserveBranch?: boolean } | undefined>): TestDeps {
    return {
      isInAutoWorktree: () => true,
      getIsolationMode: () => "worktree",
      mergeMilestone: () => ({
        pushed: true,
        prCreated: true,
        codeFilesChanged: true,
        awaitingPullRequestUrl: PR_URL,
      }),
      teardownAutoWorktree: (_base: string, _mid: string, opts?: { preserveBranch?: boolean }) => {
        teardowns.push(opts);
      },
      getAutoWorktreePath: () => null,
      autoWorktreeBranch: (mid: string) => `milestone/${mid}`,
      resolveMilestoneFile: (_base: string, _mid: string, type: string) =>
        type === "ROADMAP" ? roadmapPath : null,
      readFileSync: () => "# M001\n",
      loadEffectiveGSDPreferences: () => ({ preferences: {} }),
      invalidateAllCaches: () => undefined,
      worktreeProjection: new WorktreeStateProjection(),
      gitServiceFactory: () => ({}) as never,
    } as unknown as TestDeps;
  }

  test("returns a typed awaiting result and keeps the milestone branch", () => {
    const teardowns: Array<{ preserveBranch?: boolean } | undefined> = [];
    const lifecycle = new WorktreeLifecycle(makeSession(baseDir), makeDeps(teardowns));
    const ctx = makeNotifyCtx();

    const result = lifecycle.exitMilestone("M001", { merge: true }, ctx);

    assert.deepEqual(result, { ok: false, reason: "awaiting-pr-merge", prUrl: PR_URL });
    assert.ok(teardowns.length >= 1, "worktree was torn down");
    assert.ok(teardowns.every((opts) => opts?.preserveBranch === true), "every teardown preserves the branch");
    assert.ok(
      ctx.calls.some((c) => c.msg.includes(PR_URL) && c.level === "info"),
      `expected an info notify naming the PR, got: ${JSON.stringify(ctx.calls)}`,
    );
    assert.ok(
      !ctx.calls.some((c) => /merged to main/i.test(c.msg)),
      "must not claim the milestone merged to main",
    );
  });

  test("the guarded merge passes the awaiting result through after the postflight stash pop", () => {
    const teardowns: Array<{ preserveBranch?: boolean } | undefined> = [];
    const lifecycle = new WorktreeLifecycle(makeSession(baseDir), makeDeps(teardowns));
    let postflightCalls = 0;

    const result = lifecycle.exitMilestone(
      "M001",
      {
        merge: true,
        guardedMerge: {
          projectRoot: baseDir,
          preflightCleanRoot: () => ({ blocked: false, stashPushed: true, stashMarker: "marker" }) as never,
          postflightPopStash: () => {
            postflightCalls += 1;
            return { restored: true, needsManualRecovery: false, message: "ok" } as never;
          },
        },
      },
      makeNotifyCtx(),
    );

    assert.equal(postflightCalls, 1, "the user's stash is restored even though the PR is still open");
    assert.deepEqual(result, { ok: false, reason: "awaiting-pr-merge", prUrl: PR_URL });
  });
});
