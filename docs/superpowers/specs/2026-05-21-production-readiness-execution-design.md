# Production-Readiness Execution — Design Spec

**Date:** 2026-05-21
**Branch:** `benchmark-supremacy`
**Supersedes:** This spec is the execution counterpart to `docs/audits/2026-05-21-production-readiness-audit-v2.md`. The audit identifies the findings; this spec sequences the fixes.

## Context

The Storely monorepo had a May 9, 2026 production-readiness audit that surfaced 13 critical + ~30 important + ~20 minor findings. Ten remediation clusters (Clusters 1-10) landed between May 9 and May 13. A May 21 follow-up audit verified those fixes and surfaced a regression: commit `7f2068f` ("feat: add new layouts and pages for marketing and documentation") silently deleted **all** CI/CD workflows, Dependabot config, the prior audit, all operational runbooks, deprecation policy, API stability doc, and 13 design/plan documents. Additionally, four adapter ship-blockers were either regressed or never closed (DynamoDB `deleteMany`, Etcd lease leak, Postgres DDL race, Valkey cluster iterator), and the Memcache adapter still depends on a 2013-vintage unmaintained driver.

The owner has decided to execute the full audit remediation — all 5 critical + 14 important + 19 minor findings — before the 1.0 GA tag. This spec lays out the work in six sequenced clusters (numbered 11-16 to continue the established cadence). Each cluster lands as one commit on `benchmark-supremacy`. Total estimated effort: ~3 working days.

## Definition of "production-ready 1.0"

After Cluster 16 ships and the end-to-end verification gate passes:

- No known data loss, deadlock, or silent-correctness bugs in any adapter.
- Automated CI gate (lint, type-check, test, build) is required for every PR.
- Release pipeline uses npm provenance + OIDC.
- No deprecated/unmaintained runtime dependencies on the publish surface.
- Documentation matches code (READMEs, JSDoc, wire formats, unit semantics).
- Single consistent `engines.node` floor (`>=20`) across all packages.
- Experimental adapters are clearly labeled at package-manifest level (not just README).

Out of scope: scale/perf benchmarking, observability framework redesign, threat modeling beyond what the encryption layer already supports.

## Design choices (user-confirmed)

| Decision | Chosen path |
|---|---|
| Memcache C5 | **Full migration to `memjs`.** Replace `memcache@^1.4.0`. Remove the `pnpm-workspace.yaml` exemption. |
| MySQL `intervalExpiration` units | **Rename to `intervalExpirationSeconds`.** Accept old name with deprecation warning for one minor cycle. |
| Valkey cluster iterator | **Throw by default; opt-out flag.** `StorelyClusterIteratorError` unless `options.allowPartialClusterScan: true`. |
| Branch / commit cadence | Stay on `benchmark-supremacy`. One commit per cluster (matches Cluster 1-10 pattern). |
| Fix-depth | All three severity tiers (Critical + Important + Minor). |

## Cluster sequence

### Cluster 11 — Restore CI/CD and operational docs

**Goal:** Restore everything `7f2068f` deleted from `.github/` and `docs/`, plus the prior audit. Add safeguards so the same accidental deletion can't recur.

**Changes:**
1. Selectively revert `7f2068f` for these paths:
   - `.github/dependabot.yml`
   - `.github/workflows/changeset-release.yml`
   - `.github/workflows/chaos.yml`
   - `.github/workflows/ci.yml`
   - `docs/audits/2026-05-09-production-readiness-audit.md`
   - `docs/API_STABILITY.md`
   - `docs/DEPRECATION_POLICY.md`
   - `docs/RUNBOOK.md`
   - `docs/adapters/mongo-operations.md`
   - `docs/adapters/mysql-operations.md`
   - `docs/adapters/postgres-operations.md`
   - `docs/adapters/redis-operations.md`
   - `docs/adapters/rocksdb-operations.md`
   - `docs/adapters/sqlite-operations.md`
   - `docs/adapters/valkey-operations.md`
   Preserve the website/marketing additions from the same commit. Use `git show 7f2068f:<path> > <path>` for each restored file to avoid touching unrelated changes.

2. **Do not restore** `.github/workflows/perf-gate.yml` — bench infrastructure was intentionally removed in `9e32f1f`. Delete from the restore list with a note in the commit body.

3. **Rebuild `release.yml`** (was deleted in Cluster 1 in favor of folding publish into `ci.yml`, which itself was deleted in `7f2068f`). New shape:
   - Trigger: `push` on `refs/tags/v*` only.
   - Job depends on the result of `ci.yml` for the same SHA (use `workflow_run` or call `ci.yml` as reusable workflow + verify success).
   - `permissions: { contents: read, id-token: write }`.
   - `pnpm -r publish --provenance --no-git-checks`.
   - Run `pnpm tsx scripts/version-sync.ts --check` as a pre-publish gate.

4. **Add `.github/CODEOWNERS`:**
   ```
   .github/      @<owner>
   docs/         @<owner>
   .changeset/   @<owner>
   ```
   Replace `<owner>` with the GitHub handle of whoever should be the gatekeeper.

5. **Add `.github/workflows/workflow-integrity.yml`:** runs on every PR, fails if `.github/workflows/ci.yml` or `.github/workflows/release.yml` is missing from the working tree. Prevents the next "marketing" commit from silently deleting CI.

6. **Update restored `ci.yml`** to add a `tsc --noEmit` job (gap from prior audit finding #58) and confirm Node-20 matrix.

**Verification:**
- `act -j ci -n` (or rely on PR check) to confirm the workflows parse.
- `git log --diff-filter=D --name-only -- .github/` returns nothing newer than `7f2068f`.

**Commit message:** `mono - chore: restore CI/CD pipeline and operational docs (Cluster 11)`

---

### Cluster 12 — Close the four adapter ship-blockers + Memcache migration

**Goal:** Fix the five Critical adapter findings (C1-C5) from the v2 audit. After this cluster, no adapter has known data-loss or deadlock paths.

**Sub-change 12a — DynamoDB `deleteMany` chunked BatchWriteItem**
- File: `storage/dynamo/src/index.ts:443-459` (deleteMany), `:275-295` (setMany UnprocessedItems retry).
- Replace `Promise.all(keys.map(k => this.delete(k)))` with the same chunking pattern as `setMany`: 25-item chunks, build `BatchWriteItem` with `DeleteRequest` per key. Retry `UnprocessedItems` with exponential backoff (100ms, 200ms, 400ms, 800ms — max 4 attempts) before marking the key `false`.
- Also fix the `setMany` UnprocessedItems path to retry with the same backoff schedule before falling back to `false`.
- New test in `storage/dynamo/test/test.ts`: delete 50 keys, assert all 50 return `true`. Test BatchWriteItem retry by mocking `UnprocessedItems` once.

**Sub-change 12b — Etcd lease bucket lifecycle**
- File: `storage/etcd/src/index.ts:52-53, 365-379, 535-554`.
- Lower the lease-reuse window from 50% to 5% of the lease lifetime. Add a `MAX_LEASE_BUCKETS = 64` constant; when adding a new bucket would exceed it, evict the oldest bucket (LRU using insertion-order Map iteration) and revoke its lease asynchronously.
- `disconnect()`: parallelize lease revocation with `Promise.allSettled(buckets.map(b => b.lease.revoke()))`. Catches and logs (don't throw) per-lease errors.
- New test: write 100 keys with 100 distinct TTLs; assert `_leaseBuckets.size <= 64`. Smoke test: read back the keys, assert TTL is within ±5% of requested.

**Sub-change 12c — Postgres concurrent DDL guard**
- File: `storage/postgres/src/index.ts:115-179`.
- Wrap the table+index DDL in `pg_advisory_lock(hashtext($1))` with lock key `'storely:' || schemaName || '.' || tableName`. Release with `pg_advisory_unlock(hashtext($1))` in a `finally`.
- In the catch block: classify error codes. `23505` (unique_violation) and `42P07` (duplicate_table) → emit and continue (expected races). Anything else → emit AND re-throw (don't silently proceed with broken schema).
- New test: spawn 10 concurrent `new StorelyPostgres()` instances against a fresh database; assert all succeed and the table+index exist exactly once.

**Sub-change 12d — Valkey cluster iterator guard**
- File: `storage/valkey/src/index.ts:606-625` (iterator), `:568-595` (clear), `src/types.ts` (add `allowPartialClusterScan?: boolean` to options).
- Detect cluster mode via `_client.isCluster` (iovalkey supports this). If `true` and `!options.allowPartialClusterScan`, throw `StorelyClusterIteratorError` ("Valkey adapter detected cluster mode; iterator/clear only see one shard. Set `allowPartialClusterScan: true` to opt into single-shard semantics, or use a non-cluster client.").
- Add `StorelyClusterIteratorError` to exports.
- New test (using mock isCluster): assert iterator throws by default in cluster mode; assert opt-out flag allows iteration to proceed.

**Sub-change 12e — Memcache migration from `memcache@1.x` to `memjs`**
- File: `storage/memcache/src/index.ts` (full rewrite of driver-touching surface), `storage/memcache/package.json` (deps), `pnpm-workspace.yaml:11` (remove exemption).
- Replace `memcache@^1.4.0` dependency with `memjs@^1.3.x` (verify current version on npm and pin appropriately).
- Rewrite using memjs's promise-returning API: `client.get(key)`, `client.set(key, val, {expires})`, `client.delete(key)`, `client.flush()`. Memjs supports multiple servers natively (`memjs.Client.create(serverString)`).
- Preserve `clear()` namespace safety: still require `destructive: true` if namespace is set.
- Preserve `commandTimeout` discipline: memjs supports `timeout` option on the client; fall back to `Promise.race` wrapper if not enough.
- Remove the `pnpm-workspace.yaml:11` `minimumReleaseAge` exemption (no longer needed).
- New test: full `core/test-suite/src/index.ts` run against memjs-backed adapter. Update README to remove "unmaintained" warnings (memjs IS maintained; pre-1.0 caveat still applies if memjs is still on 1.x).

**Verification:** `pnpm test:services:start && cd storage/dynamo && pnpm test:ci`, same for etcd/postgres/valkey/memcache. Then `pnpm -r --filter './storage/**' test:ci`.

**Commit message:** `mono - fix: adapter ship-blockers + memcache memjs migration (Cluster 12)`

---

### Cluster 13 — Documentation and wire-format drift

**Goal:** Reconcile docs that lag code, fix stale config references, restore truncated changelog.

**Changes:**
1. **DynamoDB README** (`storage/dynamo/README.md:18`) — replace "6-hour default when no TTL is specified" with "No default TTL. Configure via `defaultTtl` (milliseconds) if you want a baseline expiry."
2. **RocksDB `iterationLimit`** (`storage/rocksdb/src/index.ts:68,73,654`) — change default from `100` to `0` (matches the documented "unbounded by default" comment at line 73). Update JSDoc and README to clarify: `iterationLimit: 0` = unbounded; positive integer = hard cap.
3. **`.changeset/config.json:8`** — replace `"@ambicuity/ambicore"` with `"@ambicuity/storely"`.
4. **Run `pnpm tsx scripts/version-sync.ts`** to align `core/storely/package.json` from `1.0.0` to `1.0.3` (or to whatever the linked-package consensus is). Verify all 24 package.json `version` fields agree post-sync.
5. **Restore truncated `CHANGELOG.md` entries** — `git show 7f2068f^:CHANGELOG.md > /tmp/old-changelog.md` and merge back any entries documenting Clusters 1-10 that the marketing commit dropped. Add a new `## [Unreleased]` section to be populated as Clusters 11-16 land.
6. **Encryption wire-format docs** (`encryption/encrypt-node/README.md:58-61`, `encryption/encrypt-web/README.md:49-52`) — replace existing wire-format paragraph with:
   ```
   Wire format (v0): base64([STv0 (4 bytes) || IV || AuthTag (AEAD modes only) || Ciphertext])
   Legacy ciphertext (pre-STv0): base64([IV || Ciphertext]) — auto-detected by absence of magic prefix on decrypt.
   ```

**Verification:** `pnpm tsx scripts/version-sync.ts --check` exits 0. `grep -rn 'ambicore' .changeset/` returns nothing.

**Commit message:** `mono - docs: README/wire-format/version drift cleanup (Cluster 13)`

---

### Cluster 14 — Repo hygiene + config consistency + MySQL rename

**Goal:** Uniform tooling/config across all 24 packages. Includes the breaking-but-necessary MySQL option rename.

**Changes:**
1. **`biome.json:3-6`** — change to:
   ```json
   "vcs": { "enabled": true, "clientKind": "git", "useIgnoreFile": true }
   ```
2. **`engines.node` uniformity** — every `package.json` in the monorepo gets `"engines": { "node": ">=20" }`. Currently mixed (`>=18` in compress-brotli/keydb/valkey/rocksdb; missing in memcache/etcd/dynamo). Use a one-shot script:
   ```bash
   find . -name 'package.json' -not -path '*/node_modules/*' -not -path '*/dist/*' -exec node -e '...' {} \;
   ```
   Or hand-edit; all 24 packages are listed at root `pnpm-workspace.yaml`.
3. **Experimental keywords + runtime warning** — for `storage/{keydb,memcache,etcd,valkey,dynamo,rocksdb}/package.json`, add `"experimental"` to `keywords`. In each adapter's constructor, emit a one-time `console.warn` per process if `process.env.STORELY_SILENCE_EXPERIMENTAL` is not set. Use a module-level `Set<string>` to dedupe by adapter name.
4. **KeyDB `commandTimeout` docs** — add to `storage/keydb/README.md` options table and `StorelyKeyDBOptions` JSDoc in `storage/keydb/src/types.ts`.
5. **MySQL `intervalExpiration` rename** (`storage/mysql/src/index.ts`, `storage/mysql/src/types.ts`, `storage/mysql/README.md`):
   - Rename the property and TypeScript option to `intervalExpirationSeconds`.
   - In the constructor, accept the old `intervalExpiration` key: if present, emit `process.emitWarning("intervalExpiration is deprecated; use intervalExpirationSeconds", "DeprecationWarning")` and use it.
   - Update README example to `intervalExpirationSeconds: 60 // every 60 seconds`.

**Verification:** `pnpm biome check` lints all expected files. `node -e 'require("./pnpm-workspace.yaml")'` — sanity check workspace. New unit test for MySQL deprecation warning fires when old option name used.

**Commit message:** `mono - chore: config consistency + experimental markers + MySQL option rename (Cluster 14)`

---

### Cluster 15 — Encryption helpers + dependency follow-ups

**Goal:** Close the remaining encryption ergonomics gaps and the compression bomb-defense.

**Changes:**
1. **Encryption `reEncrypt` helper** (both `encryption/encrypt-node/src/index.ts` and `encryption/encrypt-web/src/index.ts`):
   ```typescript
   export function reEncrypt(oldKey, newKey, ciphertext, options?): Promise<string>
   ```
   Decrypts with `oldKey`, re-encrypts with `newKey` using the same algorithm. Single-call rotation primitive. Add JSDoc with a 5-line code example showing migration loop pattern.
2. **Encryption README key-rotation section** — both READMEs get a new `## Key rotation` section with a worked example using `reEncrypt` over a Storely iterator. Include a note about ciphertext format versions: `STv0` allows future rotation envelopes without breaking existing data.
3. **Compression `maxOutputSize` option** — all three compression adapters get an optional `maxOutputSize?: number` (bytes) constructor option. Default `undefined` (no limit, current behavior preserved). When set, decompress checks output length and throws `StorelyDecompressionLimitError` if exceeded. Document in each README under a new `## Decompression safety` section.
4. **Valkey README iovalkey caveat** — add a paragraph noting `iovalkey@0.3.x` is pre-1.0; pin tightly in your `package.json` overrides if your app needs guarantee against breaking changes.

**Verification:** New round-trip test for `reEncrypt`: encrypt with key A, reEncrypt to key B, decrypt with B, assert plaintext matches. New decompression-bomb test: feed a 10KB compressed payload that expands to 10MB, with `maxOutputSize: 100_000`, assert `StorelyDecompressionLimitError` thrown.

**Commit message:** `mono - feat: reEncrypt helper + maxOutputSize compression option (Cluster 15)`

---

### Cluster 16 — Core API doc gaps + 19 minor cleanups

**Goal:** Close every remaining Minor finding from the v2 audit. After this, no known nits remain.

**Changes:**
1. **Hook ordering JSDoc** (`core/storely/src/storely.ts:1265-1280`, `core/storely/src/types/storely.ts:55-65`) — add JSDoc explaining: hooks fire in registration order; primary hook before alias hooks; `throwOnHookError:false` does not skip subsequent hooks. Reference `addHook`/`hook` methods explicitly. (I12)
2. **Sanitize pattern-change semantics** (`core/storely/src/sanitize.ts:173-182`) — JSDoc on `updateOptions()` documents that existing keys keep their old sanitized form; new keys use new patterns. Recommend calling `storely.clear()` first if migration matters. (I13)
3. **`StorelyOptions` export** (`core/storely/src/index.ts:37-52`) — `export type { StorelyOptions } from "./types/storely"`. (M5)
4. **Stats live-Map hardening** (`core/storely/src/stats.ts:117-148`) — change `hitKeys`/`missKeys` getters to return a `new Map(internalMap)` snapshot by default. Add separate `liveHitKeys`/`liveMissKeys` getters for the original Maps with JSDoc warning. (M2)
5. **Remove `BridgeAdapter.clear()` dead branch** (`core/storely/src/adapters/bridge.ts:387-406`) — drop the `Array.isArray(entry) ? entry[0] : entry` ternary; iterator contract guarantees array. (M6)
6. **Mongo GridFS stream-error emit** (`storage/mongo/src/index.ts:354-364`) — change `stream.on('error', () => resolve(false))` to `stream.on('error', (err) => { this.emit('error', err); resolve(false); })`. (M7)
7. **Postgres `_poolConfig` setter validation** (`storage/postgres/src/index.ts:788-804`) — convert `_poolConfig` to a getter/setter pair; setter runs `validatePoolConfig`. (M8)
8. **DynamoDB namespace-prefix collision test** (`storage/dynamo/test/test.ts`) — add test: write `"ns:key"` and `"ns1:key"`; `clear("ns")` only deletes `"ns:key"`. (M9)
9. **KeyDB no-namespace filter doc** (`storage/keydb/src/index.ts:752-763`) — add JSDoc explaining the separator-based filter heuristic and its pathological-key limitation. (M10)
10. **`repository.directory` on all package.json** (M19) — every package gets:
    ```json
    "repository": { "type": "git", "url": "https://github.com/jaredwray/storely.git", "directory": "<relative-path>" }
    ```
11. **Etcd disconnect parallel revoke** (`storage/etcd/src/index.ts:535-554`) — already covered in Cluster 12 sub-change 12b. (M1)
12. **RocksDB temp-dir cleanup emits error** (`storage/rocksdb/src/index.ts:751-757`) — `catch (err) { this.emit('error', err); }`. (M3)
13. **KeyDB/Memcache timeout unref shutdown-race doc** (`storage/keydb/README.md`, `storage/memcache/README.md`) — short paragraph explaining unref'd timeouts are best-effort during shutdown. (M4)
14. **SQLite remove dead fallback** (`storage/sqlite/src/index.ts:663`) — drop `this._iterationLimit > 0 ? this._iterationLimit : 10`; setter already validates positive integer. (M14)
15. **Mongo README GridFS limitations section** (`storage/mongo/README.md`) — new section documenting: per-file 256-byte metadata, no pooling for bulk ops, not recommended for high-frequency KV. (M15)
16. **Consolidate LRU helper** (`core/storely/src/utils.ts` — add or update) — extract the `Map.keys().next().value` eviction pattern shared between `sanitize.ts` and `stats.ts` into a `evictOldestEntry<K, V>(map: Map<K, V>): K | undefined` utility. (M16)
17. **Brotli `engines.node` >=20** — already covered in Cluster 14 (I9 broad fix). (M18)

**Verification:** Final end-to-end gate:
```bash
pnpm clean && pnpm install \
  && pnpm -r exec tsc --noEmit \
  && pnpm biome check \
  && pnpm test:services:start \
  && pnpm -r test:ci \
  && pnpm test:services:stop \
  && pnpm build
```
All green.

**Commit message:** `mono - chore: minor cleanups + core API doc gaps (Cluster 16)`

---

## Cross-cluster verification gates

After each cluster, before committing:

| Gate | Command | Expected |
|---|---|---|
| Type-check | `pnpm -r exec tsc --noEmit` | exit 0 |
| Lint | `pnpm biome check` | exit 0 |
| Affected tests | `pnpm -r --filter <touched packages> test:ci` | all green |
| Build sanity | `pnpm build` | all packages produce dist/ |
| Version sync (Cluster 13+) | `pnpm tsx scripts/version-sync.ts --check` | exit 0 |

After Cluster 16:

| Gate | Command |
|---|---|
| Full test suite | `pnpm test:services:start && pnpm -r test:ci && pnpm test:services:stop` |
| Workflow integrity | `act -j ci -n` (or push to a draft PR and observe checks) |
| Audit reverification | Re-read the v2 audit; confirm every finding has a "fixed" row pointing to a Cluster 11-16 commit |

## Critical files touched (by cluster)

- **C11**: `.github/workflows/{ci,release,changeset-release,chaos,workflow-integrity}.yml`, `.github/{dependabot.yml,CODEOWNERS}`, `docs/audits/`, `docs/{RUNBOOK,API_STABILITY,DEPRECATION_POLICY}.md`, `docs/adapters/*-operations.md`
- **C12**: `storage/dynamo/src/index.ts`, `storage/etcd/src/index.ts`, `storage/postgres/src/index.ts`, `storage/valkey/src/{index.ts,types.ts}`, `storage/memcache/src/index.ts`, `storage/memcache/package.json`, `pnpm-workspace.yaml`
- **C13**: `storage/dynamo/README.md`, `storage/rocksdb/src/index.ts`, `.changeset/config.json`, `CHANGELOG.md`, `encryption/{encrypt-node,encrypt-web}/README.md`, all `package.json` versions
- **C14**: `biome.json`, all 24 `package.json` (`engines.node`), `storage/{keydb,memcache,etcd,valkey,dynamo,rocksdb}/{src,package.json,README.md}`, `storage/mysql/src/{index.ts,types.ts}`, `storage/mysql/README.md`
- **C15**: `encryption/{encrypt-node,encrypt-web}/{src/index.ts,README.md}`, `compression/{compress-brotli,compress-gzip,compress-lz4}/{src/index.ts,README.md}`, `storage/valkey/README.md`
- **C16**: `core/storely/src/{storely.ts,stats.ts,sanitize.ts,index.ts,utils.ts,adapters/bridge.ts}`, `core/storely/src/types/storely.ts`, `storage/{mongo,postgres,rocksdb,sqlite,dynamo,keydb,memcache}/src/index.ts`, all 24 `package.json` (`repository.directory`)

## Out of scope (deferred)

- Scale/perf benchmarking — bench infra was intentionally removed in `9e32f1f`; not re-introduced here.
- Observability framework — per the v2 audit's bar selection.
- Threat modeling beyond what the encryption layer's PBKDF2 + AEAD already provides.
- New storage adapters (this is a stabilization-only effort).
- API-breaking changes outside the MySQL `intervalExpiration` rename (which is the only one approved by the user).

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Cluster 12e (memcache→memjs) breaks adapter API surface | memjs supports the same get/set/delete/has primitives. Run full `core/test-suite` against the rewritten adapter before committing. If a public API change is forced, document it and bump to 2.0 for memcache. |
| Cluster 11 selective revert misses a file | After revert, run `git diff 7f2068f^ HEAD -- .github/ docs/` and verify the diff matches expectation. |
| Cluster 14 MySQL rename breaks downstream users on alpha | Old name accepted with deprecation warning; one minor cycle of overlap. Document in CHANGELOG. |
| Cluster 13 `version:sync` introduces npm-incompatible version reuse | Run `pnpm tsx scripts/version-sync.ts --check` first; only run the writeable version if it produces an upgrade (not a downgrade) for any package. |
| Valkey cluster guard (C12d) breaks consumers already relying on partial scan | The throw is the breaking change. Document loudly in CHANGELOG. The `allowPartialClusterScan: true` flag is an explicit migration path. |
| Six clusters back-to-back: context drift, hidden interactions | Commit each cluster separately; run the verification gates between commits; do not bundle. |

## Success criteria

The work is complete when:

1. `git status` is clean.
2. `docs/audits/2026-05-21-production-readiness-audit-v2.md` can be re-read and every Critical, Important, and Minor finding has a verifiable fix on `benchmark-supremacy`.
3. The full verification gate (after Cluster 16) is green.
4. A draft PR shows the workflow-integrity check passing.
5. `CHANGELOG.md` documents Clusters 11-16 with linked commit refs.

At that point the branch is ready for the 1.0 GA tag.
