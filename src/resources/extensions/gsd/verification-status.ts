// Project/App: gsd-pi
// File Purpose: Live status-line progress for the verification gate.

import type { VerificationGateEvent } from "./verification-gate.js";

const STATUS_KEY = "gsd-verify";
const REFRESH_INTERVAL_MS = 1000;
const MAX_COMMAND_CHARS = 60;

interface StatusUi {
  setStatus?: (key: string, text: string | undefined) => void;
}

interface CheckState {
  index: number;
  total: number;
  command: string;
  targetId?: string;
}

function formatElapsed(elapsedMs: number): string {
  const totalSeconds = Math.floor(elapsedMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}m${seconds}s`;
}

function singleLineCommand(command: string): string {
  const collapsed = command.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_COMMAND_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_COMMAND_CHARS - 1)}…`;
}

export function formatVerificationStatusLine(state: CheckState, elapsedMs: number): string {
  const prefix = state.targetId ? `[${state.targetId}] ` : "";
  return `${prefix}Verification ${state.index + 1}/${state.total} · ${singleLineCommand(state.command)} · ${formatElapsed(elapsedMs)}`;
}

export function startVerificationStatus(ui: StatusUi | undefined): {
  onEvent: (event: VerificationGateEvent) => void;
  stop: () => void;
} {
  const setStatus = typeof ui?.setStatus === "function" ? ui.setStatus.bind(ui) : undefined;
  if (!setStatus) return { onEvent: () => {}, stop: () => {} };

  let stopped = false;
  let current: { state: CheckState; startedAt: number } | undefined;

  const render = () => {
    if (!current) return;
    setStatus(STATUS_KEY, formatVerificationStatusLine(current.state, Date.now() - current.startedAt));
  };

  const timer = setInterval(render, REFRESH_INTERVAL_MS);
  timer.unref();

  return {
    onEvent(event) {
      if (stopped || event.type !== "check-start") return;
      current = {
        state: { index: event.index, total: event.total, command: event.command, targetId: event.targetId },
        startedAt: Date.now(),
      };
      render();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      setStatus(STATUS_KEY, undefined);
    },
  };
}
