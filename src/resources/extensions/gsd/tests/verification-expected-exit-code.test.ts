// Project/App: gsd-pi
// File Purpose: Regression tests that a verification check can declare the non-zero exit code it
// expects, so absence checks such as `grep -q token file` are not recorded as failures (#333).

import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  openDatabase,
  closeDatabase,
  isDbAvailable,
  insertMilestone,
  insertSlice,
  insertTask,
  insertVerificationEvidence,
  getTaskVerificationEvidence,
} from "../gsd-db.ts";
import {
  discoverCommands,
  formatFailureContext,
  formatFailureSignature,
  hasQualifyingTaskEvidence,
  runVerificationGate,
} from "../verification-gate.ts";

async function withRtkDisabled<T>(callback: () => T | Promise<T>): Promise<T> {
  const previous = process.env.GSD_RTK_DISABLED;
  process.env.GSD_RTK_DISABLED = "1";
  try {
    return await callback();
  } finally {
    if (previous === undefined) delete process.env.GSD_RTK_DISABLED;
    else process.env.GSD_RTK_DISABLED = previous;
  }
}

describe("hasQualifyingTaskEvidence with expectedExitCode", () => {
  test("expectedExitCode 1 and exitCode 1 qualifies", () => {
    assert.equal(
      hasQualifyingTaskEvidence([
        { command: "grep -q forbidden README.md", exitCode: 1, expectedExitCode: 1, verdict: "pass" },
      ]),
      true,
    );
  });

  test("an unset expectedExitCode with exitCode 1 still fails", () => {
    assert.equal(
      hasQualifyingTaskEvidence([{ command: "grep -q forbidden README.md", exitCode: 1, verdict: "pass" }]),
      false,
    );
  });

  test("an unset expectedExitCode with exitCode 0 still qualifies", () => {
    assert.equal(
      hasQualifyingTaskEvidence([{ command: "pnpm test", exitCode: 0, verdict: "pass" }]),
      true,
    );
  });

  test("an exit code different from the declared expectation does not qualify", () => {
    assert.equal(
      hasQualifyingTaskEvidence([
        { command: "grep -q forbidden README.md", exitCode: 0, expectedExitCode: 1, verdict: "pass" },
      ]),
      false,
    );
    assert.equal(
      hasQualifyingTaskEvidence([
        { command: "grep -q forbidden missing.md", exitCode: 2, expectedExitCode: 1, verdict: "pass" },
      ]),
      false,
    );
  });

  test("a matching exit code with a failing verdict does not qualify", () => {
    assert.equal(
      hasQualifyingTaskEvidence([
        { command: "grep -q forbidden README.md", exitCode: 1, expectedExitCode: 1, verdict: "fail" },
      ]),
      false,
    );
  });
});

describe("runVerificationGate with an inline expect-exit directive", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = join(tmpdir(), `gsd-expect-exit-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, "sample.txt"), "present\n");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  test("discoverCommands strips the directive and reports the expected exit code", () => {
    const discovered = discoverCommands({
      cwd: tmp,
      taskPlanVerify: "grep -q missing sample.txt # expect-exit: 1\ngrep -q present sample.txt",
    });

    assert.deepEqual(discovered.commands, ["grep -q missing sample.txt", "grep -q present sample.txt"]);
    assert.deepEqual(discovered.expectedExitCodes, [1, 0]);
    assert.equal(discovered.source, "task-plan");
  });

  test("a check that exits with its declared non-zero code passes the gate", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({ cwd: tmp, taskPlanVerify: "grep -q missing sample.txt # expect-exit: 1" }),
    );

    assert.equal(result.passed, true);
    assert.equal(result.checks[0].exitCode, 1);
    assert.equal(result.checks[0].expectedExitCode, 1);
    assert.equal(formatFailureContext(result), "");
    assert.equal(formatFailureSignature(result), "");
  });

  test("the same command without a directive still fails", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({ cwd: tmp, taskPlanVerify: "grep -q missing sample.txt" }),
    );

    assert.equal(result.passed, false);
    assert.equal(result.checks[0].expectedExitCode, undefined);
    assert.match(formatFailureContext(result), /exit code 1/);
  });

  test("a check that exits 0 when it expected 1 fails", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({ cwd: tmp, taskPlanVerify: "grep -q present sample.txt # expect-exit: 1" }),
    );

    assert.equal(result.passed, false);
    assert.match(formatFailureContext(result), /exit code 0/);
    assert.match(formatFailureContext(result), /expected 1/);
  });

  test("an unrelated failure exit code does not satisfy an expected exit 1", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({ cwd: tmp, taskPlanVerify: "grep -q present no-such-file.txt # expect-exit: 1" }),
    );

    assert.equal(result.checks[0].exitCode, 2);
    assert.equal(result.passed, false);
  });

  test("a mix of expected and ordinary checks passes only when each meets its expectation", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({
        cwd: tmp,
        taskPlanVerify: "grep -q present sample.txt\ngrep -q missing sample.txt # expect-exit: 1",
      }),
    );

    assert.equal(result.passed, true);
    assert.equal(result.checks.length, 2);
  });

  test("a directive inside a quoted argument is not treated as a directive", () => {
    const discovered = discoverCommands({
      cwd: tmp,
      taskPlanVerify: "grep -q '# expect-exit: 1' sample.txt",
    });

    assert.deepEqual(discovered.commands, ["grep -q '# expect-exit: 1' sample.txt"]);
    assert.equal(discovered.expectedExitCodes, undefined);
  });
});

describe("bare grep/rg exit 1 warning", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = join(tmpdir(), `gsd-grep-warning-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, "sample.txt"), "present\n");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  test("a bare grep -q that exits 1 points at both fixes", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({ cwd: tmp, preferenceCommands: ["grep -q missing sample.txt"] }),
    );

    assert.equal(result.passed, false);
    assert.match(result.checks[0].stderr, /! grep -q/);
    assert.match(result.checks[0].stderr, /expect-exit: 1/);
  });

  test("a bare grep without -q that exits 1 is warned about too", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({ cwd: tmp, preferenceCommands: ["grep missing sample.txt"] }),
    );

    assert.match(result.checks[0].stderr, /expect-exit: 1/);
  });

  test("a negated grep produces no warning", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({ cwd: tmp, preferenceCommands: ["! grep -q missing sample.txt"] }),
    );

    assert.equal(result.passed, true);
    assert.equal(result.checks[0].stderr, "");
  });

  test("a grep that exits 1 as declared produces no warning", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({ cwd: tmp, taskPlanVerify: "grep -q missing sample.txt # expect-exit: 1" }),
    );

    assert.equal(result.checks[0].stderr, "");
  });

  test("a non-search command that exits 1 is not warned about", async () => {
    const result = await withRtkDisabled(() =>
      runVerificationGate({ cwd: tmp, preferenceCommands: ["sh -c 'exit 1'"] }),
    );

    assert.equal(result.checks[0].stderr, "");
  });
});

describe("verification_evidence persists expectedExitCode", () => {
  beforeEach(() => {
    openDatabase(":memory:");
    if (!isDbAvailable()) return;
    insertMilestone({ id: "m1" });
    insertSlice({ id: "s1", milestoneId: "m1" });
    insertTask({ id: "t1", sliceId: "s1", milestoneId: "m1" });
  });

  afterEach(() => {
    closeDatabase();
  });

  test("a declared expectation round-trips and qualifies", () => {
    if (!isDbAvailable()) return;
    insertVerificationEvidence({
      taskId: "t1",
      sliceId: "s1",
      milestoneId: "m1",
      command: "grep -q forbidden README.md",
      exitCode: 1,
      expectedExitCode: 1,
      verdict: "pass",
      durationMs: 5,
    });

    const evidence = getTaskVerificationEvidence("m1", "s1", "t1");

    assert.equal(evidence[0].expectedExitCode, 1);
    assert.equal(hasQualifyingTaskEvidence(evidence), true);
  });

  test("an omitted expectation defaults to 0 and a non-zero exit does not qualify", () => {
    if (!isDbAvailable()) return;
    insertVerificationEvidence({
      taskId: "t1",
      sliceId: "s1",
      milestoneId: "m1",
      command: "grep -q forbidden README.md",
      exitCode: 1,
      verdict: "pass",
      durationMs: 5,
    });

    const evidence = getTaskVerificationEvidence("m1", "s1", "t1");

    assert.equal(evidence[0].expectedExitCode ?? 0, 0);
    assert.equal(hasQualifyingTaskEvidence(evidence), false);
  });
});
