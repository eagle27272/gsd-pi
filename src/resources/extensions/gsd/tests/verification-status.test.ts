// Project/App: gsd-pi
// File Purpose: Tests for the live verification-gate status line.

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import {
	formatVerificationStatusLine,
	startVerificationStatus,
} from "../verification-status.ts";

type SetStatusCall = [string, string | undefined];

function recordingUi() {
	const calls: SetStatusCall[] = [];
	return {
		calls,
		ui: {
			setStatus: (key: string, text: string | undefined) => {
				calls.push([key, text]);
			},
		},
	};
}

test("formatVerificationStatusLine renders index, total, command and elapsed seconds", () => {
	assert.equal(
		formatVerificationStatusLine({ index: 1, total: 3, command: "pnpm test" }, 41_000),
		"Verification 2/3 · pnpm test · 41s",
	);
});

test("formatVerificationStatusLine switches to minutes from 60 seconds", () => {
	assert.equal(
		formatVerificationStatusLine({ index: 0, total: 1, command: "pnpm test" }, 65_000),
		"Verification 1/1 · pnpm test · 1m05s",
	);
	assert.equal(
		formatVerificationStatusLine({ index: 0, total: 1, command: "pnpm test" }, 60_000),
		"Verification 1/1 · pnpm test · 1m00s",
	);
});

test("formatVerificationStatusLine prefixes the target id", () => {
	assert.equal(
		formatVerificationStatusLine({ index: 0, total: 2, command: "make", targetId: "api" }, 0),
		"[api] Verification 1/2 · make · 0s",
	);
});

test("formatVerificationStatusLine collapses a long multi-line command to one truncated line", () => {
	const command = `echo start\n${"x".repeat(80)}\n\t${"y".repeat(120)}`;
	const line = formatVerificationStatusLine({ index: 0, total: 1, command }, 0);
	assert.equal(line.includes("\n"), false);
	const rendered = line.split(" · ")[1];
	assert.equal(rendered.length, 60);
	assert.ok(rendered.endsWith("…"));
	assert.ok(rendered.startsWith("echo start xxx"));
});

test("formatVerificationStatusLine leaves a command of exactly 60 characters untruncated", () => {
	const command = "a".repeat(60);
	const line = formatVerificationStatusLine({ index: 0, total: 1, command }, 0);
	assert.equal(line.split(" · ")[1], command);
});

test("formatVerificationStatusLine strips control characters from the command", () => {
	const line = formatVerificationStatusLine({ index: 0, total: 1, command: "pnpm \x1b[31mtest\x1b[0m\x07 --run" }, 0);
	assert.equal(line, "Verification 1/1 · pnpm test --run · 0s");
});

test("formatVerificationStatusLine does not split a surrogate pair when truncating", () => {
	const command = `${"a".repeat(58)}😀😀😀`;
	const line = formatVerificationStatusLine({ index: 0, total: 1, command }, 0);
	assert.equal(line.split(" · ")[1], `${"a".repeat(58)}😀…`);
});

test("check-start sets the status line and the interval refreshes the elapsed time", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const { ui, calls } = recordingUi();
	const status = startVerificationStatus(ui);

	status.onEvent({ type: "check-start", index: 0, total: 2, command: "pnpm test" });
	assert.deepEqual(calls, [["gsd-verify", "Verification 1/2 · pnpm test · 0s"]]);

	t.mock.timers.tick(1000);
	assert.deepEqual(calls.at(-1), ["gsd-verify", "Verification 1/2 · pnpm test · 1s"]);

	t.mock.timers.tick(4000);
	assert.deepEqual(calls.at(-1), ["gsd-verify", "Verification 1/2 · pnpm test · 5s"]);
	status.stop();
});

test("check-complete does not clear the status line", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const { ui, calls } = recordingUi();
	const status = startVerificationStatus(ui);

	status.onEvent({ type: "check-start", index: 0, total: 1, command: "pnpm test" });
	const before = calls.length;
	status.onEvent({
		type: "check-complete",
		index: 0,
		total: 1,
		check: { command: "pnpm test", exitCode: 0, stdout: "", stderr: "", durationMs: 5 },
	});
	assert.equal(calls.length, before);
	assert.ok(calls.every(([, text]) => text !== undefined));
	status.stop();
});

test("elapsed time restarts for each check", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const { ui, calls } = recordingUi();
	const status = startVerificationStatus(ui);

	status.onEvent({ type: "check-start", index: 0, total: 2, command: "first" });
	t.mock.timers.tick(7000);
	status.onEvent({ type: "check-start", index: 1, total: 2, command: "second" });
	assert.deepEqual(calls.at(-1), ["gsd-verify", "Verification 2/2 · second · 0s"]);
	status.stop();
});

test("the interval does not render before the first check starts", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const { ui, calls } = recordingUi();
	const status = startVerificationStatus(ui);

	t.mock.timers.tick(3000);
	assert.deepEqual(calls, []);
	status.stop();
});

test("stop clears the status, halts the interval and is idempotent", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const { ui, calls } = recordingUi();
	const status = startVerificationStatus(ui);
	status.onEvent({ type: "check-start", index: 0, total: 1, command: "pnpm test" });

	status.stop();
	assert.deepEqual(calls.at(-1), ["gsd-verify", undefined]);
	const afterStop = calls.length;

	t.mock.timers.tick(5000);
	assert.equal(calls.length, afterStop, "no ticks after stop");

	status.stop();
	assert.equal(calls.length, afterStop, "second stop is a no-op");
});

test("onEvent after stop does not set the status again", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const { ui, calls } = recordingUi();
	const status = startVerificationStatus(ui);
	status.stop();
	const afterStop = calls.length;

	status.onEvent({ type: "check-start", index: 0, total: 1, command: "late" });
	t.mock.timers.tick(2000);
	assert.equal(calls.length, afterStop);
});

test("a ui without setStatus, or no ui, is a no-op", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	for (const ui of [undefined, {}]) {
		const status = startVerificationStatus(ui);
		assert.doesNotThrow(() => {
			status.onEvent({ type: "check-start", index: 0, total: 1, command: "pnpm test" });
			t.mock.timers.tick(2000);
			status.stop();
			status.stop();
		});
	}
});

test("the refresh interval is unref'd so it cannot hold the process open", () => {
	const unref = mock.fn();
	const realSetInterval = globalThis.setInterval;
	const realClearInterval = globalThis.clearInterval;
	const handle = { unref };
	const cleared: unknown[] = [];
	globalThis.setInterval = (() => handle) as unknown as typeof setInterval;
	globalThis.clearInterval = ((h: unknown) => {
		cleared.push(h);
	}) as unknown as typeof clearInterval;
	try {
		const status = startVerificationStatus(recordingUi().ui);
		assert.equal(unref.mock.callCount(), 1);
		status.stop();
		assert.deepEqual(cleared, [handle]);
	} finally {
		globalThis.setInterval = realSetInterval;
		globalThis.clearInterval = realClearInterval;
	}
});

test("a throwing setStatus is reported once and never escapes the interval or stop", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const stderrWrites: string[] = [];
	const realWrite = process.stderr.write;
	process.stderr.write = ((chunk: string | Uint8Array) => {
		stderrWrites.push(String(chunk));
		return true;
	}) as typeof process.stderr.write;
	try {
		const status = startVerificationStatus({
			setStatus: () => {
				throw new Error("ui gone");
			},
		});
		assert.doesNotThrow(() => {
			status.onEvent({ type: "check-start", index: 0, total: 1, command: "pnpm test" });
			t.mock.timers.tick(3000);
			status.stop();
		});
	} finally {
		process.stderr.write = realWrite;
	}
	assert.deepEqual(stderrWrites, ["verification-status: setStatus threw: ui gone\n"]);
});
