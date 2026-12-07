import test from "node:test";
import assert from "node:assert/strict";

import {
  getConsecutiveErrorUnits,
  getHealthHistory,
  recordHealthSnapshot,
  resetProactiveHealing,
  setLevelChangeCallback,
} from "../doctor-proactive.ts";

test.afterEach(() => {
  setLevelChangeCallback(null);
  resetProactiveHealing();
});

test("resetProactiveHealing clears recorded health snapshots and the error streak", () => {
  recordHealthSnapshot(2, 0, 0);
  recordHealthSnapshot(1, 1, 0);
  assert.equal(getConsecutiveErrorUnits(), 2);
  assert.equal(getHealthHistory().length, 2);

  resetProactiveHealing();

  assert.equal(getConsecutiveErrorUnits(), 0);
  assert.equal(getHealthHistory().length, 0);
});

test("resetProactiveHealing restarts level tracking from green", () => {
  const transitions: string[] = [];
  setLevelChangeCallback((from, to) => transitions.push(`${from}->${to}`));

  recordHealthSnapshot(1, 0, 0);
  assert.deepEqual(transitions, ["green->yellow"]);

  resetProactiveHealing();
  setLevelChangeCallback((from, to) => transitions.push(`${from}->${to}`));
  recordHealthSnapshot(1, 0, 0);

  assert.deepEqual(transitions, ["green->yellow", "green->yellow"]);
});
