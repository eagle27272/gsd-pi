// Project/App: gsd-pi
// File Purpose: Tests for the milestone pull-request gate (git.merge_via "pr").
//
// Real local git fixtures (a bare repo as the remote) with an injected gh runner,
// so nothing touches the network or a real gh install.

import test from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  fastForwardIntegrationBranch,
  findMilestonePullRequest,
  getMergeVia,
  publishMilestonePullRequest,
  type GhRunner,
} from "../milestone-pull-request.ts";
import { git, makeTempDir, makeTempRepo } from "./test-utils.ts";

const BRANCH = "milestone/M001";

function makeRepoWithBareRemote(): { repo: string; bare: string; cleanup: () => void } {
  const repo = makeTempRepo("gsd-mpr-test-");
  const bare = join(makeTempDir("gsd-mpr-remote-"), "remote.git");
  git(repo, "init", "--bare", "--initial-branch=main", bare);
  git(repo, "remote", "add", "origin", bare);
  git(repo, "push", "origin", "main");
  git(repo, "checkout", "-b", BRANCH);
  writeFileSync(join(repo, "feature.txt"), "feature\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "feat: milestone work");
  git(repo, "checkout", "main");
  return {
    repo,
    bare,
    cleanup: () => {
      rmSync(repo, { recursive: true, force: true });
      rmSync(bare, { recursive: true, force: true });
    },
  };
}

interface FakeGh {
  run: GhRunner;
  calls: string[][];
}

function fakeGh(listJson: unknown, createUrl = "https://github.com/o/r/pull/7"): FakeGh {
  const calls: string[][] = [];
  const run: GhRunner = (_cwd, args) => {
    calls.push([...args]);
    if (args[1] === "list") return { ok: true, stdout: JSON.stringify(listJson) };
    if (args[1] === "create") return { ok: true, stdout: `${createUrl}\n` };
    return { ok: false, stdout: "", error: `unexpected gh call: ${args.join(" ")}` };
  };
  return { run, calls };
}

const publishRequest = (repo: string) => ({
  basePath: repo,
  milestoneBranch: BRANCH,
  base: "main",
  remote: "origin",
  title: "feat: M001",
  body: "body",
});

test("getMergeVia defaults to local and only honours pr", () => {
  assert.equal(getMergeVia(undefined), "local");
  assert.equal(getMergeVia({}), "local");
  assert.equal(getMergeVia({ git: { merge_via: "local" } }), "local");
  assert.equal(getMergeVia({ git: { merge_via: "pr" } }), "pr");
});

test("findMilestonePullRequest prefers open over merged over closed, then the newest", () => {
  const rows = [
    { number: 1, url: "u1", state: "CLOSED" },
    { number: 2, url: "u2", state: "MERGED" },
    { number: 3, url: "u3", state: "OPEN" },
    { number: 4, url: "u4", state: "OPEN" },
  ];
  const found = findMilestonePullRequest("/unused", BRANCH, fakeGh(rows).run);
  assert.deepEqual(found, { ok: true, pr: { url: "u4", state: "OPEN" } });

  const noOpen = findMilestonePullRequest("/unused", BRANCH, fakeGh(rows.slice(0, 2)).run);
  assert.deepEqual(noOpen, { ok: true, pr: { url: "u2", state: "MERGED" } });
});

test("findMilestonePullRequest reports no PR, gh failures and malformed output", () => {
  assert.deepEqual(findMilestonePullRequest("/unused", BRANCH, fakeGh([]).run), { ok: true, pr: null });

  const failing: GhRunner = () => ({ ok: false, stdout: "", error: "gh auth login required" });
  assert.deepEqual(findMilestonePullRequest("/unused", BRANCH, failing), {
    ok: false,
    error: "gh auth login required",
  });

  const garbage: GhRunner = () => ({ ok: true, stdout: "not json" });
  const result = findMilestonePullRequest("/unused", BRANCH, garbage);
  assert.equal(result.ok, false);
});

test("publish pushes the branch and creates a non-draft PR when none exists", () => {
  const { repo, bare, cleanup } = makeRepoWithBareRemote();
  try {
    const gh = fakeGh([]);
    const outcome = publishMilestonePullRequest(publishRequest(repo), gh.run);

    assert.deepEqual(outcome, {
      kind: "open",
      pr: { url: "https://github.com/o/r/pull/7", state: "OPEN" },
      created: true,
    });
    assert.match(git(repo, "ls-remote", "--heads", bare, BRANCH), /refs\/heads\/milestone\/M001/);

    const create = gh.calls.find((args) => args[1] === "create");
    assert.ok(create, "gh pr create was called");
    assert.ok(!create.includes("--draft"), "PR is not a draft");
    assert.equal(create[create.indexOf("--head") + 1], BRANCH);
    assert.equal(create[create.indexOf("--base") + 1], "main");
  } finally {
    cleanup();
  }
});

test("publish does not push or create when a PR already exists", () => {
  const { repo, bare, cleanup } = makeRepoWithBareRemote();
  try {
    const open = fakeGh([{ number: 5, url: "https://github.com/o/r/pull/5", state: "OPEN" }]);
    assert.deepEqual(publishMilestonePullRequest(publishRequest(repo), open.run), {
      kind: "open",
      pr: { url: "https://github.com/o/r/pull/5", state: "OPEN" },
      created: false,
    });
    assert.equal(open.calls.some((args) => args[1] === "create"), false);
    assert.equal(git(repo, "ls-remote", "--heads", bare, BRANCH), "", "branch was not pushed");

    const merged = fakeGh([{ number: 5, url: "u", state: "MERGED" }]);
    assert.equal(publishMilestonePullRequest(publishRequest(repo), merged.run).kind, "merged");

    const closed = fakeGh([{ number: 5, url: "u", state: "CLOSED" }]);
    assert.equal(publishMilestonePullRequest(publishRequest(repo), closed.run).kind, "closed");
  } finally {
    cleanup();
  }
});

test("publish reports a missing remote and a failing gh create without throwing", () => {
  const { repo, cleanup } = makeRepoWithBareRemote();
  try {
    const noRemote = publishMilestonePullRequest({ ...publishRequest(repo), remote: "upstream" }, fakeGh([]).run);
    assert.equal(noRemote.kind, "error");
    assert.match(noRemote.kind === "error" ? noRemote.error : "", /upstream/);

    const createFails: GhRunner = (_cwd, args) =>
      args[1] === "list"
        ? { ok: true, stdout: "[]" }
        : { ok: false, stdout: "", error: "GraphQL: not permitted" };
    const failed = publishMilestonePullRequest(publishRequest(repo), createFails);
    assert.equal(failed.kind, "error");
    assert.match(failed.kind === "error" ? failed.error : "", /gh pr create failed: GraphQL: not permitted/);
  } finally {
    cleanup();
  }
});

function advanceRemoteMain(bare: string): void {
  const clone = makeTempDir("gsd-mpr-clone-");
  try {
    git(clone, "clone", bare, "work");
    const work = join(clone, "work");
    git(work, "config", "user.email", "test@test.com");
    git(work, "config", "user.name", "Test");
    git(work, "config", "core.excludesFile", "/dev/null");
    writeFileSync(join(work, "merged.txt"), "from the merged PR\n");
    git(work, "add", "-A");
    git(work, "commit", "-m", "feat: squash of the PR");
    git(work, "push", "origin", "main");
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}

test("fastForwardIntegrationBranch fast-forwards a checked-out base", () => {
  const { repo, bare, cleanup } = makeRepoWithBareRemote();
  try {
    advanceRemoteMain(bare);
    const result = fastForwardIntegrationBranch(repo, "origin", "main");
    assert.deepEqual(result, { ok: true });
    assert.equal(git(repo, "show", "main:merged.txt"), "from the merged PR");
  } finally {
    cleanup();
  }
});

test("fastForwardIntegrationBranch updates a base that is not checked out", () => {
  const { repo, bare, cleanup } = makeRepoWithBareRemote();
  try {
    advanceRemoteMain(bare);
    git(repo, "checkout", BRANCH);
    const result = fastForwardIntegrationBranch(repo, "origin", "main");
    assert.deepEqual(result, { ok: true });
    assert.equal(git(repo, "show", "main:merged.txt"), "from the merged PR");
    assert.equal(git(repo, "branch", "--show-current"), BRANCH);
  } finally {
    cleanup();
  }
});

test("fastForwardIntegrationBranch is a no-op when local is already current", () => {
  const { repo, cleanup } = makeRepoWithBareRemote();
  try {
    const before = git(repo, "rev-parse", "main");
    assert.deepEqual(fastForwardIntegrationBranch(repo, "origin", "main"), { ok: true });
    assert.equal(git(repo, "rev-parse", "main"), before);
  } finally {
    cleanup();
  }
});

test("fastForwardIntegrationBranch refuses a diverged local base and leaves it untouched", () => {
  const { repo, bare, cleanup } = makeRepoWithBareRemote();
  try {
    advanceRemoteMain(bare);
    writeFileSync(join(repo, "local-only.txt"), "local\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "local commit");
    const before = git(repo, "rev-parse", "main");

    const result = fastForwardIntegrationBranch(repo, "origin", "main");
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /diverged/);
    assert.equal(git(repo, "rev-parse", "main"), before);
  } finally {
    cleanup();
  }
});

test("fastForwardIntegrationBranch reports a missing remote", () => {
  const repo = makeTempRepo("gsd-mpr-noremote-");
  try {
    const result = fastForwardIntegrationBranch(repo, "origin", "main");
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /origin/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
