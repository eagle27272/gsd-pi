// GSD Extension — Layer 2 Event Emitter Bridge
//
// Holds a module-scoped reference to the ExtensionAPI so deeply-nested code
// (auto-loop, git-service callers, verification, budget) can emit Layer 2
// events without having to thread `pi` through every function signature.
//
// Set once from `registerGsdExtension`. All emitters are best-effort — a
// missing `pi` (e.g. in standalone unit tests) silently becomes a no-op.

import type { ExtensionAPI } from "@gsd/pi-coding-agent";
import type {
  BeforeCommitEventResult,
  BudgetThresholdEventResult,
  VerifyFailure,
} from "@gsd/pi-coding-agent";

let _pi: ExtensionAPI | undefined;

export function setHookEmitter(pi: ExtensionAPI): void {
  _pi = pi;
}

// ─── Notification ──────────────────────────────────────────────────────────

export async function emitNotification(
  kind: "blocked" | "input_needed" | "milestone_ready" | "idle" | "error",
  message: string,
  details?: Record<string, unknown>,
): Promise<void> {
  if (!_pi) return;
  await _pi.emitExtensionEvent({ type: "notification", kind, message, details });
}

// ─── Git Lifecycle ─────────────────────────────────────────────────────────

export async function emitBeforeCommit(args: {
  message: string;
  files: string[];
  cwd: string;
  author?: string;
}): Promise<BeforeCommitEventResult | undefined> {
  if (!_pi) return undefined;
  return (await _pi.emitExtensionEvent({
    type: "before_commit",
    ...args,
  })) as BeforeCommitEventResult | undefined;
}

// ─── Verification ──────────────────────────────────────────────────────────

export async function emitVerifyResult(args: {
  passed: boolean;
  failures: VerifyFailure[];
  unitType?: string;
  unitId?: string;
  cwd: string;
}): Promise<void> {
  if (!_pi) return;
  await _pi.emitExtensionEvent({ type: "verify_result", ...args });
}

// ─── Budget ────────────────────────────────────────────────────────────────

export async function emitBudgetThreshold(args: {
  fraction: number;
  spent: number;
  limit: number;
}): Promise<BudgetThresholdEventResult | undefined> {
  if (!_pi) return undefined;
  return (await _pi.emitExtensionEvent({
    type: "budget_threshold",
    fraction: args.fraction,
    spent: args.spent,
    limit: args.limit,
    currency: "USD",
  })) as BudgetThresholdEventResult | undefined;
}

// ─── Orchestrator Boundaries ───────────────────────────────────────────────

