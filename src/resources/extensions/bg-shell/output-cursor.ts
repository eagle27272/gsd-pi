import type { BgProcess } from "./types.js";

type OutputEntry = BgProcess["output"][number];

/**
 * Position in the all-time stream of output lines. Unlike `bg.output.length`,
 * it keeps growing after the buffer starts trimming old lines.
 */
export function outputCursor(bg: BgProcess): number {
	return bg.stdoutLineCount + bg.stderrLineCount;
}

export function outputSince(bg: BgProcess, cursor: number): OutputEntry[] {
	const trimmedCount = outputCursor(bg) - bg.output.length;
	return bg.output.slice(Math.max(0, cursor - trimmedCount));
}
