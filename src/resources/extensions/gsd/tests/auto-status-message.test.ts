// Project/App: gsd-pi
// File Purpose: Visual contract tests for compact GSD status notification cards.

import test from "node:test";
import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";

import {
  formatConnectedStepStack,
  formatPostUnitStatusCard,
  formatVerificationGateCard,
  tailOutput,
} from "../auto-status-message.ts";
import type { VerificationCheck, VerificationResult } from "../types.ts";

test("formatPostUnitStatusCard wraps verification metadata in a compact card", () => {
  const message = formatPostUnitStatusCard("✓ Verification Gate", "2/2 checks passed");
  const plain = stripVTControlCharacters(message);

  assert.match(message, /\x1b\[/);
  assert.match(plain, /^    ╭─ ✓ Verification Gate/m);
  assert.match(plain, /^       2\/2 checks passed/m);
  assert.match(plain, /^    ╰/m);
  assert.doesNotMatch(plain, /^          ╭─/m);
  assert.doesNotMatch(plain, /│/);
});

test("formatConnectedStepStack renders task completion as a compact receipt", () => {
  const message = formatConnectedStepStack(
    "✓ GSD Task Complete",
    "executing M011/S03/T01",
  );
  const plain = stripVTControlCharacters(message);

  assert.match(message, /\x1b\[/);
  assert.doesNotMatch(plain.split("\n")[0] ?? "", /╰────╮/);
  assert.match(plain, /^    ╭─ ✓ GSD Task Complete/m);
  assert.match(plain, /^       Completed: executing M011\/S03\/T01/m);
  assert.match(plain, /^    ╰/m);
  assert.doesNotMatch(plain, /^    ╰────╮/m);
  assert.doesNotMatch(plain, /^    ╭─ Next step/m);
  assert.doesNotMatch(plain, /Next: Execute T02: Build tag filter nav/);
  assert.doesNotMatch(plain, /Continue: \/gsd next/);
  assert.doesNotMatch(plain, /Auto-run: \/gsd auto/);
  assert.doesNotMatch(plain, /\/gsd next/);
  assert.doesNotMatch(plain, /\/gsd auto/);
  assert.doesNotMatch(plain, /^          ╭─/m);
  assert.doesNotMatch(plain, /│/);
});

test("formatPostUnitStatusCard indents every line of a multi-line detail", () => {
  const plain = stripVTControlCharacters(
    formatPostUnitStatusCard("✕ Verification Gate", "first line\n  nested line\nthird line"),
  );

  assert.deepEqual(plain.split("\n").slice(1, 4), [
    "       first line",
    "         nested line",
    "       third line",
  ]);
});

test("tailOutput keeps the last 8 lines", () => {
  const text = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");

  assert.deepEqual(tailOutput(text), [
    "line 5", "line 6", "line 7", "line 8", "line 9", "line 10", "line 11", "line 12",
  ]);
});

test("tailOutput strips ANSI colour sequences", () => {
  assert.deepEqual(tailOutput("\x1b[31merror: boom\x1b[0m"), ["error: boom"]);
});

test("tailOutput strips other control characters and C1 escapes", () => {
  assert.deepEqual(tailOutput("a\x00b\x07c\x08d\x7fe\x9b31mf"), ["abcdef"]);
});

test("tailOutput keeps only the text after the last carriage return on a line", () => {
  assert.deepEqual(tailOutput("10%\r50%\r100%"), ["100%"]);
});

test("tailOutput treats CRLF line endings as plain line breaks", () => {
  assert.deepEqual(tailOutput("one\r\ntwo\r\n"), ["one", "two"]);
});

test("tailOutput truncates a long line to 200 characters ending in an ellipsis", () => {
  const [line] = tailOutput("x".repeat(500));

  assert.equal(line?.length, 200);
  assert.ok(line?.endsWith("…"));
});

test("tailOutput does not split a surrogate pair when truncating", () => {
  const [line] = tailOutput("😀".repeat(300));

  assert.doesNotMatch(line ?? "", /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
});

test("tailOutput returns no lines for empty or whitespace-only input", () => {
  assert.deepEqual(tailOutput(""), []);
  assert.deepEqual(tailOutput("  \n\t\n \x1b[0m\n"), []);
});

test("tailOutput drops trailing blank lines before taking the tail", () => {
  assert.deepEqual(tailOutput("a\nb\n\n\n"), ["a", "b"]);
});

function check(overrides: Partial<VerificationCheck>): VerificationCheck {
  return { command: "pnpm test", exitCode: 0, stdout: "", stderr: "", durationMs: 4200, ...overrides };
}

function gateResult(checks: VerificationCheck[], passed: boolean): VerificationResult {
  return { passed, checks, discoverySource: "task-plan", timestamp: 0 };
}

function renderGateCard(result: VerificationResult, timeoutMs = 120_000): string {
  return stripVTControlCharacters(formatVerificationGateCard(result, { timeoutMs }));
}

const CARD_RULE = "    ╰────────────────────────────────────────";

test("formatVerificationGateCard renders one row per passing check", () => {
  const card = renderGateCard(
    gateResult([check({}), check({ command: "pnpm lint", durationMs: 800 })], true),
  );

  assert.equal(
    card,
    [
      "    ╭─ ✓ Verification Gate — 2/2 checks passed",
      "       ✓ pnpm test  4.2s",
      "       ✓ pnpm lint  0.8s",
      "       source: task-plan · timeout 120s",
      CARD_RULE,
    ].join("\n"),
  );
});

test("formatVerificationGateCard follows a failed row with the stderr tail", () => {
  const card = renderGateCard(
    gateResult(
      [
        check({}),
        check({
          command: "pnpm lint",
          exitCode: 1,
          durationMs: 41_000,
          stdout: "ignored stdout",
          stderr: "\x1b[31mfirst\x1b[0m\nsecond\n",
        }),
      ],
      false,
    ),
  );

  assert.equal(
    card,
    [
      "    ╭─ ✕ Verification Gate — 1 of 2 failed",
      "       ✓ pnpm test  4.2s",
      "       ✕ pnpm lint  exit 1 · 41.0s",
      "           first",
      "           second",
      "       source: task-plan · timeout 120s",
      CARD_RULE,
    ].join("\n"),
  );
});

test("formatVerificationGateCard falls back to stdout when stderr is empty", () => {
  const card = renderGateCard(
    gateResult([check({ exitCode: 2, durationMs: 1000, stdout: "1 failing\n  expected true", stderr: "  \n" })], false),
  );

  assert.equal(
    card,
    [
      "    ╭─ ✕ Verification Gate — 1 of 1 failed",
      "       ✕ pnpm test  exit 2 · 1.0s",
      "           1 failing",
      "             expected true",
      "       source: task-plan · timeout 120s",
      CARD_RULE,
    ].join("\n"),
  );
});

test("formatVerificationGateCard annotates a timed-out check", () => {
  const card = renderGateCard(
    gateResult(
      [check({ exitCode: 124, durationMs: 120_000, failureClass: "timeout", stderr: "timed out after 120000ms" })],
      false,
    ),
  );

  assert.equal(
    card,
    [
      "    ╭─ ✕ Verification Gate — 1 of 1 failed",
      "       ✕ pnpm test  exit 124 · 120.0s · timed out after 120000ms",
      "           timed out after 120000ms",
      "       source: task-plan · timeout 120s",
      CARD_RULE,
    ].join("\n"),
  );
});

test("formatVerificationGateCard shows the expected exit code of a passing check", () => {
  const card = renderGateCard(
    gateResult([check({ command: "grep -q todo src", exitCode: 1, expectedExitCode: 1 })], true),
  );

  assert.equal(
    card,
    [
      "    ╭─ ✓ Verification Gate — 1/1 checks passed",
      "       ✓ grep -q todo src  4.2s · expected exit 1",
      "       source: task-plan · timeout 120s",
      CARD_RULE,
    ].join("\n"),
  );
});

test("formatVerificationGateCard shows the expected exit code of a failing check", () => {
  const card = renderGateCard(
    gateResult([check({ exitCode: 0, expectedExitCode: 1, stdout: "unexpected success" })], false),
  );

  assert.match(card, /^       ✕ pnpm test {2}exit 0 · 4\.2s · expected exit 1$/m);
  assert.match(card, /^           unexpected success$/m);
});

test("formatVerificationGateCard shows the rewritten command", () => {
  const card = renderGateCard(
    gateResult([check({ command: "python -m pytest", rewrittenCommand: "python3 -m pytest" })], true),
  );

  assert.match(card, /^       ✓ python -m pytest {2}4\.2s · rewritten → python3 -m pytest$/m);
});

test("formatVerificationGateCard keeps a multi-line or very long command on one row", () => {
  const card = renderGateCard(
    gateResult([check({ command: `echo one\necho two ${"x".repeat(400)}` })], true),
  );
  const row = card.split("\n").find((line) => line.includes("echo one"));

  assert.ok(row);
  assert.ok(row.includes("echo one echo two"));
  assert.ok(row.length < 140, `row is ${row.length} characters`);
  assert.ok(row.includes("…"));
});

test("formatVerificationGateCard strips escape sequences from a command", () => {
  const card = formatVerificationGateCard(
    gateResult([check({ command: "echo \x1b[2Jhi" })], true),
    { timeoutMs: 1000 },
  );

  assert.doesNotMatch(stripVTControlCharacters(card), /\x1b|\[2J/);
});

test("formatVerificationGateCard colours a failed card red and a passing card green", () => {
  const failed = formatVerificationGateCard(gateResult([check({ exitCode: 1 })], false), { timeoutMs: 1000 });
  const passed = formatVerificationGateCard(gateResult([check({})], true), { timeoutMs: 1000 });

  assert.match(failed.split("\n")[0] ?? "", /\x1b\[31m/);
  assert.match(passed.split("\n")[0] ?? "", /\x1b\[32m/);
});

test("formatVerificationGateCard explains a failed verdict when every check passed and a runtime error blocked it", () => {
  const card = renderGateCard({
    ...gateResult([check({}), check({ command: "pnpm lint", durationMs: 800 })], false),
    runtimeErrors: [
      { source: "browser", severity: "error", message: "Uncaught TypeError:\n  x is undefined", blocking: true },
      { source: "bg-shell", severity: "warning", message: "slow start", blocking: false },
    ],
  });

  assert.equal(
    card,
    [
      "    ╭─ ✕ Verification Gate — 2/2 checks passed, verdict failed",
      "       ✓ pnpm test  4.2s",
      "       ✓ pnpm lint  0.8s",
      "       runtime error: Uncaught TypeError: x is undefined",
      "       source: task-plan · timeout 120s",
      CARD_RULE,
    ].join("\n"),
  );
});

test("formatVerificationGateCard gives a generic reason when the verdict failed with no failed check or runtime error", () => {
  const card = renderGateCard(gateResult([check({})], false));

  assert.equal(
    card,
    [
      "    ╭─ ✕ Verification Gate — 1/1 checks passed, verdict failed",
      "       ✓ pnpm test  4.2s",
      "       reason: verdict did not pass; see the retry or pause message",
      "       source: task-plan · timeout 120s",
      CARD_RULE,
    ].join("\n"),
  );
});

test("formatVerificationGateCard lists blocking runtime errors after a failed check", () => {
  const card = renderGateCard({
    ...gateResult([check({ exitCode: 1, stderr: "boom" })], false),
    runtimeErrors: [{ source: "bg-shell", severity: "crash", message: "server crashed", blocking: true }],
  });

  assert.equal(
    card,
    [
      "    ╭─ ✕ Verification Gate — 1 of 1 failed",
      "       ✕ pnpm test  exit 1 · 4.2s",
      "           boom",
      "       runtime error: server crashed",
      "       source: task-plan · timeout 120s",
      CARD_RULE,
    ].join("\n"),
  );
});
