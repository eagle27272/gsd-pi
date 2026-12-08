// Project/App: gsd-pi
// File Purpose: Auto closeout pauses (not stops) when a milestone is waiting on its pull request.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { _runMilestoneMergeWithStashRestore } from "../auto/closeout.js";
import type { IterationContext } from "../auto/types.js";

const PR_URL = "https://example.test/o/r/pull/4";

test("an awaiting-pr-merge exit pauses auto-mode with the PR URL and does not stop it", async (t) => {
  const projectRoot = mkdtempSync(join(tmpdir(), "gsd-closeout-awaiting-pr-"));
  t.after(() => rmSync(projectRoot, { recursive: true, force: true }));

  const pauses: Array<{ message?: string; category?: string }> = [];
  const stops: Array<string | undefined> = [];
  const session = {
    basePath: projectRoot,
    originalBasePath: projectRoot,
    canonicalProjectRoot: projectRoot,
    milestoneMergedInPhasesFor: null as string | null,
  };
  const ic = {
    ctx: { ui: { notify: () => {} } },
    pi: {},
    s: session,
    deps: {
      preflightCleanRoot: () => ({ stashPushed: false, summary: "" }),
      postflightPopStash: () => ({ restored: true, needsManualRecovery: false, message: "" }),
      lifecycle: {
        exitMilestone: () => ({ ok: false, reason: "awaiting-pr-merge", prUrl: PR_URL }) as const,
      },
      pauseAuto: async (_c: unknown, _p: unknown, ctx?: { message?: string; category?: string }) => {
        pauses.push({ message: ctx?.message, category: ctx?.category });
      },
      stopAuto: async (_c: unknown, _p: unknown, reason?: string) => {
        stops.push(reason);
      },
    },
  } as unknown as IterationContext;

  const result = await _runMilestoneMergeWithStashRestore(ic, "M002");

  assert.deepEqual(result, { action: "break", reason: "awaiting-pr-merge" });
  assert.equal(pauses.length, 1);
  assert.match(pauses[0].message ?? "", new RegExp(PR_URL.replaceAll("/", "\\/")));
  assert.match(pauses[0].message ?? "", /M002/);
  assert.deepEqual(stops, [], "stopAuto would re-run the merge path and tear the session down");
  assert.equal(
    session.milestoneMergedInPhasesFor,
    null,
    "an in-process resume must re-check the PR before moving on",
  );
});
