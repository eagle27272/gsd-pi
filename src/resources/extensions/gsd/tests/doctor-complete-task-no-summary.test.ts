import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { _getAdapter, closeDatabase, openDatabase } from "../gsd-db.ts";
import { checkEngineHealth } from "../doctor-engine-checks.ts";
import type { DoctorIssue } from "../doctor-types.ts";

const tempDirs = new Set<string>();

afterEach(() => {
  closeDatabase();
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.clear();
});

function seedTask(status: string, summary: string): string {
  const dir = mkdtempSync(join(tmpdir(), "gsd-doctor-task-summary-"));
  tempDirs.add(dir);
  mkdirSync(join(dir, ".gsd"), { recursive: true });
  assert.equal(openDatabase(join(dir, ".gsd", "gsd.db")), true);
  const adapter = _getAdapter();
  assert.ok(adapter);
  adapter.exec(`
    INSERT INTO milestones (id, title, status, created_at)
    VALUES ('M001', 'Doctor', 'active', '2026-07-13T00:00:00.000Z');
    INSERT INTO slices (milestone_id, id, title, status, created_at)
    VALUES ('M001', 'S01', 'Summaries', 'active', '2026-07-13T00:00:00.000Z');
    INSERT INTO tasks (milestone_id, slice_id, id, title, status, full_summary_md)
    VALUES ('M001', 'S01', 'T01', 'Task', '${status}', '${summary}');
  `);
  return dir;
}

async function runDoctor(basePath: string): Promise<DoctorIssue[]> {
  const issues: DoctorIssue[] = [];
  await checkEngineHealth(basePath, issues, []);
  return issues;
}

test("doctor flags a task completed without a summary", async () => {
  const issues = await runDoctor(seedTask("complete", ""));

  const issue = issues.find((i) => i.code === "db_done_task_no_summary");
  assert.ok(issue, "a task with status 'complete' and no summary must be reported");
  assert.equal(issue.unitId, "M001/S01/T01");
});

test("doctor does not flag a completed task that has a summary", async () => {
  const issues = await runDoctor(seedTask("complete", "Did the thing."));

  assert.equal(issues.some((i) => i.code === "db_done_task_no_summary"), false);
});

test("doctor does not flag a pending task without a summary", async () => {
  const issues = await runDoctor(seedTask("pending", ""));

  assert.equal(issues.some((i) => i.code === "db_done_task_no_summary"), false);
});
