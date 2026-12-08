// Project/App: gsd-pi
// File Purpose: Integration tests for the pull-request milestone gate (git.merge_via "pr").
/**
 * Real git worktrees and a bare remote, with a fake `gh` on PATH whose PR state
 * lives in a JSON file the tests flip between OPEN, MERGED and CLOSED.
 */

import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

import { createAutoWorktree as createAutoWorktreeBase } from "../../auto-worktree-creation.ts";
import { mergeMilestoneViaPullRequest } from "../../auto-worktree-merge.ts";
import { closeDatabase } from "../../gsd-db.ts";
import { seedMergeReadyMilestone } from "../merge-ready-fixture.ts";
import { createGsdIntegrationProject } from "./gsd-integration-fixture.ts";

const PR_URL = "https://example.test/o/r/pull/9";

function run(cmd: string, cwd: string): string {
  return execSync(cmd, { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf-8" }).trim();
}

function makeRoadmap(milestoneId: string): string {
  return `# ${milestoneId}: PR gated\n\n## Slices\n- [x] **S01: Gated slice**\n`;
}

describe("auto-worktree-pr-merge", { timeout: 300_000 }, () => {
  const savedCwd = process.cwd();
  const savedPath = process.env.PATH;
  const tempDirs: string[] = [];
  let binDir: string;
  let ghLog: string;
  let ghState: string;

  function setPullRequestState(state: "OPEN" | "MERGED" | "CLOSED" | "NONE"): void {
    writeFileSync(ghState, state);
  }

  function ghCalls(): string[][] {
    if (!existsSync(ghLog)) return [];
    return readFileSync(ghLog, "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
  }

  beforeEach(() => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "wt-pr-gh-")));
    tempDirs.push(dir);
    binDir = join(dir, "bin");
    ghLog = join(dir, "gh-calls.log");
    ghState = join(dir, "gh-state");
    mkdirSync(binDir, { recursive: true });
    setPullRequestState("NONE");
    const script = [
      "#!/usr/bin/env node",
      "const fs = require('node:fs');",
      "const args = process.argv.slice(2);",
      `fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n');`,
      `const state = fs.readFileSync(${JSON.stringify(ghState)}, 'utf-8').trim();`,
      "if (state === 'FAIL') { process.stderr.write('gh: boom\\n'); process.exit(1); }",
      "if (args[1] === 'list') {",
      "  const rows = state === 'NONE' ? [] : [{ number: 9, url: " + JSON.stringify(PR_URL) + ", state }];",
      "  process.stdout.write(JSON.stringify(rows));",
      "} else if (args[1] === 'create') {",
      `  fs.writeFileSync(${JSON.stringify(ghState)}, 'OPEN');`,
      `  process.stdout.write(${JSON.stringify(PR_URL)} + '\\n');`,
      "}",
    ].join("\n");
    const ghPath = join(binDir, "gh");
    writeFileSync(ghPath, script, "utf-8");
    chmodSync(ghPath, 0o755);
    process.env.PATH = `${binDir}:${savedPath ?? ""}`;
  });

  afterEach(() => {
    process.chdir(savedCwd);
    process.env.PATH = savedPath;
    closeDatabase();
    for (const d of tempDirs) {
      if (existsSync(d)) rmSync(d, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  function freshRepoWithRemote(): { repo: string; bare: string; wtPath: string } {
    const repo = createGsdIntegrationProject({
      prefix: "wt-pr-merge-",
      initialFiles: {
        ".gitignore": ".gsd/worktrees/\n.gsd/gsd.db*\n",
        ".gsd/STATE.md": "# State\n",
        ".gsd/PREFERENCES.md": "---\nversion: 1\ngit:\n  merge_via: pr\n  isolation: worktree\n---\n",
      },
    }).root;
    tempDirs.push(repo);

    const bare = realpathSync(mkdtempSync(join(tmpdir(), "wt-pr-bare-")));
    tempDirs.push(bare);
    run("git init --bare --initial-branch=main", bare);
    run(`git remote add origin ${bare}`, repo);
    run("git push -u origin main", repo);

    seedMergeReadyMilestone(repo, "M050");
    const wtPath = createAutoWorktreeBase(repo, "M050");
    writeFileSync(join(wtPath, "gated.ts"), "export const gated = true;\n");
    run("git add .", wtPath);
    run('git commit -m "feat: gated work"', wtPath);
    return { repo, bare, wtPath };
  }

  function mergeRemoteMain(bare: string): void {
    const clone = realpathSync(mkdtempSync(join(tmpdir(), "wt-pr-clone-")));
    tempDirs.push(clone);
    run(`git clone ${bare} work`, clone);
    const work = join(clone, "work");
    run("git config user.email test@test.com", work);
    run("git config user.name Test", work);
    run("git config core.excludesFile /dev/null", work);
    writeFileSync(join(work, "gated.ts"), "export const gated = true;\n");
    run("git add .", work);
    run('git commit -m "feat: squash of the PR"', work);
    run("git push origin main", work);
  }

  test("first completion pushes the branch, opens a ready PR and leaves main untouched", () => {
    const { repo, bare, wtPath } = freshRepoWithRemote();
    const mainBefore = run("git rev-parse main", repo);

    const result = mergeMilestoneViaPullRequest(repo, "M050", makeRoadmap("M050"));

    assert.equal(result.awaitingPullRequestUrl, PR_URL);
    assert.equal(result.prCreated, true);
    assert.equal(run("git rev-parse main", repo), mainBefore, "local main is not merged into");
    assert.match(run(`git ls-remote --heads ${bare}`, repo), /refs\/heads\/milestone\/M050/);
    assert.ok(run("git branch", repo).includes("milestone/M050"), "local milestone branch is preserved");
    assert.ok(existsSync(wtPath), "worktree teardown is the lifecycle's job, not this function's");

    const create = ghCalls().find((args) => args[1] === "create");
    assert.ok(create, "gh pr create ran");
    assert.ok(!create.includes("--draft"), "PR is ready for review");
    assert.equal(create[create.indexOf("--base") + 1], "main");
  });

  test("a repeat call with the PR still open does not push or create again", () => {
    const { repo } = freshRepoWithRemote();
    mergeMilestoneViaPullRequest(repo, "M050", makeRoadmap("M050"));
    const createsAfterFirst = ghCalls().filter((args) => args[1] === "create").length;

    const again = mergeMilestoneViaPullRequest(repo, "M050", makeRoadmap("M050"));

    assert.equal(again.awaitingPullRequestUrl, PR_URL);
    assert.equal(again.prCreated, false);
    assert.equal(ghCalls().filter((args) => args[1] === "create").length, createsAfterFirst);
  });

  test("a merged PR fast-forwards main and removes the milestone branch and worktree", () => {
    const { repo, bare, wtPath } = freshRepoWithRemote();
    mergeMilestoneViaPullRequest(repo, "M050", makeRoadmap("M050"));

    setPullRequestState("MERGED");
    mergeRemoteMain(bare);
    const result = mergeMilestoneViaPullRequest(repo, "M050", makeRoadmap("M050"));

    assert.equal(result.awaitingPullRequestUrl, undefined);
    assert.equal(run("git show main:gated.ts", repo), "export const gated = true;");
    assert.ok(!run("git branch", repo).includes("milestone/M050"), "milestone branch deleted");
    assert.ok(!existsSync(wtPath), "worktree removed");
  });

  test("a closed PR is an error and keeps the branch", () => {
    const { repo } = freshRepoWithRemote();
    mergeMilestoneViaPullRequest(repo, "M050", makeRoadmap("M050"));

    setPullRequestState("CLOSED");
    assert.throws(
      () => mergeMilestoneViaPullRequest(repo, "M050", makeRoadmap("M050")),
      /closed without merging/,
    );
    assert.ok(run("git branch", repo).includes("milestone/M050"));
  });

  test("a gh failure stops the milestone with the worktree and branch preserved", () => {
    const { repo, wtPath } = freshRepoWithRemote();
    writeFileSync(ghState, "FAIL");

    assert.throws(
      () => mergeMilestoneViaPullRequest(repo, "M050", makeRoadmap("M050")),
      /Could not look up the pull request/,
    );
    assert.ok(existsSync(wtPath), "worktree preserved");
    assert.ok(run("git branch", repo).includes("milestone/M050"), "branch preserved");
  });

  test("uncommitted worktree changes are committed before the push", () => {
    const { repo, bare, wtPath } = freshRepoWithRemote();
    writeFileSync(join(wtPath, "late.ts"), "export const late = true;\n");

    mergeMilestoneViaPullRequest(repo, "M050", makeRoadmap("M050"));

    const remoteTree = run(`git ls-tree -r --name-only refs/heads/milestone/M050`, bare);
    assert.ok(remoteTree.split("\n").includes("late.ts"), "late file reached the remote branch");
  });
});
