# Changelog

Personal fork of [open-gsd/gsd-pi](https://github.com/open-gsd/gsd-pi), detached at
upstream **v1.18.0**. Later changes are tracked in this repository's git history.

## [Unreleased]

### Added

- Bundled `herdr` extension: when GSD runs inside a [Herdr](https://github.com/herdrdev/herdr)
  pane it reports lifecycle state (working/idle/blocked), native session identity, and
  auto-mode context (milestone/slice/task + phase) as the pane title, and routes blocked
  notifications through Herdr. No-op outside Herdr. Opt out via the `herdr` preferences
  block or `gsd extensions disable herdr`.
- `/gsd doctor` check `artifact_phase_dir_split`: flags a milestone whose artifact rows are
  spread over two `.gsd/phases/NN-*` directories, a state that was previously invisible
  because every row path still pointed at a file that existed
  ([#2](https://github.com/eagle27272/gsd-pi/issues/2)).
- `.nvmrc` and `.node-version` at the repository root, both pinned to 24.20.0, so nvm,
  fnm, mise, and `actions/setup-node` all select the same runtime CI builds against.

### Changed

- **BREAKING — RTK shell-command compression is removed.** The `experimental.rtk` preference
  (and the `experimental` block, which held nothing else), the `GSD_RTK_DISABLED`,
  `GSD_RTK_PATH`, `GSD_RTK_REWRITE_TIMEOUT_MS`, and `GSD_SKIP_RTK_INSTALL` environment
  variables, the installer's `--skip-rtk` flag and RTK download, the dashboard's "rtk saved"
  line, and the `extract-zip` dependency only the RTK download used are gone. Commands run
  exactly as written; nothing rewrites them. A leftover `experimental:` block in a
  preferences file is now reported as an unknown key. A previously installed
  `~/.gsd/agent/bin/rtk` is no longer used and can be deleted.
- **BREAKING — the minimum supported Node.js version is now 24.20.0** (was 22.23.0).
  `engines.node` on the root package and on `@opengsd/contracts`, `@opengsd/mcp-server`,
  `@opengsd/rpc-client`, `@gsd/pi-agent-core`, and `@gsd/pi-ai` now declares `>=24.20.0`,
  and the loader, the npx installer preflight, and the `node:sqlite` provider gate reject
  anything older. Node 22 installs must upgrade before updating; `npm install -g
  @opengsd/gsd-pi` will refuse on an unsupported runtime rather than failing later.
- CI builds and tests on Node 24.20.0 instead of 22.23.0.

### Removed

- The obsolete migration surfaces, in four waves. Nothing imports markdown into the
  database any more, and nothing converts an old on-disk layout:
  - **Telemetry and alias shims** — the legacy telemetry counters and the in-process
    MCP tool aliases, along with the `GSD_ADVERTISE_TOOL_ALIASES` switch that
    registered them. The packaged `gsd-workflow` MCP server keeps its own
    `GSD_MCP_ADVERTISE_ALIASES` switch.
  - **`/gsd migrate`** — the `.planning/` → `.gsd/` import command. gsd-pi still
    observes `.planning/` edits as drift and still projects database state back to a
    recorded `.planning/` layout, but it cannot adopt one.
  - **The legacy-import kernel** (38 modules), the no-argument `/gsd recover`
    markdown-import form, and the `gsd headless recover` entrypoint. `/gsd recover
    <recoveryActionId>` — Task recovery resume — is unaffected. The canonical-JSON
    primitives the kernel owned now live in `canonical-json.ts`.
  - **Pathing and relocation** — `flat-phase-migration.ts`, `migrate-external.ts`
    (the in-repo `.gsd/` → `~/.gsd/projects/<hash>/` relocation), and `paths.ts`'s
    pre-flat-phase resolver branches. A real in-repo `.gsd/` directory is a supported
    layout and is no longer moved. In its place, `legacy-layout-guard.ts` refuses to
    start on a content-bearing `.gsd/milestones/<MID>/`; **v1.18.0 is the last
    release that can convert that layout to `.gsd/phases/`.**

### Fixed

- The verification gate no longer fails a check that correctly exits non-zero, such as a
  `grep -q token file` absence check where no match is the passing outcome (#333). A check can
  now declare the exit code it expects: append `# expect-exit: 1` to a task `verify` line, or set
  `expectedExitCode` on a `gsd_task_complete` `verificationEvidence` entry. The default stays 0,
  so an undeclared non-zero exit still fails. The evidence table gains an `expected_exit_code`
  column (schema v51). The gate's hint for a failed `grep`/`rg` now covers any bare search that
  exits 1, not only `-c`, and names both `! grep -q ...` and `# expect-exit: 1`; the planning and
  execution prompts say the same.
- The verification gate no longer fails clean Go repositories. A gate command of
  `golangci-lint run` is rewritten to `rtk golangci-lint run`, and RTK 0.33.1's
  golangci-lint handler appended its own `run` without noticing the caller had already
  passed one, so the binary ran as `golangci-lint run --out-format=json run`, where the
  second `run` parsed as a package path and exited 7. Four changes close it:
  - GSD now puts the RTK it actually selected first on `PATH`. It always prepended the
    managed directory, so a rewritten `rtk …` resolved to `~/.gsd/agent/bin/rtk` no
    matter which binary had been validated — GSD checked one RTK and ran another.
  - The pin moves to RTK 0.49.0, which preserves argv.
  - `validateRtkBinary` accepts the exit code 3 that RTK 0.4x returns from `rewrite`.
    Without it a fixed RTK was rejected as broken and 0.33.1 installed over it.
  - A managed binary older than the pin is replaced rather than kept forever, atomically
    and only after the replacement validates, falling back to the older binary when the
    upgrade cannot run.

  Gate failures, the evidence table, and `evidence.json` also name the rewritten command,
  so a corrupted rewrite is visible instead of being attributed to the project —
  previously the same command re-run by hand (unrewritten) passed
  ([#247](https://github.com/eagle27272/gsd-pi/issues/247)).
- Slice-parallel worktree setup no longer deletes outside the worktrees container. The
  `rmSync` that clears a stale slice worktree ran on a path built by interpolating the
  milestone and slice ids into a worktree name, with no containment check — a `../` in
  either id pointed it anywhere under the project's parent. `createWorktree`'s own name
  validation does run, but only after the delete. Both ids are now rejected up front if
  they carry a path separator or `..`, and the delete is gated on `isInsideWorktreesDir`,
  matching the five other destructive worktree sites
  ([#21](https://github.com/eagle27272/gsd-pi/issues/21)).
- A crafted `milestoneId` can no longer redirect workflow tool writes into another
  checkout. The MCP server joins the id onto the worktree container and lets the result
  *replace* the validated `projectDir`; the two `existsSync` gates blocked traversal to
  nonexistent paths but not to a live sibling repository, whose `.gsd/` would then receive
  every subsequent write. The id must now match the artifact-id alphabet, and the
  replacement path has to clear a realpath-based containment check against the project's
  own worktree containers rather than inheriting the project root's trust. The check is
  unconditional: `validateProjectDir` confines paths only when
  `GSD_WORKFLOW_PROJECT_ROOT` is set, which the standalone server often runs without, so
  on its own it would have left a symlinked container entry free to redirect writes. The
  no-milestone-id fallback that adopts a sole live worktree goes through the same gate
  ([#21](https://github.com/eagle27272/gsd-pi/issues/21)).
- Three task-scoped artifacts no longer collide between sibling slices that reuse a task
  id. In the flat-phase layout every slice in a milestone resolves to the same phase
  directory, so a listing of it mixes all of their files together. The reactive-execute
  verification gate counted any `T##-SUMMARY.md` in that directory and passed a slice on
  another slice's evidence; escalation and reopen-reason artifacts were written as bare
  `T##-ESCALATION.json` / `T##-REOPEN.json` and overwrote each other, so dispatch could
  inject the wrong diagnosis. The gate now filters the listing by slice, and both JSON
  artifacts are written slice-qualified (`S##-T##-…`). An artifact already on disk under
  the bare name keeps it, so nothing in flight is orphaned
  ([#5](https://github.com/eagle27272/gsd-pi/issues/5)).
- Renaming a milestone no longer splits its artifacts between two `phases/NN-slug/`
  directories. The on-disk rename used a project path reconstructed from the database path,
  which is wrong whenever `.gsd` is a symlink into the external state directory, so the
  directory never moved while the artifact rows were re-keyed to the new title's slug
  anyway. Artifact rows are now keyed to the phase directory that actually exists
  ([#2](https://github.com/eagle27272/gsd-pi/issues/2)).
- Unit tool surfaces advertised `gsd_capture_thought`, which only the `gsd-workflow` MCP
  server registers — on a native session the host registers `capture_thought`, so
  execute-task, execute-task-simple, and complete-slice each cost a failed call and a
  retry to record a memory. The advertised names are now resolved to the spelling the
  session's transport actually presents ([#28](https://github.com/eagle27272/gsd-pi/issues/28)).
