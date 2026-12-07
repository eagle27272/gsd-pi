import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { BgProcess } from "../types.ts";
import { addOutputLine } from "../process-manager.ts";
import { MAX_BUFFER_LINES } from "../types.ts";
import { outputCursor, outputSince } from "../output-cursor.ts";

function makeBg(): BgProcess {
  return {
    output: [],
    stdoutLineCount: 0,
    stderrLineCount: 0,
    lastReadIndex: 0,
  } as unknown as BgProcess;
}

function fill(bg: BgProcess, count: number, prefix: string): void {
  for (let i = 0; i < count; i++) addOutputLine(bg, "stdout", `${prefix}${i}`);
}

describe("bg-shell output cursor", () => {
  test("returns only lines added after the cursor while the buffer is below its cap", () => {
    const bg = makeBg();
    fill(bg, 3, "old-");
    const cursor = outputCursor(bg);
    fill(bg, 2, "new-");

    assert.deepEqual(outputSince(bg, cursor).map((e) => e.line), ["new-0", "new-1"]);
  });

  test("still sees new lines when the buffer was already full at snapshot time", () => {
    const bg = makeBg();
    fill(bg, MAX_BUFFER_LINES, "old-");
    const cursor = outputCursor(bg);
    fill(bg, 3, "new-");

    assert.deepEqual(outputSince(bg, cursor).map((e) => e.line), ["new-0", "new-1", "new-2"]);
  });

  test("drops lines that were trimmed away after the cursor was taken", () => {
    const bg = makeBg();
    const cursor = outputCursor(bg);
    fill(bg, MAX_BUFFER_LINES + 10, "line-");

    const since = outputSince(bg, cursor);
    assert.equal(since.length, MAX_BUFFER_LINES);
    assert.equal(since[0]!.line, "line-10");
  });

  test("counts stderr lines toward the cursor", () => {
    const bg = makeBg();
    addOutputLine(bg, "stderr", "boom");
    const cursor = outputCursor(bg);
    addOutputLine(bg, "stdout", "after");

    assert.deepEqual(outputSince(bg, cursor).map((e) => e.line), ["after"]);
  });
});
