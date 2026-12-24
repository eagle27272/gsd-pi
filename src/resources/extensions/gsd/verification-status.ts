// Project/App: gsd-pi
// File Purpose: Live status-line progress for the verification gate.

import { singleLineText } from "./auto-status-message.js";
import type { VerificationGateEvent } from "./verification-gate.js";
import { logWarning } from "./workflow-logger.js";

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

export function formatVerificationStatusLine(state: CheckState, elapsedMs: number): string {
  const prefix = state.targetId ? `[${state.targetId}] ` : "";
  return `${prefix}Verification ${state.index + 1}/${state.total} · ${singleLineText(state.command, MAX_COMMAND_CHARS)} · ${formatElapsed(elapsedMs)}`;
}

export function startVerificationStatus(ui: StatusUi | undefined): {
  onEvent: (event: VerificationGateEvent) => void;
  stop: () => void;
} {
  const uiSetStatus = typeof ui?.setStatus === "function" ? ui.setStatus.bind(ui) : undefined;
  if (!uiSetStatus) return { onEvent: () => {}, stop: () => {} };

  let stopped = false;
  let reportedThrow = false;
  let current: { state: CheckState; startedAt: number } | undefined;

  // A throw inside the interval would be an uncaught exception that ends the
  // process, and a throw from stop() would replace the gate result.
  const setStatus = (text: string | undefined) => {
    try {
      uiSetStatus(STATUS_KEY, text);
    } catch (error) {
      if (reportedThrow) return;
      reportedThrow = true;
      const message = error instanceof Error ? error.message : String(error);
      logWarning("engine", `verification-status: setStatus threw: ${message}`);
    }
  };

  const render = () => {
    if (!current) return;
    setStatus(formatVerificationStatusLine(current.state, Date.now() - current.startedAt));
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
      setStatus(undefined);
    },
  };
}
