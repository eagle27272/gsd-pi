import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { atomicWriteSync } from "./atomic-write.js";
import {
  type ScopeClassificationResult,
} from "./milestone-scope-classifier.js";
import { clearParseCache } from "./files.js";
import { gsdRoot, clearPathCache } from "./paths.js";

export const PROJECT_RESEARCH_DIMENSIONS = ["STACK", "FEATURES", "ARCHITECTURE", "PITFALLS"] as const;
export const PROJECT_RESEARCH_BLOCKER = "PROJECT-RESEARCH-BLOCKER.md";
export const PROJECT_RESEARCH_INFLIGHT_MARKER = "research-project-inflight";

export type ProjectResearchDimension = typeof PROJECT_RESEARCH_DIMENSIONS[number];

export interface ProjectResearchStatus {
  complete: boolean;
  blocked: boolean;
  allDimensionBlockers: boolean;
  globalBlocker: boolean;
  missingDimensions: ProjectResearchDimension[];
  completedDimensions: ProjectResearchDimension[];
  blockerDimensions: ProjectResearchDimension[];
  hasRealResearch: boolean;
}

export interface ProjectResearchClassification extends ScopeClassificationResult {
  source: "project-research";
}

export type ProjectResearchFinalizeOutcome =
  | {
      kind: "completed";
      status: ProjectResearchStatus;
      written: string[];
    }
  | {
      kind: "partial-blockers";
      status: ProjectResearchStatus;
      written: string[];
    }
  | {
      kind: "global-blocker";
      status: ProjectResearchStatus;
      written: string[];
    };

function researchDir(basePath: string): string {
  return join(gsdRoot(basePath), "research");
}

function runtimeDir(basePath: string): string {
  return join(gsdRoot(basePath), "runtime");
}


function clearResearchCaches(): void {
  clearPathCache();
  clearParseCache();
}

function isProjectResearchDimensionSatisfied(dir: string, name: ProjectResearchDimension): boolean {
  return existsSync(join(dir, `${name}.md`)) || existsSync(join(dir, `${name}-BLOCKER.md`));
}

function writeIfMissing(path: string, content: string): boolean {
  if (existsSync(path)) return false;
  atomicWriteSync(path, content, "utf-8");
  return true;
}



export function getProjectResearchStatus(basePath: string): ProjectResearchStatus {
  const dir = researchDir(basePath);
  const globalBlocker = existsSync(join(dir, PROJECT_RESEARCH_BLOCKER));

  const completedDimensions: ProjectResearchDimension[] = [];
  const blockerDimensions: ProjectResearchDimension[] = [];
  const missingDimensions: ProjectResearchDimension[] = [];

  for (const name of PROJECT_RESEARCH_DIMENSIONS) {
    if (existsSync(join(dir, `${name}.md`))) completedDimensions.push(name);
    else if (existsSync(join(dir, `${name}-BLOCKER.md`))) blockerDimensions.push(name);
    else missingDimensions.push(name);
  }

  const allSatisfied = PROJECT_RESEARCH_DIMENSIONS.every((name) =>
    isProjectResearchDimensionSatisfied(dir, name),
  );
  const allDimensionBlockers =
    allSatisfied &&
    completedDimensions.length === 0 &&
    blockerDimensions.length === PROJECT_RESEARCH_DIMENSIONS.length;
  const blocked = globalBlocker || allDimensionBlockers;

  return {
    complete: allSatisfied && !blocked,
    blocked,
    allDimensionBlockers,
    globalBlocker,
    missingDimensions,
    completedDimensions,
    blockerDimensions,
    hasRealResearch: completedDimensions.length > 0,
  };
}

export function clearProjectResearchInflightMarker(basePath: string): void {
  const marker = join(runtimeDir(basePath), PROJECT_RESEARCH_INFLIGHT_MARKER);
  if (existsSync(marker)) unlinkSync(marker);
}

export function finalizeProjectResearchTimeout(
  basePath: string,
  reason: string,
): ProjectResearchFinalizeOutcome {
  const dir = researchDir(basePath);
  clearProjectResearchInflightMarker(basePath);

  const before = getProjectResearchStatus(basePath);
  const written: string[] = [];

  if (before.complete) {
    clearResearchCaches();
    return { kind: "completed", status: before, written };
  }
  if (before.blocked) {
    clearResearchCaches();
    return { kind: "global-blocker", status: before, written };
  }

  if (before.hasRealResearch) {
    for (const dimension of before.missingDimensions) {
      const blockerPath = join(dir, `${dimension}-BLOCKER.md`);
      if (writeIfMissing(blockerPath, [
        `# ${dimension} research blocker`,
        ``,
        `Auto-mode stopped project research before this dimension produced a durable artifact.`,
        ``,
        `**Reason**: ${reason}`,
        ``,
        `At least one other project research dimension completed, so this blocker satisfies the project research gate without rerunning every scout.`,
      ].join("\n"))) {
        written.push(blockerPath);
      }
    }
    clearResearchCaches();
    return {
      kind: "partial-blockers",
      status: getProjectResearchStatus(basePath),
      written,
    };
  }

  const blockerPath = join(dir, PROJECT_RESEARCH_BLOCKER);
  if (writeIfMissing(blockerPath, [
    `# Project research blocker`,
    ``,
    `Auto-mode stopped project research before any usable research dimension completed.`,
    ``,
    `**Reason**: ${reason}`,
    ``,
    `This fail-closed blocker prevents milestone planning from relying on missing project research.`,
  ].join("\n"))) {
    written.push(blockerPath);
  }
  clearResearchCaches();
  return {
    kind: "global-blocker",
    status: getProjectResearchStatus(basePath),
    written,
  };
}
