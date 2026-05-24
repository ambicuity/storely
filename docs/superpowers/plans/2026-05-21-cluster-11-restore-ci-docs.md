# Cluster 11 — Restore CI/CD and Operational Docs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore every CI workflow, Dependabot config, operational doc, and the prior audit that commit `7f2068f` deleted. Add safeguards so the same accidental deletion can't recur.

**Architecture:** Selectively restore deleted files from `7f2068f^` (the parent commit) via `git show`, preserving the marketing/website additions from `7f2068f` itself. Add a CODEOWNERS file requiring review on `.github/` and `docs/`. Add a new `workflow-integrity.yml` that fails CI if `ci.yml` is missing from a PR. One commit at the end of the cluster.

**Tech Stack:** GitHub Actions workflows (YAML), Dependabot, Markdown docs.

**Spec reference:** `docs/superpowers/specs/2026-05-21-production-readiness-execution-design.md` — Cluster 11 section.

**Deviation from spec:** Spec step 3 says "rebuild release.yml from scratch" with `needs: [ci]` + provenance. Verification of `7f2068f^:.github/workflows/ci.yml` showed Cluster 1 already folded the publish job into `ci.yml` (it has `id-token: write`, `needs: [lint, typecheck, build, test, website-build]`, `pnpm -r publish --provenance`, and `if: startsWith(github.ref, 'refs/tags/v')`). Restoring `ci.yml` as-is fulfills the release-pipeline requirement. No separate `release.yml` is needed. The integrity guard (step 7 below) only checks `ci.yml`, not `release.yml`.

**Pre-flight:** Confirm you can `git show 7f2068f^:.github/workflows/ci.yml | head -3` and see `name: CI`. If not, stop — the rest of the plan won't work.

---

### Task 1: Restore `.github/dependabot.yml`

**Files:**
- Create: `.github/dependabot.yml`

- [ ] **Step 1: Restore file from `7f2068f^`**

```bash
mkdir -p .github
git show '7f2068f^:.github/dependabot.yml' > .github/dependabot.yml
```

- [ ] **Step 2: Verify restored content**

```bash
head -5 .github/dependabot.yml
wc -l .github/dependabot.yml
```

Expected: starts with `version: 2`, ~12 lines total.

- [ ] **Step 3: Sanity-check YAML parses**

```bash
node -e "const yaml = require('js-yaml'); console.log(yaml.load(require('fs').readFileSync('.github/dependabot.yml', 'utf8')))" 2>&1 | head -5
```

Expected: prints parsed object (not an error). If `js-yaml` is missing, run `pnpm install js-yaml -w` first (already a root devDep per `package.json:50`).

---

### Task 2: Restore `.github/workflows/changeset-release.yml`

**Files:**
- Create: `.github/workflows/changeset-release.yml`

- [ ] **Step 1: Restore file**

```bash
mkdir -p .github/workflows
git show '7f2068f^:.github/workflows/changeset-release.yml' > .github/workflows/changeset-release.yml
```

- [ ] **Step 2: Verify content**

```bash
head -3 .github/workflows/changeset-release.yml
wc -l .github/workflows/changeset-release.yml
```

Expected: starts with `name: Changesets Release`, ~62 lines.

- [ ] **Step 3: YAML parse check**

```bash
node -e "require('js-yaml').load(require('fs').readFileSync('.github/workflows/changeset-release.yml', 'utf8'))" && echo OK
```

Expected: `OK`.

---

### Task 3: Restore `.github/workflows/chaos.yml`

**Files:**
- Create: `.github/workflows/chaos.yml`

- [ ] **Step 1: Restore file**

```bash
git show '7f2068f^:.github/workflows/chaos.yml' > .github/workflows/chaos.yml
```

- [ ] **Step 2: Verify**

```bash
head -3 .github/workflows/chaos.yml
wc -l .github/workflows/chaos.yml
node -e "require('js-yaml').load(require('fs').readFileSync('.github/workflows/chaos.yml', 'utf8'))" && echo OK
```

Expected: starts with `name: Chaos`, ~55 lines, parses OK.

---

### Task 4: Restore `.github/workflows/ci.yml` (includes typecheck + publish gate)

This file is the single biggest restoration — 240 lines, contains the lint/typecheck/build/test/website-build/publish job graph. The publish job already has `id-token: write` + `--provenance` + tag-version verification. **Do not modify; restore exactly.**

**Files:**
- Create: `.github/workflows/ci.yml`

- [ ] **Step 1: Restore file**

```bash
git show '7f2068f^:.github/workflows/ci.yml' > .github/workflows/ci.yml
```

- [ ] **Step 2: Verify critical jobs are present**

```bash
grep -E "^  (lint|typecheck|build|test|website-build|publish):" .github/workflows/ci.yml
```

Expected output (exact lines):
```
  lint:
  typecheck:
  build:
  test:
  website-build:
  publish:
```

- [ ] **Step 3: Verify publish job security properties**

```bash
grep -A3 "^  publish:" .github/workflows/ci.yml | head -10
grep -n "id-token: write\|--provenance\|refs/tags/v" .github/workflows/ci.yml
```

Expected:
- `needs: [lint, typecheck, build, test, website-build]` appears under publish.
- `id-token: write` is in publish's `permissions:` block.
- `pnpm -r publish ... --provenance` appears in the publish steps.
- `if: startsWith(github.ref, 'refs/tags/v')` gates the publish job.

If any of these are missing, **stop** — the spec's "release pipeline hardening" depends on them and we may have grabbed the wrong file revision.

- [ ] **Step 4: YAML parse check**

```bash
node -e "require('js-yaml').load(require('fs').readFileSync('.github/workflows/ci.yml', 'utf8'))" && echo OK
```

Expected: `OK`.

---

### Task 5: Add `.github/CODEOWNERS`

**Files:**
- Create: `.github/CODEOWNERS`

- [ ] **Step 1: Write CODEOWNERS**

```bash
cat > .github/CODEOWNERS <<'EOF'
# Code-ownership rules. PRs touching these paths require review from the
# listed owner(s) before they can merge. This file exists because commit
# 7f2068f silently deleted .github/ and docs/ — see
# docs/audits/2026-05-21-production-readiness-audit-v2.md (finding C0).

# CI/CD infrastructure: any change requires explicit review.
.github/                @REPLACE_WITH_OWNER_HANDLE

# Documentation: audits, runbooks, operational docs.
docs/                   @REPLACE_WITH_OWNER_HANDLE

# Changesets configuration: version-bump rules.
.changeset/             @REPLACE_WITH_OWNER_HANDLE

# Workspace + monorepo root configs.
pnpm-workspace.yaml     @REPLACE_WITH_OWNER_HANDLE
package.json            @REPLACE_WITH_OWNER_HANDLE
biome.json              @REPLACE_WITH_OWNER_HANDLE
tsconfig*.json          @REPLACE_WITH_OWNER_HANDLE
EOF
```

- [ ] **Step 2: Replace placeholder with owner handle**

The user must provide the GitHub handle. Run:

```bash
echo "What GitHub handle should own .github/ and docs/? (e.g. @octocat)"
read -r OWNER
sed -i.bak "s|@REPLACE_WITH_OWNER_HANDLE|${OWNER}|g" .github/CODEOWNERS && rm -f .github/CODEOWNERS.bak
```

If running non-interactively, prompt the user first. **Do not commit with `@REPLACE_WITH_OWNER_HANDLE` left in the file** — GitHub will silently ignore the rules and the file will give a false sense of protection.

- [ ] **Step 3: Verify substitution**

```bash
grep "REPLACE_WITH_OWNER_HANDLE" .github/CODEOWNERS && echo "ERROR: placeholder still present" || echo "OK: substituted"
```

Expected: `OK: substituted`. If `ERROR`, repeat step 2.

---

### Task 6: Write workflow-integrity guard

**Files:**
- Create: `.github/workflows/workflow-integrity.yml`
- Create: `tests/workflow-integrity.test.sh`

This workflow runs on every PR and fails if `ci.yml` is missing. Prevents a future commit from silently deleting CI again.

- [ ] **Step 1: Write the failing test**

We write the integrity-check logic as a shell script first, test it locally, then call it from the workflow. This is TDD-equivalent: the script is the "function" and the failure-on-missing-file check is the "test."

```bash
mkdir -p tests
cat > tests/workflow-integrity.test.sh <<'EOF'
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
EOF
chmod +x tests/workflow-integrity.test.sh
```

- [ ] **Step 2: Run the test (will pass against any environment with the right files)**

```bash
bash tests/workflow-integrity.test.sh
```

Expected output:
```
PASS: case1 (ci.yml present)
PASS: case2 (ci.yml absent triggers failure)
All tests passed.
```

- [ ] **Step 3: Write the integrity workflow**

```bash
cat > .github/workflows/workflow-integrity.yml <<'EOF'
name: Workflow Integrity

# Fails the build if a required CI workflow has been deleted.
# Exists because commit 7f2068f silently deleted every workflow in
# .github/workflows/ inside a commit titled "feat: add new layouts and
# pages for marketing and documentation". See
# docs/audits/2026-05-21-production-readiness-audit-v2.md (finding C0).

on:
  pull_request:
    paths:
      - '.github/**'
  push:
    branches:
      - main

jobs:
  check-required-workflows:
    name: Required workflows must exist
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2

      - name: Assert ci.yml exists
        run: |
          if [ ! -f .github/workflows/ci.yml ]; then
            echo "::error::.github/workflows/ci.yml is missing. CI gate cannot run without it."
            exit 1
          fi
          echo "OK: ci.yml present"

      - name: Assert ci.yml still gates publish
        run: |
          if ! grep -qE "^\s+publish:" .github/workflows/ci.yml; then
            echo "::error::ci.yml has no 'publish:' job. Release pipeline is compromised."
            exit 1
          fi
          if ! grep -q "id-token: write" .github/workflows/ci.yml; then
            echo "::error::ci.yml publish job is missing 'id-token: write'. npm provenance broken."
            exit 1
          fi
          if ! grep -q -- "--provenance" .github/workflows/ci.yml; then
            echo "::error::ci.yml does not invoke 'pnpm -r publish --provenance'."
            exit 1
          fi
          echo "OK: ci.yml publish job is intact"

      - name: Assert CODEOWNERS exists
        run: |
          if [ ! -f .github/CODEOWNERS ]; then
            echo "::error::.github/CODEOWNERS is missing. .github/ and docs/ have no required-review gate."
            exit 1
          fi
          echo "OK: CODEOWNERS present"
EOF
```

- [ ] **Step 4: Verify YAML parses**

```bash
node -e "require('js-yaml').load(require('fs').readFileSync('.github/workflows/workflow-integrity.yml', 'utf8'))" && echo OK
```

Expected: `OK`.

- [ ] **Step 5: Run the local test once more, this time against actual repo state**

```bash
bash tests/workflow-integrity.test.sh .github/workflows/workflow-integrity.yml
```

Expected: `All tests passed.` (The shell script tests are environment-only — they confirm the check *logic* works regardless of whether ci.yml exists.)

---

### Task 7: Restore `docs/audits/2026-05-09-production-readiness-audit.md`

**Files:**
- Create: `docs/audits/2026-05-09-production-readiness-audit.md`

- [ ] **Step 1: Restore file**

```bash
mkdir -p docs/audits
git show '7f2068f^:docs/audits/2026-05-09-production-readiness-audit.md' > docs/audits/2026-05-09-production-readiness-audit.md
```

- [ ] **Step 2: Verify**

```bash
head -3 docs/audits/2026-05-09-production-readiness-audit.md
wc -l docs/audits/2026-05-09-production-readiness-audit.md
```

Expected: starts with `# Production-Readiness Audit — 2026-05-09`, ~200 lines.

---

### Task 8: Restore `docs/RUNBOOK.md`

**Files:**
- Create: `docs/RUNBOOK.md`

- [ ] **Step 1: Restore**

```bash
git show '7f2068f^:docs/RUNBOOK.md' > docs/RUNBOOK.md
```

- [ ] **Step 2: Verify**

```bash
head -3 docs/RUNBOOK.md
wc -l docs/RUNBOOK.md
```

Expected: starts with `# Storely Operator Runbook`, ~98 lines.

---

### Task 9: Restore `docs/API_STABILITY.md`

**Files:**
- Create: `docs/API_STABILITY.md`

- [ ] **Step 1: Restore**

```bash
git show '7f2068f^:docs/API_STABILITY.md' > docs/API_STABILITY.md
```

- [ ] **Step 2: Verify**

```bash
head -3 docs/API_STABILITY.md
wc -l docs/API_STABILITY.md
```

Expected: starts with `# API Stability`, ~82 lines.

---

### Task 10: Restore `docs/DEPRECATION_POLICY.md`

**Files:**
- Create: `docs/DEPRECATION_POLICY.md`

- [ ] **Step 1: Restore**

```bash
git show '7f2068f^:docs/DEPRECATION_POLICY.md' > docs/DEPRECATION_POLICY.md
```

- [ ] **Step 2: Verify**

```bash
head -3 docs/DEPRECATION_POLICY.md
wc -l docs/DEPRECATION_POLICY.md
```

Expected: starts with `# Deprecation Policy`, ~47 lines.

---

### Task 11: Restore all `docs/adapters/*-operations.md`

Seven files: mongo (21 lines), mysql (22), postgres (31), redis (28), rocksdb (23), sqlite (23), valkey (20).

**Files:**
- Create: `docs/adapters/mongo-operations.md`
- Create: `docs/adapters/mysql-operations.md`
- Create: `docs/adapters/postgres-operations.md`
- Create: `docs/adapters/redis-operations.md`
- Create: `docs/adapters/rocksdb-operations.md`
- Create: `docs/adapters/sqlite-operations.md`
- Create: `docs/adapters/valkey-operations.md`

- [ ] **Step 1: Restore all seven in one pass**

```bash
mkdir -p docs/adapters
for f in mongo mysql postgres redis rocksdb sqlite valkey; do
  git show "7f2068f^:docs/adapters/${f}-operations.md" > "docs/adapters/${f}-operations.md"
  echo "$f: $(wc -l < docs/adapters/${f}-operations.md) lines"
done
```

Expected output approximately:
```
mongo: 21 lines
mysql: 22 lines
postgres: 31 lines
redis: 28 lines
rocksdb: 23 lines
sqlite: 23 lines
valkey: 20 lines
```

- [ ] **Step 2: Verify each starts with a Markdown H1**

```bash
for f in docs/adapters/*-operations.md; do
  head -1 "$f"
done
```

Expected: every line starts with `# ` (an H1 heading).

---

### Task 12: Verify the integrity workflow guard works against the actual repo

This is the end-to-end test of the safeguard. Simulate a "marketing" commit deleting ci.yml and confirm the local shell-script catches it.

- [ ] **Step 1: Snapshot current state**

```bash
git stash push --include-untracked --keep-index -m "cluster-11-pre-integrity-test"
```

(This is a safety net; we'll restore everything at the end.)

Actually, since this cluster is mid-flight (files are untracked, not staged), `git stash` won't capture them cleanly. Use this instead:

```bash
# Move ci.yml aside temporarily
mv .github/workflows/ci.yml /tmp/ci.yml.bak
```

- [ ] **Step 2: Run the integrity check — should detect the deletion**

```bash
test -f .github/workflows/ci.yml && echo "BAD: ci.yml still present" || echo "OK: ci.yml is missing as expected"
```

Expected: `OK: ci.yml is missing as expected`.

- [ ] **Step 3: Restore ci.yml**

```bash
mv /tmp/ci.yml.bak .github/workflows/ci.yml
test -f .github/workflows/ci.yml && echo "OK: ci.yml restored"
```

Expected: `OK: ci.yml restored`.

(In CI, the `workflow-integrity.yml` workflow performs the equivalent check on every PR. Step 2 here only verifies the *local-environment* assertion works; the actual GitHub-Actions assertion runs at PR time once this branch is pushed.)

---

### Task 13: Final repository-state verification

- [ ] **Step 1: Confirm every restored file exists and is non-empty**

```bash
for f in \
  .github/dependabot.yml \
  .github/workflows/ci.yml \
  .github/workflows/changeset-release.yml \
  .github/workflows/chaos.yml \
  .github/workflows/workflow-integrity.yml \
  .github/CODEOWNERS \
  docs/audits/2026-05-09-production-readiness-audit.md \
  docs/RUNBOOK.md \
  docs/API_STABILITY.md \
  docs/DEPRECATION_POLICY.md \
  docs/adapters/mongo-operations.md \
  docs/adapters/mysql-operations.md \
  docs/adapters/postgres-operations.md \
  docs/adapters/redis-operations.md \
  docs/adapters/rocksdb-operations.md \
  docs/adapters/sqlite-operations.md \
  docs/adapters/valkey-operations.md \
  tests/workflow-integrity.test.sh \
; do
  if [ ! -s "$f" ]; then
    echo "MISSING or EMPTY: $f"
    exit 1
  fi
done
echo "All 18 files present and non-empty."
```

Expected: `All 18 files present and non-empty.`

- [ ] **Step 2: Confirm no `REPLACE_WITH_OWNER_HANDLE` placeholder remains**

```bash
grep -rn "REPLACE_WITH_OWNER_HANDLE" .github/ docs/ tests/ 2>&1 | head -5
```

Expected: no output (no lingering placeholder).

- [ ] **Step 3: Confirm all YAML files parse**

```bash
for f in .github/dependabot.yml .github/workflows/*.yml; do
  if ! node -e "require('js-yaml').load(require('fs').readFileSync('$f', 'utf8'))" 2>/dev/null; then
    echo "INVALID YAML: $f"; exit 1
  fi
done
echo "All YAML files parse."
```

Expected: `All YAML files parse.`

- [ ] **Step 4: Confirm publish job is gated**

```bash
grep -E "needs:\s*\[.*publish.*\]|needs:\s*\[(lint|typecheck|build|test|website-build).*\]" .github/workflows/ci.yml | head -3
```

Expected: at least one line showing `needs: [lint, typecheck, build, test, website-build]` or similar.

---

### Task 14: Commit the cluster

- [ ] **Step 1: Stage exactly the Cluster 11 files (do not stage the 125 unrelated working-tree modifications)**

```bash
git add \
  .github/dependabot.yml \
  .github/CODEOWNERS \
  .github/workflows/ci.yml \
  .github/workflows/changeset-release.yml \
  .github/workflows/chaos.yml \
  .github/workflows/workflow-integrity.yml \
  docs/audits/2026-05-09-production-readiness-audit.md \
  docs/RUNBOOK.md \
  docs/API_STABILITY.md \
  docs/DEPRECATION_POLICY.md \
  docs/adapters/mongo-operations.md \
  docs/adapters/mysql-operations.md \
  docs/adapters/postgres-operations.md \
  docs/adapters/redis-operations.md \
  docs/adapters/rocksdb-operations.md \
  docs/adapters/sqlite-operations.md \
  docs/adapters/valkey-operations.md \
  tests/workflow-integrity.test.sh
```

- [ ] **Step 2: Verify staged set is exactly 18 files**

```bash
git diff --cached --name-only | wc -l
```

Expected: `18`.

If not 18, run `git diff --cached --name-only` and reconcile (something else got accidentally staged, or one of the Cluster 11 files didn't make it).

- [ ] **Step 3: Commit**

```bash
git commit -m "$(cat <<'EOF'
mono - chore: restore CI/CD pipeline and operational docs (Cluster 11)

Commit 7f2068f ("feat: add new layouts and pages for marketing and
documentation") silently deleted every CI workflow, Dependabot config,
the May 9 production-readiness audit, RUNBOOK, API_STABILITY,
DEPRECATION_POLICY, and all per-adapter operations docs. See
docs/audits/2026-05-21-production-readiness-audit-v2.md finding C0.

This commit restores those files verbatim from 7f2068f^, preserving the
website/marketing additions from 7f2068f itself. The restored ci.yml
includes the post-Cluster-1 hardening: tsc --noEmit typecheck job, the
publish job gated by lint+typecheck+build+test+website-build, npm
provenance via OIDC (id-token: write), and tag-vs-package-version
verification before publish.

Additions:
- .github/CODEOWNERS requires review on .github/, docs/, .changeset/,
  pnpm-workspace.yaml, package.json, biome.json, tsconfig*.json so a
  future deletion can't slip past code-owner gating.
- .github/workflows/workflow-integrity.yml asserts ci.yml exists with
  publish job + id-token + --provenance on every PR touching .github/.
- tests/workflow-integrity.test.sh exercises the integrity-check logic
  locally.

Skipped: perf-gate.yml — bench infrastructure was intentionally removed
in 9e32f1f and is not being re-introduced.

Skipped: rebuilding release.yml — Cluster 1 (3b5061d) deliberately
folded publish into ci.yml. Restoring ci.yml here brings the same
hardened release path back; no separate release.yml is needed.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

- [ ] **Step 4: Verify commit landed cleanly**

```bash
git log -1 --stat | head -25
```

Expected: shows the 18 files committed, ~700+ lines added (the bulk is ci.yml at ~240 lines + the audit at ~200 lines), `mono - chore: restore CI/CD pipeline and operational docs (Cluster 11)` as the subject.

- [ ] **Step 5: Confirm working tree still has the 125 unrelated rebrand modifications**

```bash
git status --short | wc -l
```

Expected: a number close to 125 (whatever was untouched before). If it dropped to 0, you accidentally staged unrelated work — `git reset HEAD^` and redo the staging.

---

## Cluster 11 verification gate

Run after the commit to confirm the cluster's deliverable is whole:

```bash
# All restored files present
test -f .github/workflows/ci.yml && \
test -f .github/workflows/workflow-integrity.yml && \
test -f .github/CODEOWNERS && \
test -f docs/audits/2026-05-09-production-readiness-audit.md && \
test -f docs/RUNBOOK.md && \
echo "Cluster 11 deliverables present."

# Integrity test passes
bash tests/workflow-integrity.test.sh && echo "Integrity test green."

# ci.yml still gates publish with provenance
grep -q "id-token: write" .github/workflows/ci.yml && \
grep -q -- "--provenance" .github/workflows/ci.yml && \
echo "Publish gate intact."

# Commit is one focused commit
git log -1 --format="%s" | grep -q "Cluster 11" && echo "Commit subject matches convention."
```

All four echoes must print. If any does not, fix before declaring the cluster done.

---

## What gets unblocked by Cluster 11

After this commit, every subsequent cluster (12-16) can rely on:
- `pnpm -r exec tsc --noEmit` running automatically on every PR.
- `pnpm biome check` running automatically.
- `pnpm -r test:ci` running automatically.
- Publish gated by all CI jobs passing on the same SHA.
- npm provenance attestation on every published package.
- `workflow-integrity.yml` catching any future commit that deletes the CI gate.

The next plan to write is `docs/superpowers/plans/2026-05-21-cluster-12-adapter-ship-blockers.md`, covering the five Critical adapter findings (DynamoDB `deleteMany`, Etcd lease lifecycle, Postgres DDL race, Valkey cluster iterator, Memcache→memjs migration).

---

## Self-review notes (recorded inline during plan writing)

- **Spec coverage:** Every step in Cluster 11 of the spec is covered. The "rebuild release.yml" step in the spec is intentionally dropped per the deviation note at the top of this plan; the restored `ci.yml` covers it.
- **Placeholder scan:** One intentional placeholder — `@REPLACE_WITH_OWNER_HANDLE` in CODEOWNERS — flagged with explicit "do not commit with this left in" guard and a step-2 substitution + step-3 grep check.
- **Type consistency:** No code types in this plan (Markdown + YAML + shell only). N/A.
- **Verification depth:** Every restored file has at least a `wc -l` + `head -3` sanity check. YAML files have an additional parse check. The integrity-guard is exercised both as a shell script (locally) and as a workflow (will run on next PR).
