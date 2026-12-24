// Project/App: gsd-pi
// File Purpose: Compact connected status message formatting for GSD TUI notifications.

import { stripVTControlCharacters } from "node:util";

import type { VerificationCheck, VerificationResult } from "./types.js";
import { isCheckPassing } from "./verification-gate.js";

const STATUS_INDENT = "    ";
const STATUS_RULE = "────────────────────────────────────────";
const ANSI_RESET = "\x1b[0m";
const ANSI_DIM = "\x1b[2m";
const ANSI_BOLD = "\x1b[1m";
const ANSI_GREEN = "\x1b[32m";
const ANSI_RED = "\x1b[31m";
const ANSI_BLUE = "\x1b[34m";
const ANSI_CYAN = "\x1b[36m";

function color(text: string, code: string): string {
  return `${code}${text}${ANSI_RESET}`;
}

function titleColor(title: string): string {
  if (title.includes("✕") || title.toLowerCase().includes("failed")) return ANSI_RED;
  if (title.includes("✓")) return ANSI_GREEN;
  return ANSI_BLUE;
}

export function formatPostUnitStatusCard(title: string, detail?: string): string {
  const cleanTitle = title.trim();
  const cleanDetail = detail?.trim();
  const lines = [`${STATUS_INDENT}${color("╭─", ANSI_BLUE)} ${color(cleanTitle, `${titleColor(cleanTitle)}${ANSI_BOLD}`)}`];
  if (cleanDetail) {
    for (const detailLine of cleanDetail.split("\n")) {
      lines.push(`${STATUS_INDENT}   ${color(detailLine, ANSI_CYAN)}`);
    }
  }
  lines.push(`${STATUS_INDENT}${color(`╰${STATUS_RULE}`, ANSI_BLUE)}`);
  return lines.join("\n");
}

export function formatConnectedStepStack(
  statusTitle: string,
  completedLabel: string,
): string {
  const statusColor = titleColor(statusTitle);
  return [
    `${STATUS_INDENT}${color("╭─", ANSI_BLUE)} ${color(statusTitle, `${statusColor}${ANSI_BOLD}`)}`,
    `${STATUS_INDENT}   ${color("Completed:", ANSI_DIM)} ${color(completedLabel, ANSI_CYAN)}`,
    `${STATUS_INDENT}${color(`╰${STATUS_RULE}`, ANSI_BLUE)}`,
  ].join("\n");
}

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const COMMAND_MAX_CHARS = 80;
const TAIL_INDENT = "    ";

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const kept = Array.from(text).slice(0, maxChars - 1).join("");
  return `${kept}…`;
}

function stripControlChars(text: string): string {
  return stripVTControlCharacters(text).replace(CONTROL_CHARS_RE, "");
}

export function tailOutput(text: string, maxLines = 8, maxLineChars = 200): string[] {
  const lines = stripVTControlCharacters(text)
    .replace(/\t/g, " ")
    .split("\n")
    .map((line) => {
      const visible = line.replace(/\r+$/, "");
      return stripControlChars(visible.slice(visible.lastIndexOf("\r") + 1)).trimEnd();
    });
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-maxLines).map((line) => truncate(line, maxLineChars));
}

export function singleLineText(text: string, maxChars = COMMAND_MAX_CHARS): string {
  return truncate(stripControlChars(text.replace(/\s+/g, " ")).trim(), maxChars);
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatCheckLines(check: VerificationCheck, timeoutMs: number): string[] {
  const passing = isCheckPassing(check);
  const duration = formatSeconds(check.durationMs);
  const details = [passing ? duration : `exit ${check.exitCode} · ${duration}`];
  if (check.failureClass === "timeout") details.push(`timed out after ${timeoutMs}ms`);
  if (check.expectedExitCode) details.push(`expected exit ${check.expectedExitCode}`);
  if (check.rewrittenCommand) details.push(`rewritten → ${singleLineText(check.rewrittenCommand)}`);

  const lines = [`${passing ? "✓" : "✕"} ${singleLineText(check.command)}  ${details.join(" · ")}`];
  if (!passing) {
    const stderrTail = tailOutput(check.stderr);
    const tail = stderrTail.length > 0 ? stderrTail : tailOutput(check.stdout);
    for (const line of tail) lines.push(`${TAIL_INDENT}${line}`);
  }
  return lines;
}

export function formatVerificationGateCard(
  result: VerificationResult,
  opts: { timeoutMs: number },
): string {
  const total = result.checks.length;
  const failedCount = result.checks.filter((check) => !isCheckPassing(check)).length;
  const passedCount = total - failedCount;
  const title = failedCount > 0
    ? `✕ Verification Gate — ${failedCount} of ${total} failed`
    : result.passed
      ? `✓ Verification Gate — ${passedCount}/${total} checks passed`
      : `✕ Verification Gate — ${passedCount}/${total} checks passed, verdict failed`;
  const rows = result.checks.flatMap((check) => formatCheckLines(check, opts.timeoutMs));
  const blockingErrors = (result.runtimeErrors ?? []).filter((error) => error.blocking);
  const reasons = blockingErrors.map((error) => `runtime error: ${singleLineText(error.message)}`);
  if (!result.passed && failedCount === 0 && reasons.length === 0) {
    reasons.push("reason: verdict did not pass; see the retry or pause message");
  }
  const source = `source: ${result.discoverySource} · timeout ${opts.timeoutMs / 1000}s`;
  return formatPostUnitStatusCard(title, [...rows, ...reasons, source].join("\n"));
}
