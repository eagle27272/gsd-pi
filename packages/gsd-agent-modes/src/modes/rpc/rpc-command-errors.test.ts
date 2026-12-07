import assert from "node:assert/strict";
import test from "node:test";
import { settleRpcCommand } from "./rpc-mode.js";
import type { RpcCommand, RpcResponse } from "./rpc-types.js";

const compact = { id: "req_7", type: "compact" } as RpcCommand;

test("a command that throws is answered with its own request id and command name", async () => {
	const response = await settleRpcCommand(compact, async () => {
		throw new Error("Nothing to compact");
	});

	assert.deepEqual(response, {
		id: "req_7",
		type: "response",
		command: "compact",
		success: false,
		error: "Nothing to compact",
	});
});

test("a thrown non-Error value is stringified into the error message", async () => {
	const response = await settleRpcCommand(compact, async () => {
		throw "plain failure";
	});

	assert.equal(response.success, false);
	assert.equal((response as { error: string }).error, "plain failure");
});

test("a command that succeeds returns the handler's response untouched", async () => {
	const ok: RpcResponse = { id: "req_7", type: "response", command: "compact", success: true };

	assert.deepEqual(await settleRpcCommand(compact, async () => ok), ok);
});
