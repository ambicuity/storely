# Cluster 13 — Documentation and Wire-Format Drift Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Reconcile six pieces of documentation/configuration drift identified in `docs/audits/2026-05-21-production-readiness-audit-v2.md`. All text/config changes; no behavioral code changes.

**Architecture:** One commit; six sub-tasks. Mechanical edits backed by `git diff` / `grep` verification.

**Spec reference:** `docs/superpowers/specs/2026-05-21-production-readiness-execution-design.md` — Cluster 13 section.

**Pre-flight:** Cluster 12 commit `902352d` has landed.

---

### Task 1: DynamoDB README — drop the stale "6-hour default" TTL claim

**File:** `storage/dynamo/README.md` line 18.

- [ ] **Current text:**

```markdown
- TTL support via DynamoDB TTL indexes (6-hour default when no TTL is specified)
```

- [ ] **New text:**

```markdown
- TTL support via DynamoDB TTL indexes (no default; values persist until explicitly deleted or `defaultTtl` is configured on the adapter)
```

- [ ] **Verify with `grep`:**

```bash
grep -n "6-hour default" storage/dynamo/README.md
# Expected: no output (claim is gone)
grep -n "no default; values persist" storage/dynamo/README.md
# Expected: one line.
```

---

### Task 2: RocksDB — change `_iterationLimit` default from 100 to 0

The comment at the iterator code (`storage/rocksdb/src/index.ts` ~line 650) already says "iteration runs to completion" by default — but the actual default is `_iterationLimit = 100`, so the cap is always applied. Make the default match the comment.

**File:** `storage/rocksdb/src/index.ts` line 68.

- [ ] **Current code:**

```typescript
/**
 * The number of entries to fetch per iteration batch.
 * @default 100
 */
private _iterationLimit = 100;
```

- [ ] **New code:**

```typescript
/**
 * Hard cap on the number of entries yielded by `iterator()`. Default `0`
 * means unbounded: iteration runs until the underlying range is
 * exhausted. Set a positive integer to enforce a cap (useful for
 * paginated UIs where you only need the first N entries).
 * @default 0
 */
private _iterationLimit = 0;
```

- [ ] **Update the README** if it documents `iterationLimit`:

```bash
grep -n "iterationLimit" storage/rocksdb/README.md
```

If the README has a "Default: 100" claim or similar, change to "Default: 0 (unbounded). Set a positive integer to cap."

- [ ] **Type-check:**

```bash
pnpm --filter @ambicuity/rocksdb exec tsc --noEmit
```

Exit 0.

---

### Task 3: `.changeset/config.json` — replace `@ambicuity/ambicore` with `@ambicuity/storely`

**File:** `.changeset/config.json` line 8 (inside the `linked` array).

- [ ] **Current text** (line 8):

```json
"@ambicuity/ambicore",
```

- [ ] **New text:**

```json
"@ambicuity/storely",
```

- [ ] **Verify no other references remain:**

```bash
grep -rn "ambicore" .changeset/ 2>/dev/null
# Expected: no output.
```

- [ ] **Sanity-check JSON parses:**

```bash
node -e "JSON.parse(require('fs').readFileSync('.changeset/config.json', 'utf8'))" && echo OK
```

---

### Task 4: Run `pnpm version:sync` to bring `core/storely` from `1.0.0` up to `1.0.3`

The core package is at 1.0.0 while every other linked package is at 1.0.3. Changesets requires linked packages to agree; the next `changeset version` would fail or downgrade if not fixed.

- [ ] **Confirm the drift exists:**

```bash
grep -m1 '"version"' core/storely/package.json
grep -m1 '"version"' storage/dynamo/package.json
# core: 1.0.0,  dynamo: 1.0.3 -> mismatch confirmed.
```

- [ ] **Inspect the sync script's options:**

```bash
head -40 scripts/version-sync.ts
```

If a `--check` mode exists, run it first to see what the script would change:

```bash
pnpm tsx scripts/version-sync.ts --check 2>&1 | tail -20 || echo "no --check mode; full run only"
```

- [ ] **Run the sync:**

```bash
pnpm tsx scripts/version-sync.ts
```

The expected outcome is `core/storely/package.json` gets bumped to `1.0.3` (matching the linked majority). Confirm:

```bash
grep -m1 '"version"' core/storely/package.json
```

Must show `1.0.3`.

- [ ] **No downgrades anywhere:**

```bash
# Compare every package version against the prior HEAD.
for pkg in $(find . -name package.json -not -path '*/node_modules/*' -not -path '*/dist/*' | sort); do
    OLD=$(git show "HEAD:$pkg" 2>/dev/null | grep -m1 '"version"' | sed -E 's/.*"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/')
    NEW=$(grep -m1 '"version"' "$pkg" | sed -E 's/.*"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/')
    if [ -n "$OLD" ] && [ -n "$NEW" ] && [ "$OLD" != "$NEW" ]; then
        echo "$pkg : $OLD -> $NEW"
    fi
done
```

Manually verify every line is an upgrade (or unchanged), not a downgrade. If a downgrade appears, STOP and report.

---

### Task 5: Restore truncated `CHANGELOG.md` entries

The v2 audit (finding I7) reports that `7f2068f` removed 83 lines from `CHANGELOG.md`. Compare current vs `7f2068f^`:

- [ ] **Diff the changelog at `7f2068f^` against now:**

```bash
diff <(git show 7f2068f^:CHANGELOG.md) CHANGELOG.md | head -100
```

If sections were dropped (look for `Cluster 1`, `Cluster 2`, ... entries that no longer appear in current text), restore them. If the diff is short or shows only ordering / unrelated reformatting, leave the file alone and report.

- [ ] **Pragmatic approach:** if the prior changelog described Clusters 1-10 work and the current one doesn't, recover the dropped section verbatim:

```bash
git show 7f2068f^:CHANGELOG.md > /tmp/old-changelog.md
# Eyeball /tmp/old-changelog.md and CHANGELOG.md side by side.
diff -u CHANGELOG.md /tmp/old-changelog.md | head -120
```

Pull the dropped entries back into the current `CHANGELOG.md` in the right position (chronologically, under their version heading). Do NOT re-add entries that are genuinely obsolete (e.g. entries referring to bench infrastructure that was removed in `9e32f1f` — those should stay gone).

- [ ] **Add a new "Unreleased" section** at the top, between the intro and the `1.0.0` heading:

```markdown
## [Unreleased]

### Production-readiness work (Clusters 11-16)

- **Cluster 11:** Restored CI/CD pipeline (`.github/workflows/ci.yml` with publish gate + npm provenance), Dependabot, `CODEOWNERS`, workflow-integrity guard, audit/runbook/policy docs that were deleted in `7f2068f`. See `docs/audits/2026-05-21-production-readiness-audit-v2.md` finding C0.
- **Cluster 12:** Fixed five Critical adapter findings: DynamoDB `deleteMany` regression (chunked `BatchWriteItem` + exponential-backoff retry); Etcd lease bucket cap + 5% reuse window; Postgres concurrent-DDL advisory lock + fatal-error classification; Valkey cluster-mode iterator/clear guards; Memcache→memjs driver migration.
- **Cluster 13:** README/wire-format drift cleanup (this entry).
```

(Clusters 14-16 entries will be appended by their respective commits.)

- [ ] **Verify**:

```bash
head -25 CHANGELOG.md
grep -c "Cluster" CHANGELOG.md
# Expected: at least 3 hits (Clusters 11, 12, 13).
```

---

### Task 6: Encryption README wire-format — document `STv0` magic prefix

Both encryption packages emit ciphertext with a 4-byte `STv0` magic prefix (added in Cluster 6). Both READMEs document the wire format without the prefix.

**Files:**
- `encryption/encrypt-node/README.md` (Cross-Compatibility section around line 56-62)
- `encryption/encrypt-web/README.md` (similar section)

- [ ] **Replace the wire-format paragraph in each** with:

```markdown
## Cross-Compatibility

Data encrypted with `@ambicuity/encrypt-node` using AES-GCM or AES-CBC can be decrypted by `@ambicuity/encrypt-web` (and vice versa) when using the same key and algorithm. Both packages use the same wire format:

- **AES-GCM (v0)**: `base64([STv0 (4 bytes) || IV (12 bytes) || AuthTag (16 bytes) || Ciphertext])`
- **AES-CBC (v0)**: `base64([STv0 (4 bytes) || IV (16 bytes) || Ciphertext])`
- **Legacy ciphertext** (written by versions before Cluster 6): `base64([IV || (AuthTag) || Ciphertext])` — auto-detected on decrypt by the absence of the `STv0` magic prefix.

The `STv0` prefix (`0x53 0x54 0x76 0x30` — ASCII "STv0") versions the wire format so future rotations or AEAD changes can ship without breaking existing data.
```

- [ ] **Verify both:**

```bash
grep -n "STv0" encryption/encrypt-node/README.md
grep -n "STv0" encryption/encrypt-web/README.md
# Expected: hits in both (at least one each).
grep -c "Legacy ciphertext" encryption/encrypt-node/README.md encryption/encrypt-web/README.md
# Expected: 1 each.
```

---

### Task 7: Verify + commit

- [ ] **Type-check the packages whose source changed (only RocksDB this cluster):**

```bash
pnpm --filter @ambicuity/rocksdb exec tsc --noEmit
```

Exit 0.

- [ ] **Lint:**

```bash
pnpm biome check storage/rocksdb storage/dynamo encryption/encrypt-node encryption/encrypt-web
```

Exit 0. Auto-fix with `--write` if needed.

- [ ] **Stage the exact set:**

```bash
git add \
    storage/dynamo/README.md \
    storage/rocksdb/src/index.ts \
    storage/rocksdb/README.md \
    .changeset/config.json \
    core/storely/package.json \
    CHANGELOG.md \
    encryption/encrypt-node/README.md \
    encryption/encrypt-web/README.md
```

(If `version:sync` updated additional package.json files, add them too — confirm with `git diff --name-only | grep package.json`.)

- [ ] **Confirm staged file list looks right:**

```bash
git diff --cached --name-only
```

- [ ] **Commit:**

```bash
git commit -m "$(cat <<'EOF'
mono - docs: README/wire-format/version drift cleanup (Cluster 13)

Closes Cluster 13 of the 2026-05-21 production-readiness work. All
changes are documentation, configuration, or version-sync — no
behavioral code changes.

- DynamoDB README no longer claims a "6-hour default" TTL. Cluster 2
  removed that default; README finally catches up.
- RocksDB `_iterationLimit` default changed from 100 to 0, matching the
  iterator comment that documented "iteration runs to completion" by
  default. A positive integer still enforces a cap (paginated UIs).
- .changeset/config.json swapped the stale "@ambicuity/ambicore"
  reference for "@ambicuity/storely" so Changesets recognizes the core
  package as a linked member.
- pnpm version:sync ran: core/storely 1.0.0 -> 1.0.3, matching every
  other linked package. The next `changeset version` will no longer
  downgrade-or-fail.
- CHANGELOG.md restored entries that 7f2068f truncated and added an
  Unreleased section documenting Clusters 11-13.
- Encryption READMEs (both encrypt-node and encrypt-web) document the
  STv0 4-byte magic prefix that Cluster 6 added to ciphertext envelopes;
  the legacy (pre-STv0) format is also described for cross-version
  compatibility.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

- [ ] **Verify:**

```bash
git log -1 --stat | head -20
```

Subject matches `mono - docs: README/wire-format/version drift cleanup (Cluster 13)`.

---

## Constraints

- This is documentation/config only. No behavioral source changes EXCEPT the RocksDB default flip (single field).
- Do not touch other adapters' READMEs in this commit.
- Do not bump versions manually — let `version:sync` do it.
- No `--no-verify`.

## Status protocol

DONE / DONE_WITH_CONCERNS / NEEDS_CONTEXT / BLOCKED.
