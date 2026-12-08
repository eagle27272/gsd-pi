// Project/App: gsd-pi
// File Purpose: Pull-request merge gate for milestones — publish the milestone branch, look up its PR, and fast-forward the integration branch once it merges.
//
// Used when `git.merge_via` is "pr". Unlike publication.ts, every failure here is
// reported to the caller as a typed result because the PR gates completion.

import { spawnSync } from "node:child_process";

import { gitNoPromptEnv } from "./git-constants.js";
import { gitSpawn } from "./git-exec.js";
import { gitRemoteExists } from "./publication.js";

export type PullRequestState = "OPEN" | "MERGED" | "CLOSED";

export interface MilestonePullRequest {
  url: string;
  state: PullRequestState;
}

export interface GhRunResult {
  ok: boolean;
  stdout: string;
  error?: string;
}

export type GhRunner = (cwd: string, args: readonly string[]) => GhRunResult;

export type MilestonePullRequestOutcome =
  | { kind: "open"; pr: MilestonePullRequest; created: boolean }
  | { kind: "merged"; pr: MilestonePullRequest }
  | { kind: "closed"; pr: MilestonePullRequest }
  | { kind: "error"; error: string };

export interface PublishMilestonePullRequestRequest {
  basePath: string;
  milestoneBranch: string;
  /** Branch the PR targets. */
  base: string;
  remote: string;
  title: string;
  body: string;
}

export type FastForwardResult =
  | { ok: true; updated: boolean }
  | { ok: false; error: string };

const GH_TIMEOUT_MS = 30_000;
const GIT_NETWORK_TIMEOUT_MS = 60_000;

export function getMergeVia(
  prefs: { git?: { merge_via?: "local" | "pr" } } | undefined | null,
): "local" | "pr" {
  return prefs?.git?.merge_via === "pr" ? "pr" : "local";
}

export const runGh: GhRunner = (cwd, args) => {
  const result = spawnSync("gh", args as string[], {
    cwd,
    encoding: "utf-8",
    timeout: GH_TIMEOUT_MS,
    env: gitNoPromptEnv(),
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      stdout: "",
      error: code === "ENOENT"
        ? "the gh CLI is not installed or not on PATH"
        : result.error.message,
    };
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    return { ok: false, stdout: result.stdout ?? "", error: detail || `gh exited with status ${result.status}` };
  }
  return { ok: true, stdout: result.stdout ?? "" };
};

const STATE_PRIORITY: Record<PullRequestState, number> = { OPEN: 3, MERGED: 2, CLOSED: 1 };

function isPullRequestState(value: unknown): value is PullRequestState {
  return value === "OPEN" || value === "MERGED" || value === "CLOSED";
}

/**
 * Find the PR for a milestone branch. A branch can have several PRs over its
 * life (closed, then reopened as a new one), so the open PR wins, then the
 * merged one, then the most recent closed one.
 */
export function findMilestonePullRequest(
  basePath: string,
  milestoneBranch: string,
  run: GhRunner = runGh,
): { ok: true; pr: MilestonePullRequest | null } | { ok: false; error: string } {
  const result = run(basePath, [
    "pr", "list",
    "--head", milestoneBranch,
    "--state", "all",
    "--json", "number,url,state",
    "--limit", "20",
  ]);
  if (!result.ok) return { ok: false, error: result.error ?? "gh pr list failed" };

  let rows: unknown;
  try {
    rows = JSON.parse(result.stdout || "[]");
  } catch {
    return { ok: false, error: "gh pr list returned output that is not valid JSON" };
  }
  if (!Array.isArray(rows)) return { ok: false, error: "gh pr list returned an unexpected shape" };

  let best: { pr: MilestonePullRequest; number: number } | null = null;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const { url, state, number } = row as Record<string, unknown>;
    if (typeof url !== "string" || !isPullRequestState(state)) continue;
    const n = typeof number === "number" ? number : 0;
    if (
      !best ||
      STATE_PRIORITY[state] > STATE_PRIORITY[best.pr.state] ||
      (STATE_PRIORITY[state] === STATE_PRIORITY[best.pr.state] && n > best.number)
    ) {
      best = { pr: { url, state }, number: n };
    }
  }
  return { ok: true, pr: best?.pr ?? null };
}

/**
 * Resolve where a milestone's PR stands, creating it when none exists yet.
 * Safe to call repeatedly: an existing PR is never duplicated and nothing is
 * pushed unless a PR has to be created.
 */
export function publishMilestonePullRequest(
  request: PublishMilestonePullRequestRequest,
  run: GhRunner = runGh,
): MilestonePullRequestOutcome {
  const { basePath, milestoneBranch, base, remote, title, body } = request;

  const existing = findMilestonePullRequest(basePath, milestoneBranch, run);
  if (!existing.ok) return { kind: "error", error: existing.error };
  if (existing.pr) {
    if (existing.pr.state === "OPEN") return { kind: "open", pr: existing.pr, created: false };
    if (existing.pr.state === "MERGED") return { kind: "merged", pr: existing.pr };
    return { kind: "closed", pr: existing.pr };
  }

  if (!gitRemoteExists(basePath, remote)) {
    return { kind: "error", error: `git remote "${remote}" is not configured` };
  }

  const push = gitSpawn(basePath, ["push", "--set-upstream", remote, milestoneBranch], {
    timeout: GIT_NETWORK_TIMEOUT_MS,
  });
  if (push.error || push.status !== 0) {
    const detail = (push.stderr || push.error?.message || "").trim();
    return { kind: "error", error: `git push ${remote} ${milestoneBranch} failed: ${detail || "unknown error"}` };
  }

  const created = run(basePath, [
    "pr", "create",
    "--title", title,
    "--body", body,
    "--head", milestoneBranch,
    "--base", base,
  ]);
  if (!created.ok) return { kind: "error", error: `gh pr create failed: ${created.error ?? "unknown error"}` };

  const url = created.stdout.trim().split("\n").pop()?.trim() ?? "";
  if (!url) return { kind: "error", error: "gh pr create returned no URL" };
  return { kind: "open", pr: { url, state: "OPEN" }, created: true };
}

function gitFailure(result: ReturnType<typeof gitSpawn>): string {
  return (result.stderr || result.error?.message || "").trim() || "unknown error";
}

/**
 * Bring the local integration branch up to its remote after a PR merged.
 * Never rewrites local history: a diverged branch or a dirty tree that
 * overlaps the incoming files is reported, not forced.
 */
export function fastForwardIntegrationBranch(
  basePath: string,
  remote: string,
  base: string,
): FastForwardResult {
  if (!gitRemoteExists(basePath, remote)) {
    return { ok: false, error: `git remote "${remote}" is not configured` };
  }

  const remoteRef = `refs/remotes/${remote}/${base}`;
  const fetch = gitSpawn(
    basePath,
    ["fetch", remote, `+refs/heads/${base}:${remoteRef}`],
    { timeout: GIT_NETWORK_TIMEOUT_MS },
  );
  if (fetch.error || fetch.status !== 0) {
    return { ok: false, error: `git fetch ${remote} ${base} failed: ${gitFailure(fetch)}` };
  }

  const localContainsRemote = gitSpawn(basePath, ["merge-base", "--is-ancestor", remoteRef, `refs/heads/${base}`]);
  if (localContainsRemote.status === 0) return { ok: true, updated: false };

  const remoteContainsLocal = gitSpawn(basePath, ["merge-base", "--is-ancestor", `refs/heads/${base}`, remoteRef]);
  if (remoteContainsLocal.status !== 0) {
    return {
      ok: false,
      error: `local ${base} has diverged from ${remote}/${base}; reconcile them manually, then run /gsd auto again`,
    };
  }

  const current = gitSpawn(basePath, ["symbolic-ref", "--quiet", "--short", "HEAD"]).stdout?.trim();
  const advance = current === base
    ? gitSpawn(basePath, ["merge", "--ff-only", remoteRef])
    : gitSpawn(basePath, ["fetch", remote, `${base}:${base}`], { timeout: GIT_NETWORK_TIMEOUT_MS });
  if (advance.error || advance.status !== 0) {
    return {
      ok: false,
      error: `could not fast-forward ${base} to ${remote}/${base}: ${gitFailure(advance)}. Run \`git pull --ff-only ${remote} ${base}\` in the project root, then run /gsd auto again`,
    };
  }
  return { ok: true, updated: true };
}
