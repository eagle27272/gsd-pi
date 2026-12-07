#!/usr/bin/env bash
# gsd-pi — Require tests with source changes
# Copyright (c) 2026 Jeremy McSpadden <jeremy@fluxlabs.net>
#
# Fails CI if a PR changes source files but includes no test file changes.
# Exemptions: docs-only, CI/config, test-only, chore branches, and generated
# artifacts (*.generated.*) that are machine-regenerated.

set -euo pipefail

# --- resolve base ref ---
if [ -n "${PR_BASE_SHA:-}" ]; then
  BASE="$PR_BASE_SHA"
elif [ -n "${PUSH_BEFORE_SHA:-}" ]; then
  BASE="$PUSH_BEFORE_SHA"
else
  BASE="origin/main"
fi

FILES=$(git diff --name-only "$BASE" HEAD 2>/dev/null || git diff --name-only HEAD~1)

# --- exempt branch types that don't need tests ---
# In CI the checkout is a detached HEAD, so `rev-parse --abbrev-ref HEAD`
# returns "HEAD" and the exemption never fires. Prefer the PR head ref / the
# pushed branch ref that GitHub Actions exposes, and fall back to git locally.
if [ -n "${GITHUB_HEAD_REF:-}" ]; then
  BRANCH="$GITHUB_HEAD_REF"
elif [ -n "${GITHUB_REF_NAME:-}" ]; then
  BRANCH="$GITHUB_REF_NAME"
else
  BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
fi
# On a Mergify queue PR the head ref names neither the base nor the author's
# branch, so the exemption cannot be read from it. The queue PR title does name
# the source PR ("merge queue: checking #322 on main ..."); resolve that PR's
# head ref so a branch exempted on the PR stays exempted in the queue. Without
# this the queue PR fails a check the source PR passed and the car is ejected.
# Prints one head ref per PR being checked; fails when any cannot be resolved.
queue_source_refs() {
  local title="${PR_TITLE:-}" checking numbers number ref
  [[ "$title" == "merge queue: checking "* ]] || return 1
  [ -n "${GITHUB_REPOSITORY:-}" ] || return 1
  command -v gh >/dev/null 2>&1 || return 1

  checking="${title#merge queue: checking }"
  checking="${checking%% on *}"
  numbers=$(echo "$checking" | grep -oE '#[0-9]+' | tr -d '#') || return 1
  [ -n "$numbers" ] || return 1

  for number in $numbers; do
    ref=$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${number}" --jq .head.ref 2>/dev/null) || return 1
    [ -n "$ref" ] || return 1
    echo "$ref"
  done
}

if [[ "$BRANCH" == mergify/merge-queue/* ]] && QUEUE_REFS=$(queue_source_refs); then
  BRANCHES="$QUEUE_REFS"
else
  # Older Mergify named the queue branch mergify/merge-queue/<base>/<branch>-<sha>.
  BRANCHES="${BRANCH#mergify/merge-queue/*/}"
fi

BRANCH_EXEMPT=0
for ref in $BRANCHES; do
  if [[ "$ref" =~ ^(docs|chore|ci)/ ]]; then
    BRANCH_EXEMPT=1
  else
    BRANCH_EXEMPT=0
    break
  fi
done
if [ "$BRANCH_EXEMPT" = 1 ]; then
  FIRST_REF="${BRANCHES%%$'\n'*}"
  echo "✓ Branch type '${FIRST_REF%%/*}/' is exempt from test requirements"
  exit 0
fi

# --- classify changed files ---
# Source files: .ts/.mts/.mjs/.js in src/ or packages/, excluding tests, type
# declarations, and generated artifacts (machine-regenerated; bot PRs like
# model-catalog refresh never carry hand-written tests)
SRC_FILES=$(echo "$FILES" | grep -E '^(src|packages)/.*\.(ts|mts|mjs|js)$' \
  | grep -vE '\.(test|spec)\.' \
  | grep -vE '\.d\.ts$' \
  | grep -vE '\.generated\.' \
  | grep -vE '__tests__/' \
  | grep -vE '/tests/' \
  || true)

# Test files: anything with .test. or .spec. or inside __tests__/ or tests/
TEST_FILES=$(echo "$FILES" | grep -E '\.(test|spec)\.(ts|mts|mjs|js|cjs)$' || true)

# --- no source changes? nothing to enforce ---
if [ -z "$SRC_FILES" ]; then
  echo "✓ No source file changes detected — test requirement does not apply"
  exit 0
fi

# --- source changes exist — require test changes ---
SRC_COUNT=$(echo "$SRC_FILES" | wc -l | tr -d ' ')

if [ -z "$TEST_FILES" ]; then
  echo "──────────────────────────────────────────────────────"
  echo "✗ FAILED: Source files changed but no tests included"
  echo "──────────────────────────────────────────────────────"
  echo ""
  echo "Changed source files ($SRC_COUNT):"
  echo "$SRC_FILES" | sed 's/^/  /'
  echo ""
  echo "Per docs/dev/development.md:"
  echo "  • Bug fixes must include a regression test"
  echo "  • Features must include tests covering primary success + one failure path"
  echo "  • Behavior changes must update existing tests"
  echo ""
  echo "Add or update test files (*.test.ts) to proceed."
  exit 1
fi

TEST_COUNT=$(echo "$TEST_FILES" | wc -l | tr -d ' ')
echo "✓ Test requirement satisfied: $SRC_COUNT source file(s), $TEST_COUNT test file(s) changed"
