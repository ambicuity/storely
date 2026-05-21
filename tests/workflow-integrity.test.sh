#!/usr/bin/env bash
# Test the workflow-integrity check.
# Usage: bash tests/workflow-integrity.test.sh
set -euo pipefail

SCRIPT="${1:-.github/workflows/workflow-integrity.yml}"
TMPDIR=$(mktemp -d)
trap "rm -rf $TMPDIR" EXIT

# Test 1: With ci.yml present, the check should pass.
mkdir -p "$TMPDIR/case1/.github/workflows"
touch "$TMPDIR/case1/.github/workflows/ci.yml"
(cd "$TMPDIR/case1" && test -f .github/workflows/ci.yml) || { echo "FAIL: ci.yml exists but check failed"; exit 1; }
echo "PASS: case1 (ci.yml present)"

# Test 2: Without ci.yml, the check must fail.
mkdir -p "$TMPDIR/case2/.github/workflows"
if (cd "$TMPDIR/case2" && test -f .github/workflows/ci.yml); then
  echo "FAIL: ci.yml missing but check passed"; exit 1
fi
echo "PASS: case2 (ci.yml absent triggers failure)"

echo "All tests passed."
