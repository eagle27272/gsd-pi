// Regression guard: require-tests.sh runs in the fast-gates job, which is a
// Mergify merge_condition. On a queue branch GITHUB_HEAD_REF is an opaque
// mergify/merge-queue/<hash>, so the author's branch has to be recovered from
// the queue PR title. A branch-type exemption that fired on the source PR must
// still fire there — otherwise the queue PR fails a check the source PR passed
// and Mergify ejects the car (#191, #326).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const SCRIPT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "require-tests.sh");

const QUEUE_BRANCH = "mergify/merge-queue/64fa2bc30b";
const QUEUE_TITLE = "merge queue: checking #322 on main (c7be7cc)";

/** A repo whose HEAD adds a source file and no test file. */
function repoWithUntestedSourceChange() {
  const dir = mkdtempSync(join(tmpdir(), "require-tests-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" });

  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  // A global core.excludesFile can hide fixture files from `git add`.
  git("config", "core.excludesFile", "/dev/null");
  writeFileSync(join(dir, "README.md"), "seed\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  const base = git("rev-parse", "HEAD").trim();

  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/feature.ts"), "export const a = 1;\n");
  git("add", "-A");
  git("commit", "-qm", "untested source change");

  return { dir, base };
}

/**
 * A `gh` that records its argv and answers per PR number from `headRefs`;
 * a number with no entry exits non-zero like an API failure.
 */
function installFakeGh(binDir, headRefs) {
  const cases = Object.entries(headRefs)
    .map(([number, ref]) => `  */pulls/${number}\\ *) echo '${ref}' ;;`)
    .join("\n");
  const gh = join(binDir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh
echo "$@" >> "$FAKE_GH_LOG"
case "$*" in
${cases}
  *) echo "gh: HTTP 404" >&2; exit 1 ;;
esac
`,
  );
  chmodSync(gh, 0o755);
}

function runRequireTests({ branch, title, headRefs = {}, repository = "owner/repo" }) {
  const { dir, base } = repoWithUntestedSourceChange();
  const binDir = join(dir, ".fake-bin");
  const ghLog = join(dir, "gh.log");
  mkdirSync(binDir);
  writeFileSync(ghLog, "");
  installFakeGh(binDir, headRefs);

  const env = {
    ...process.env,
    PATH: `${binDir}${delimiter}${process.env.PATH}`,
    FAKE_GH_LOG: ghLog,
    PR_BASE_SHA: base,
    GITHUB_HEAD_REF: branch,
  };
  delete env.GITHUB_REF_NAME;
  delete env.PR_TITLE;
  delete env.GITHUB_REPOSITORY;
  if (title !== undefined) env.PR_TITLE = title;
  if (repository !== null) env.GITHUB_REPOSITORY = repository;

  try {
    const result = execFileSync("bash", [SCRIPT], {
      cwd: dir,
      encoding: "utf8",
      stdio: "pipe",
      env,
    });
    return { status: 0, output: result, ghCalls: readGhCalls(ghLog) };
  } catch (error) {
    return {
      status: error.status,
      output: `${error.stdout ?? ""}${error.stderr ?? ""}`,
      ghCalls: readGhCalls(ghLog),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readGhCalls(ghLog) {
  return readFileSync(ghLog, "utf8").split("\n").filter(Boolean);
}

test("an untested source change fails on an ordinary branch", () => {
  assert.equal(runRequireTests({ branch: "feat/add-thing" }).status, 1);
});

test("a chore branch is exempt from the test requirement", () => {
  assert.equal(runRequireTests({ branch: "chore/bump-dep" }).status, 0);
});

for (const type of ["docs", "chore", "ci"]) {
  test(`a ${type}/ PR stays exempt on a Mergify queue branch`, () => {
    const { status, output, ghCalls } = runRequireTests({
      branch: QUEUE_BRANCH,
      title: QUEUE_TITLE,
      headRefs: { 322: `${type}/some_change` },
    });
    assert.equal(status, 0, output);
    assert.deepEqual(ghCalls, ["api repos/owner/repo/pulls/322 --jq .head.ref"]);
  });
}

test("a queue branch carrying a non-exempt PR still fails", () => {
  const { status } = runRequireTests({
    branch: QUEUE_BRANCH,
    title: QUEUE_TITLE,
    headRefs: { 322: "feat/add-thing" },
  });
  assert.equal(status, 1);
});

test("a queue branch fails when the source PR lookup fails", () => {
  const { status, ghCalls } = runRequireTests({
    branch: QUEUE_BRANCH,
    title: QUEUE_TITLE,
    headRefs: {},
  });
  assert.equal(status, 1);
  assert.equal(ghCalls.length, 1);
});

test("a queue branch fails without calling the API when the title names no PR", () => {
  const { status, ghCalls } = runRequireTests({
    branch: QUEUE_BRANCH,
    title: "something else entirely #322",
    headRefs: { 322: "chore/some_change" },
  });
  assert.equal(status, 1);
  assert.deepEqual(ghCalls, []);
});

test("a queue branch fails when the repository is unknown", () => {
  const { status, ghCalls } = runRequireTests({
    branch: QUEUE_BRANCH,
    title: QUEUE_TITLE,
    headRefs: { 322: "chore/some_change" },
    repository: null,
  });
  assert.equal(status, 1);
  assert.deepEqual(ghCalls, []);
});

test("a stacked queue PR is judged by the PR it checks, not the one it is stacked on", () => {
  const { status, output, ghCalls } = runRequireTests({
    branch: QUEUE_BRANCH,
    title: "merge queue: checking #322 on main (d19bcec), stacked on #320",
    headRefs: { 322: "chore/some_change", 320: "feat/add-thing" },
  });
  assert.equal(status, 0, output);
  assert.deepEqual(ghCalls, ["api repos/owner/repo/pulls/322 --jq .head.ref"]);
});

test("a batched queue PR is exempt only when every PR in it is", () => {
  const title = "merge queue: checking #322, #325 on main (c7be7cc)";
  const exempt = runRequireTests({
    branch: QUEUE_BRANCH,
    title,
    headRefs: { 322: "chore/a", 325: "docs/b" },
  });
  assert.equal(exempt.status, 0, exempt.output);

  const mixed = runRequireTests({
    branch: QUEUE_BRANCH,
    title,
    headRefs: { 322: "chore/a", 325: "feat/b" },
  });
  assert.equal(mixed.status, 1);
});

test("the legacy queue branch format still resolves without an API lookup", () => {
  const { status, output, ghCalls } = runRequireTests({
    branch: "mergify/merge-queue/main/chore/bump-dep-abc123",
  });
  assert.equal(status, 0, output);
  assert.deepEqual(ghCalls, []);
});

test("a legacy queue branch carrying a non-exempt PR still fails", () => {
  const { status } = runRequireTests({
    branch: "mergify/merge-queue/main/feat/add-thing-abc123",
  });
  assert.equal(status, 1);
});
