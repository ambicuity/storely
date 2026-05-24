# Production-Readiness Audit v2 — 2026-05-21

**Branch:** `benchmark-supremacy` at HEAD `8f07c50` (working tree: 125 modified files, mostly mechanical rebrand `@ambicuity/ambicore` → `@ambicuity/storely`)
**Scope:** entire monorepo (~22 packages, ~42.5K LOC) — fresh full audit + verification of every prior finding from `docs/audits/2026-05-09-production-readiness-audit.md`
**Method:** four parallel deep reads (core+serialization / 5 major adapters / 6 newer adapters / cross-cutting), then synthesis + targeted spot-check of high-impact claims
**Bar:** no deadlock/data loss; credible release/security policy; consistent documented APIs. Explicitly excludes scale/perf and operability/observability framework assessment.
**Bottom line:** **Not production-ready.** Two months of remediation work (Clusters 1-10) genuinely fixed most of the May 9 critical findings — but a later "marketing" commit (`7f2068f`) silently deleted **all** CI workflows, Dependabot, operational runbooks, the prior audit, deprecation policy, API stability doc, and 13 design/plan documents. The repository today has no automated quality gate of any kind. Additionally, a DynamoDB `deleteMany` regression and a Valkey cluster-iterator silent-data-loss bug ship in current code.

---

## Executive verdict

| Layer | State | Notes |
|---|---|---|
| Core + serialization | **GREEN** | All 14 prior findings fixed/documented. Doc-level cleanup remaining (hook ordering, sanitize cache invalidation). |
| Redis | **GREEN** | All 4 prior findings fixed. `commandTimeout` wired into batch ops; TTL=0 explicit. |
| Postgres | **YELLOW** | Pool/iterator/deleteMany fixed. Concurrent-startup `CREATE TABLE` race still possible (no advisory lock); non-23505 DDL errors silently emitted instead of fatal. |
| MySQL | **YELLOW** | Pool singleton + event name collision fixed. `intervalExpiration` cross-adapter unit inconsistency (seconds vs ms everywhere else) unresolved. |
| MongoDB | **GREEN** | `initConnection` rejects correctly; `countDocuments` (modern API) in use; `background:true` removed. |
| SQLite | **GREEN** | WAL default documented; sqlite test artifacts gitignored. |
| KeyDB | **YELLOW** | Batch-op timeout fixed; listener leak fixed. `commandTimeout` undocumented in README/types. Single-node-only assumption. |
| Memcache | **YELLOW** | `clear()` now requires explicit `destructive:true` when namespace set. Underlying `memcache@^1.4.0` driver still unmaintained (last publish 2013). |
| Etcd | **RED** | `iterator()` rewritten; disconnect revokes leases. **Per-call lease bucket Map accumulates without eviction**; TTL bucket reuse at 50% lifetime causes premature key expiry. |
| Valkey | **RED** | `KEYS *` → `SCAN`; `deleteMany` pipelined. **`iterator()` in Redis cluster mode silently returns only one node's keys** — no error thrown. |
| DynamoDB | **RED** | `clear()` pagination fixed; silent 6h TTL default removed (but README still claims it). **`deleteMany` regressed: N serial `delete()` calls in `Promise.all` instead of `BatchWriteItem`**. |
| RocksDB | **YELLOW** | `parseValue` dead code removed; `iterationLimit` default contradicts comment ("unbounded" doc vs `100` default). Native-build requirement still undocumented as scratch/Alpine blocker. |
| Compression | **GREEN** | gzip→DEFLATE misnomer fixed; brotli quality default 4; type intersection corrected; engines aligned (mostly — see I9). |
| Encryption | **GREEN** | PBKDF2 KDF helpers; `STv0` magic prefix in ciphertext; AES-CBC warned; AEAD allowlist tightened. README wire-format docs lag the implementation. |
| CI / release | **RED** | **All workflows deleted in commit `7f2068f`.** No `ci.yml`, no `release.yml`, no Dependabot, no provenance, no type-check, no chaos. Cluster 1's hardening work is silently reverted. |
| Security policy | **GREEN** | `SECURITY.md` correctly directs to private GitHub Security Advisories. |
| Dependencies | **YELLOW** | `tar` CVEs mitigated via root `overrides`. `memcache@1.x` still ships. `iovalkey@0.3.x` still pre-1.0. |
| Repo hygiene | **YELLOW** | `*.sqlite` gitignored; lockfile preserved. Stale `@ambicuity/ambicore` reference in `.changeset/config.json:8`. Core package at `1.0.0` while all others at `1.0.3` — `version:sync` script not run. |
| Documentation | **RED** | `docs/RUNBOOK.md`, `docs/API_STABILITY.md`, `docs/DEPRECATION_POLICY.md`, all `docs/adapters/*-operations.md`, and all `docs/superpowers/specs|plans/*` deleted in `7f2068f`. The previous audit itself was deleted (this audit recreates it). |

---

## Verification of prior findings (Clusters 1-10)

Notation: ✅ fixed · ⚠️ partial · 🔄 regressed · ❌ not-fixed · 🆕 false-positive (prior finding misidentified)

### Core + serialization

| # | Prior finding | Status | Evidence (current `file:line`) |
|---|---|---|---|
| 1 | `throwOnEmptyListeners=true` undocumented | ✅ | `core/storely/src/storely.ts:117-123` — mapped to `throwOnEmitError` with rationale comment |
| 2 | `setMany` collapses to all-false on one bad entry | ✅ | `core/storely/src/storely.ts:724-797` — per-entry `serializeOne`; failed entries stay false |
| 3 | `BridgeAdapter.setMany` discards underlying per-key result | ✅ | `core/storely/src/adapters/bridge.ts:279-302` — `storeResult.map((r, i) => typeof r === "boolean" ? r : i < entries.length)` |
| 4 | `BigMap.set()` returns shard `Map`, not `BigMap` | ✅ | `core/bigmap/src/index.ts:342-352` — returns `this` |
| 5 | `BridgeAdapter.clear(namespace)` silent no-op | ✅ | `core/storely/src/adapters/bridge.ts:387-406` — iterator+namespace filter+delete |
| 6 | `msgpackr` Node-only with no fallback | ✅ | `serialization/msgpackr/src/index.ts:29-49` — dynamic Buffer detection with btoa/atob fallback |
| 7 | `get()` cannot distinguish `undefined` from missing | ✅ | `core/storely/src/storely.ts:389-399` — documented; recommends `has()` |
| 8 | `MapInterfacee` typo (double-`e`) | ✅ | `core/bigmap/src/index.ts:24-26` — deprecated alias kept; correct name added |
| 9 | `StorelyMapAny` collapses to `any` | ✅ | `core/storely/src/types/storely.ts:18` — now `Map<unknown, any>` |
| 10 | `StorelyStats` exposes live `Map` getters | ⚠️ | `core/storely/src/stats.ts:117-148` — documented "treat as read-only"; no `Object.freeze`/snapshot default. See M2. |
| 11 | `StorelyHooks` doc references `storely.on(…)` | ✅ | `core/storely/src/types/storely.ts:60` — `on()` inherited from Hookified parent |
| 12 | Memory adapter iterator type-lies | ✅ | `core/storely/src/adapters/memory.ts:362-396` — yields `[keyWithoutPrefix, value]` tuple matching signature |
| 13 | `let rawData;` implicit-any in storely.ts | ✅ | `core/storely/src/storely.ts:438` — type annotation added |
| 14 | `core/test-suite` no concurrency tests | ✅ | `core/test-suite/src/storage-concurrency.ts` — opt-in via `options.concurrency: true` |

### Major adapters

| # | Prior finding | Status | Evidence |
|---|---|---|---|
| 15 | Mongo `initConnection` never rejects | ✅ | `storage/mongo/src/index.ts:802-809` — `async initConnection()` throws on error |
| 16 | Mongo deprecated `count()` in `has`/`hasMany` | ✅ | `storage/mongo/src/index.ts:687,695` — uses `countDocuments` (current MongoDB-recommended API, *not* deprecated despite one Slice-2 claim to the contrary) |
| 17 | Mongo `background:true` index option | ✅ | `storage/mongo/src/index.ts:846` — removed |
| 18 | MySQL module-level pool singleton leak | ✅ | `storage/mysql/src/pool.ts:30-44,50-58` — per-instance `createPool`; `endPool` awaits drain |
| 19 | MySQL `intervalExpiration` in seconds (vs ms standard) | ⚠️ | `storage/mysql/src/index.ts:65-69,328` — semantically correct (MySQL EVENT runs in seconds) but cross-adapter unit inconsistency unresolved. See C5. |
| 20 | MySQL global event name collision | ✅ | `storage/mysql/src/index.ts:323` — name now includes table: `storely_delete_expired_keys_${this._table}` |
| 21 | MySQL `deleteMany` 2-roundtrip-per-chunk | ✅ | `storage/mysql/src/index.ts:509-520` — chunk SELECT+DELETE (MySQL has no RETURNING; this is best available) |
| 22 | Redis `set(k,v,0)` silent no-expiry | ✅ | `storage/redis/src/index.ts:313-317` — `typeof ttl === "number" && ttl > 0` |
| 23 | Redis no `commandTimeout` | ✅ | `storage/redis/src/index.ts:56,338,983-995` — `_commandTimeout` + `withCommandTimeout` on batch ops |
| 24 | Redis `getKeyWithoutPrefix` first-occurrence `replace` bug | ✅ | `storage/redis/src/index.ts:692-706` — `slice()` after `startsWith()` check |
| 25 | Redis `throwOnErrors:false` undocumented | ✅ | `storage/redis/src/index.ts:226-232` + `types.ts:45-52` — JSDoc'd |
| 26 | Postgres `deleteMany` unbounded `ANY($1)` | ✅ | `storage/postgres/src/index.ts:459-481` — chunks of 1000 with RETURNING |
| 27 | Postgres iterator `_iterationLimit=10` | ✅ | `storage/postgres/src/index.ts:74` — bumped to 500 |
| 28 | Postgres schema migration race | ⚠️ | `storage/postgres/src/index.ts:115-179` — `23505` swallowed; concurrent `CREATE TABLE IF NOT EXISTS` can still deadlock on implicit lock. See C3. |
| 29 | Postgres pool no validation | ✅ | `storage/postgres/src/index.ts:788-804` — `validatePoolConfig` throws RangeError on `max≤0`, negative timeouts |
| 30 | SQLite `wal:false` default unsafe | ✅ | `storage/sqlite/src/index.ts:100-114` — JSDoc warns; opt-in design preserved |

### Newer / experimental adapters

| # | Prior finding | Status | Evidence |
|---|---|---|---|
| 31 | KeyDB + Memcache batch ops hang | ✅ | `storage/keydb/src/index.ts:982-994` + `storage/memcache/src/index.ts:90-100` — `withCommandTimeout` / `withTimeout` wrappers |
| 32 | KeyDB `initClient` listener accumulation | ✅ | `storage/keydb/src/index.ts:996-1014` + setter at `:134` — listeners attached idempotently |
| 33 | Memcache `clear()` flushes whole server | ✅ | `storage/memcache/src/index.ts:328-335` — requires explicit `destructive:true` when namespace set |
| 34 | Etcd lease-per-`set` + disconnect cleanup | ⚠️ | `storage/etcd/src/index.ts:535-554` revokes on disconnect; `:365-379` per-TTL-bucket cache still grows unbounded for diverse-TTL workloads. See C2. |
| 35 | Etcd `iterator()` N sequential gets | ✅ | `storage/etcd/src/index.ts:458-495` — single prefix range query, local iteration |
| 36 | Valkey `clear()` blocking `KEYS *` | ✅ | `storage/valkey/src/index.ts:568-595` — SCAN cursor-based, chunked UNLINK |
| 37 | Valkey `deleteMany` N serial UNLINKs | ✅ | `storage/valkey/src/index.ts:423-493` — pipeline with slot grouping, 1000-item chunks |
| 38 | Pre-1.0 `iovalkey` dependency | ❌ | `storage/valkey/package.json:49` — still `iovalkey@^0.3.3`. Not blocking (driver is active) but pre-1.0 risk persists. |
| 39 | DynamoDB `clear()` no pagination | ✅ | `storage/dynamo/src/index.ts:466-487` — loops on `LastEvaluatedKey` |
| 40 | DynamoDB silent 6h default TTL | ⚠️ | `storage/dynamo/src/index.ts:36,210` — code default is now `undefined`; README still claims 6h at `:18`. See I3. |
| 41 | DynamoDB `deleteMany` N DeleteItem | 🔄 | `storage/dynamo/src/index.ts:443-459` — currently `Promise.all(keys.map(k => this.delete(k)))`. **Regressed from prior expectation**. See C1. |
| 42 | DynamoDB no credential validation | ❌ | `storage/dynamo/src/index.ts:44-66` — no upfront check. SDK error path still cryptic. |
| 43 | RocksDB iterator silent truncation at 100 | ⚠️ | `storage/rocksdb/src/index.ts:68,654` — code defaults `_iterationLimit=100` and only applies if `>0`; default still caps at 100. Doc says "unbounded by default" (line 73 comment) — **doc/code disagreement**. See I4. |
| 44 | RocksDB `parseValue` dead-code branch | ✅ | `storage/rocksdb/src/index.ts:816-847` — unreachable branch removed |
| 45 | RocksDB native build undocumented | ⚠️ | `storage/rocksdb/README.md:3-8` — toolchain requirement noted but no prebuilt-binary path / Alpine warning |
| 46 | Cluster 4 "mark experimental" claim | ⚠️ | READMEs banner experimental for keydb/memcache/etcd/dynamo; **no `package.json` keyword, no `deprecated:` flag, no runtime warning, no banner on rocksdb/valkey**. See I8. |

### Cross-cutting

| # | Prior finding | Status | Evidence |
|---|---|---|---|
| 47 | `compress-gzip` is DEFLATE not gzip | ✅ | `compression/compress-gzip/src/index.ts:3` — imports `gzip`/`ungzip` from pako |
| 48 | `compress-gzip` Options incoherent | ✅ | `compression/compress-gzip/src/types.ts:6,12` — `CompressOptions` / `DecompressOptions` split |
| 49 | Brotli default quality 11 | ✅ | `compression/compress-brotli/src/index.ts:14` — `DEFAULT_BROTLI_QUALITY=4` |
| 50 | Compression buffers full value (no streaming) | ✅ | All three READMEs warn `~10 MB` guidance |
| 51 | `compress-lz4` engines mismatch | ✅ | `compression/compress-lz4/package.json:63` — `>=20` |
| 52 | Encryption: bare SHA-256 string-key | ✅ | `encryption/encrypt-node/src/index.ts:85-92` + `encrypt-web/src/index.ts:84-105` — `deriveKey` PBKDF2 helpers, with warnings against raw passwords |
| 53 | Encryption: no ciphertext version | ✅ | `encryption/encrypt-node/src/index.ts:42,102-108` + `encrypt-web/src/index.ts:42-46` — `STv0` 4-byte magic prefix |
| 54 | AES-CBC exposed without warning | ✅ | `encryption/encrypt-node/src/index.ts:110-112` + `encrypt-web/src/index.ts:186-188` — explicit "no integrity verification" warning |
| 55 | `AEAD_MODES` includes loose `"stream"` | ✅ | `encryption/encrypt-node/src/index.ts:20-22` — `AEAD_MODES` (gcm/ccm) + explicit ChaCha20-Poly1305 allowlist |
| 56 | `release.yml` has no `needs: [ci]` | 🔄 | **`.github/workflows/release.yml` deleted entirely** in commit `3b5061d` (Cluster 1 intended to fold publish into `ci.yml` with proper gating). **Then `ci.yml` itself was deleted in `7f2068f`.** See C0. |
| 57 | No npm provenance on publish | ❌ | No `.npmrc` with `provenance=true`; no workflow with `id-token: write`. Cluster 1 added it; `7f2068f` deleted it. |
| 58 | No `tsc --noEmit` step in CI | ❌ | No CI exists. Per-package `prepublishOnly` runs `tsdown` (strips types without checking). |
| 59 | CI tests only Node 20 | ❌ | Moot — no CI exists. Per-package `engines.node` still mixed (`>=18` on some, `>=20` on others). See I9. |
| 60 | `SECURITY.md` requests public disclosure | ✅ | `SECURITY.md:1-25` — private advisory flow at `github.com/.../security/advisories/new` |
| 61 | `tar` high-severity CVEs via `sqlite3` | ✅ | Root `package.json:66` `overrides` `tar@<7.5.9` → `>=7.5.9`; lockfile shows `tar@7.5.14` |
| 62 | `memcache@1.x` unmaintained | ❌ | `storage/memcache/package.json:45` — still `memcache@^1.4.0` |
| 63 | `CONTRIBUTING.md` `minimumReleaseAge` doc drift | ✅ | `CONTRIBUTING.md:50` documents 2880; `pnpm-workspace.yaml:9` matches |
| 64 | `storage/sqlite/test/testdb*.sqlite` tracked | ✅ | `.gitignore:10-14` covers `*.sqlite*`; `git ls-files` shows none tracked (Slice 2's "C4" finding was based on `find` showing local files — those are working test artifacts only) |
| 65 | `biome.json` `vcs.enabled:false` | ❌ | `biome.json:3-6` still `vcs.enabled:false, useIgnoreFile:false`. Biome lints ignored paths. |
| 66 | Root `clean` script deletes lockfile | ✅ | `package.json:24-25` — `clean` and `clean:lockfile` split; only `clean:all` removes lock |
| 67 | No `CHANGELOG.md` at root | ⚠️ | `CHANGELOG.md` exists at root, but the version-spanning entries from Clusters 1-10 were partially truncated in `7f2068f` (`-83 lines`). See I7. |
| 68 | Compression `dist/`/`coverage/` committed | ✅ | `git ls-files` finds none |

---

## Critical findings (new — must fix before any production use)

### C0 — `.github/workflows/` and `docs/` wiped out by a single commit

**Commit:** `7f2068f` "feat: add new layouts and pages for marketing and documentation"
**Evidence:**
```
$ git show 7f2068f --stat | head -45
 .github/dependabot.yml                             |   12 -
 .github/workflows/changeset-release.yml            |   62 -
 .github/workflows/chaos.yml                        |   55 -
 .github/workflows/ci.yml                           |  240 -
 .github/workflows/perf-gate.yml                    |   55 -
 docs/API_STABILITY.md                              |   82 -
 docs/DEPRECATION_POLICY.md                         |   47 -
 docs/RUNBOOK.md                                    |   98 -
 docs/adapters/mongo-operations.md                  |   21 -
 docs/adapters/mysql-operations.md                  |   22 -
 docs/adapters/postgres-operations.md               |   31 -
 docs/adapters/redis-operations.md                  |   28 -
 docs/adapters/rocksdb-operations.md                |   23 -
 docs/adapters/sqlite-operations.md                 |   23 -
 docs/adapters/valkey-operations.md                 |   20 -
 docs/audits/2026-05-09-production-readiness-audit.md | 200 -
 docs/superpowers/plans/*                           | (5 plans, ~5700 lines)
 docs/superpowers/specs/*                           | (8 specs, ~1700 lines)
```

A commit whose title and body describe website marketing work silently deleted:
- **All CI/CD infrastructure** (`ci.yml` 240 lines, `changeset-release.yml`, `chaos.yml`, `perf-gate.yml`, `dependabot.yml`).
- **The prior production-readiness audit** (the one we're verifying against).
- **All operational documentation** (`RUNBOOK.md`, `API_STABILITY.md`, `DEPRECATION_POLICY.md`, per-adapter operations guides for mongo/mysql/postgres/redis/rocksdb/sqlite/valkey).
- **All design/spec/plan history** under `docs/superpowers/`.

**Impact:** The repository today has **zero automated quality gates**. Any `git push --tags` cannot publish anyway (no `release.yml`), but if a maintainer publishes from a local checkout (`pnpm -r publish`), there is nothing to enforce: no test run, no type-check, no lint, no provenance attestation, no dependency-vulnerability scan, no version-sync check. This silently reverts Cluster 1's "release pipeline hardening" entirely.

**Severity:** This is the single largest production-readiness regression in the repo. Every other finding in this audit is subordinate to it — fixing one DynamoDB bug doesn't matter if any contributor can publish broken code with no gate.

**Fix outline:**
1. `git revert 7f2068f -- .github/ docs/audits/ docs/RUNBOOK.md docs/API_STABILITY.md docs/DEPRECATION_POLICY.md docs/adapters/` to restore the deleted infrastructure (selective revert, preserving the marketing layouts that were the commit's actual goal).
2. Audit `git log -p 7f2068f -- .claude/settings.json` to understand the broader scope of what was unintentionally removed.
3. Add a CI invariant: a workflow that fails if `.github/workflows/ci.yml` is missing — protects against future "marketing" commits silently deleting infrastructure.
4. Investigate process: how did a 163-file commit titled "marketing and documentation" pass without flagging the workflow/audit deletions? Reviewer checklist or code-owners.

---

### C1 — DynamoDB `deleteMany` regression: N serial `delete()` calls instead of `BatchWriteItem`

**Location:** `storage/dynamo/src/index.ts:443-459`
**Evidence:**
```typescript
public async deleteMany(keys: string[]): Promise<boolean[]> {
    try {
        await this._tableReady;
        if (keys.length === 0) return [];
        const results = await Promise.all(keys.map(async (key) => this.delete(key)));
        return results;
    ...
```

`setMany` correctly batches via `batchWrite` in 25-item chunks (`storage/dynamo/src/index.ts:275-295`). `deleteMany` does not. Each key triggers a separate `DeleteItem` HTTP request. At 100 keys × `Promise.all`, that's 100 concurrent DynamoDB requests — guaranteed to trip `ProvisionedThroughputExceededException` on non-on-demand tables.

**Impact:** Throughput collapse and partial-failure data inconsistency on any delete-heavy workload. The prior audit flagged this; Cluster 3 was *expected* to fix it (the commit body for `6965f0e` mentions "bound batch-op timeouts" but does not claim DynamoDB batching). Either the fix was scoped out and never came back, or it was never implemented.

**Fix outline:** Mirror `setMany`'s chunked `BatchWriteItem` pattern. 25-item chunks, retry `UnprocessedItems` with exponential backoff on `ProvisionedThroughputExceededException`.

---

### C2 — Etcd per-TTL-bucket lease Map grows unbounded; premature key expiry

**Location:** `storage/etcd/src/index.ts:52-53, 365-379`
**Evidence:** `_leaseBuckets` is a `Map<bucketTtlSeconds, {lease, createdAt}>` keyed by `Math.ceil(ttlSeconds)`. There is no eviction; entries are only revoked on `disconnect()` (line 547). Long-running processes with diverse TTLs (e.g., session store: 60s, cache: 3600s, jobs: 7200s, ad-hoc per-request TTLs from user input) accumulate one bucket per unique TTL value.

Further: cached leases are reused while `now - createdAt < (bucket * 1000) / 2` — meaning a key set at 60% of the lease lifetime is bound to a lease that expires only 40% of the requested TTL later. Reported TTL ≠ actual TTL.

**Impact:**
1. Etcd server-side lease table exhaustion under sustained writes (lease table is bounded by server config).
2. Keys silently expire 1-50% earlier than requested. A cache layer claiming "5-minute TTL" may evict at 2.5 minutes; correctness bugs that look like flapping cache miss rates.

**Fix outline:** Either (a) revoke per-call lease in a `try/finally` around the `set` (no caching), or (b) keep the cache but cap reuse at e.g. 5% of the lease lifetime (small premature-expiry budget) and add an LRU eviction policy on `_leaseBuckets`. Document the chosen tradeoff.

---

### C3 — Postgres concurrent `CREATE TABLE IF NOT EXISTS` deadlock risk on cold start

**Location:** `storage/postgres/src/index.ts:115-179`
**Evidence:** `init()` runs `CREATE TABLE IF NOT EXISTS` followed by `CREATE UNIQUE INDEX` without taking an advisory lock. The catch block at `:172-179` swallows error code `23505` (unique_violation) on index creation and emits `error` events for everything else — but `emit("error", err)` does not abort the operation, and there is no `throw`. A misconfigured permission error during DDL leaves the adapter "initialized" against an incomplete schema.

Additionally, PostgreSQL's `CREATE TABLE IF NOT EXISTS` is documented as not fully concurrent-safe — two backends can both pass the existence check, race on the implicit `pg_class` lock, and one will deadlock-detect itself out. In a serverless cold-start scenario (10 lambdas spinning up against a fresh database), this is observable.

**Impact:** Cold-start deadlock under concurrent first-write workloads; silently incomplete schema (no index) under permission-error race conditions, leading to catastrophic full-scan performance.

**Fix outline:**
```typescript
await client.query("SELECT pg_advisory_lock(hashtext($1))", [`storely:${this._schemaName}.${this._table}`]);
try {
  await client.query(createTableSql);
  await client.query(createIndexSql);
} finally {
  await client.query("SELECT pg_advisory_unlock(hashtext($1))", [...]);
}
```
And: re-throw any non-`23505` DDL error rather than emitting and continuing.

---

### C4 — Valkey `iterator()` in Redis cluster mode silently returns only one node's keys

**Location:** `storage/valkey/src/index.ts:606-625`
**Evidence:** `SCAN` is single-node by design in Redis cluster mode. The iterator calls `scan(cursor, "MATCH", match)` against whichever node the client routes to (a single connection in cluster mode is pinned to one shard). The README acknowledges this at `:331-333` but the code does not detect cluster mode or refuse the operation. Result: a `for await (const [k, v] of valkey.iterator())` against a 3-shard cluster yields ~33% of the data with no error.

**Impact:** Silent data loss. Applications that use `iterator()` for migration, audit, or `clear()` semantics get incomplete results and have no way to know.

**Fix outline:** At iterator construction, check `_client.isCluster` (or `nodes()` returning >1). If cluster, either (a) fan SCAN out across all masters and merge cursors (correct but complex), or (b) throw a runtime error with a documented opt-out flag for users who accept the single-shard semantics.

---

### C5 — Memcache adapter still depends on unmaintained `memcache@^1.4.0` driver (last publish 2013)

**Location:** `storage/memcache/package.json:45`
**Evidence:** `"memcache": "^1.4.0"`. The package on npm has not been published since 2013-04-23. No bug fixes, no Node-version compatibility updates, no transport-protocol updates.

The adapter README warns experimental, but this dependency choice means:
- No CVE patches if any are found in the wire protocol parsing.
- No Node 22/24 compat guarantees.
- The `minimumReleaseAge` workspace policy has to *exempt* this dep (`pnpm-workspace.yaml:11`), which is itself a code smell.

**Impact:** Any production deployment that selects the Memcache adapter inherits an unmaintained runtime dependency. Future Node majors may break it silently.

**Fix outline:** Either (a) replace `memcache` with `memjs` (actively maintained) or `node-memcached`, treating this as a Cluster 11 ticket, or (b) explicitly de-publish the Memcache adapter from `1.0.0` and re-publish only after migration. Until either, README's "experimental" banner should be reinforced with a `console.warn` on construction.

---

## Important findings (new — fix before significant load or external users)

### I1 — `.changeset/config.json` still references the abandoned `@ambicuity/ambicore` package name

**Location:** `.changeset/config.json:8`
**Evidence:**
```json
"linked": [["@ambicuity/ambicore", "@ambicuity/test-suite", ...]]
```
The working tree has rebranded core back to `@ambicuity/storely` (per `core/storely/package.json:2`). Changesets will not recognize the current package as linked. `pnpm changeset version` will silently miss it.

**Fix:** Replace `@ambicuity/ambicore` with `@ambicuity/storely` in the linked array.

### I2 — Core package at `1.0.0`, all others at `1.0.3` — `version:sync` script not run

**Locations:** `core/storely/package.json` (1.0.0) vs `storage/*/package.json`, `compression/*/package.json`, etc. (all 1.0.3).
**Impact:** The next `pnpm changeset version` will either downgrade the linked packages to 1.0.0 (a published version regression, will be rejected by npm) or fail. Per CONTRIBUTING.md, `pnpm version:sync` is the prescribed remediation but hasn't been run since the 1.0.0 re-baseline.

**Fix:** Run `pnpm version:sync` and commit; or manually bump core to 1.0.3 before the next release.

### I3 — DynamoDB README still claims the silent 6-hour default TTL that Cluster 2 removed

**Location:** `storage/dynamo/README.md:18` vs `storage/dynamo/src/index.ts:36,210`
**Evidence:** README states "6-hour default when no TTL is specified." Code default is now `undefined` (no expiry). Users reading the README will write code expecting auto-expiry that doesn't happen.

**Fix:** Update README to "No default TTL; values persist until explicitly deleted or until `defaultTtl` is configured on the adapter."

### I4 — RocksDB `iterationLimit` doc/code contradiction; default still caps at 100

**Location:** `storage/rocksdb/src/index.ts:68,73,654`
**Evidence:**
```typescript
private _iterationLimit = 100;  // line 68
// "iteration runs to completion" by default  ← line 73 comment
if (this._iterationLimit > 0) { /* enforce cap */ }  // line 654
```
The comment says iteration runs to completion. The code initializes to 100, so the cap is *always* applied. Users get silent truncation at 100 entries unless they explicitly set `iterationLimit: 0`.

**Fix:** Either change the default to `0` (matching the documented behavior), or update the comment to "default 100; set to 0 for unbounded." Pick one and align.

### I5 — Postgres DDL error handler silently emits non-`23505` errors instead of throwing

**Location:** `storage/postgres/src/index.ts:172-179`
**Evidence:** The init catch block emits any non-unique-violation DDL error via `emit("error", err)` but does not throw or set a "not initialized" state. The adapter then accepts user operations against a half-initialized table.

**Fix:** Distinguish recoverable race errors (`23505` unique_violation, `42P07` duplicate_table) from fatal errors. Re-throw the fatal ones.

### I6 — Biome `vcs.enabled:false` means linter ignores `.gitignore`

**Location:** `biome.json:3-6`
**Evidence:**
```json
"vcs": { "enabled": false, "clientKind": "git", "useIgnoreFile": false }
```
Biome will attempt to lint `node_modules`, `dist`, `coverage`, generated `*.d.ts` if not excluded by `files.includes`. Performance penalty and false-positive risk.

**Fix:**
```json
"vcs": { "enabled": true, "clientKind": "git", "useIgnoreFile": true }
```

### I7 — `CHANGELOG.md` truncated by `7f2068f` (-83 lines)

**Location:** root `CHANGELOG.md`
**Evidence:** `git show 7f2068f --stat | grep CHANGELOG` shows `CHANGELOG.md | 83 +-`. A diff against the prior version shows Cluster 1-7 entries were partially removed.

**Fix:** Restore the changelog entries from prior to `7f2068f`, then add a 1.0.0 GA entry.

### I8 — "Mark experimental" claim of Cluster 4 only partially delivered

**Locations:** `storage/keydb`, `storage/memcache`, `storage/etcd`, `storage/dynamo`, `storage/rocksdb`, `storage/valkey`
**Evidence:** README banners exist for keydb/memcache/etcd/dynamo. **No** `package.json` `keywords: ["experimental"]`, no `deprecated:` field, no runtime `console.warn`, no banner on rocksdb or valkey. Consumers installing via `pnpm add @ambicuity/dynamo` get no signal at install time.

**Fix:** Add `"experimental"` to `keywords` for all 6 experimental adapters. Optionally add a one-time `console.warn` on first instantiation, gated by `process.env.STORELY_SILENCE_EXPERIMENTAL`.

### I9 — `engines.node` inconsistent across adapters; root requires `>= 20`

**Locations:** `compress-brotli/package.json:59` (`>=18`), `compress-gzip/package.json` (no engines), `storage/keydb/package.json` (`>=18`), `storage/valkey/package.json` (`>=18`), `storage/rocksdb/package.json` (`>=18`); root and several others at `>=20`. Memcache, etcd, dynamo have no `engines` field at all.
**Impact:** Users can `pnpm add @ambicuity/keydb` on Node 18 thinking they're compatible; root requirement disagrees.

**Fix:** Bump every package's `engines.node` to `>=20` to match root, or downgrade root to `>=18`. Pick one and align.

### I10 — Encryption README wire-format docs lag the `STv0` magic prefix implementation

**Locations:** `encryption/encrypt-node/README.md:58-61`, `encryption/encrypt-web/README.md:49-52` vs `src/index.ts:42,102-108`
**Evidence:** Code emits `base64([STv0 || IV || AuthTag || Ciphertext])`; README documents `base64([IV || AuthTag || Ciphertext])`. Anyone building a cross-language decryptor or migration tool from the README will produce garbage output for the first 4 bytes.

**Fix:** Update both READMEs to include the 4-byte `STv0` magic prefix; add a backward-compat section explaining legacy ciphertext (no magic byte) detection.

### I11 — DynamoDB `BatchWriteItem` retry path in `setMany` has no exponential backoff

**Location:** `storage/dynamo/src/index.ts:275-295`
**Evidence:** When `UnprocessedItems` are returned, the code marks them as `false` rather than retrying. So a transient ProvisionedThroughputExceeded that throttles 5 of 25 items in a batch yields `[true,true,…,false,false,…]` even though those 5 keys may have been writable on retry.

**Fix:** Retry `UnprocessedItems` with `await new Promise(r => setTimeout(r, backoff))` (exponential) up to N tries before marking false.

### I12 — Hook execution order undocumented for cascading failures

**Location:** `core/storely/src/storely.ts:1265-1280`
**Evidence:** `hookWithDeprecated()` fires primary hook, then alias hook. If primary throws and `throwOnHookError: false`, alias still fires. No JSDoc clarifies the ordering or failure-propagation contract.

**Fix:** Add JSDoc:
> Hooks fire in registration order. Primary hook runs before alias hooks. If a hook throws and `throwOnHookError: false`, subsequent hooks still fire. To abort the operation chain, set `throwOnHookError: true`.

### I13 — `core/storely/src/sanitize.ts:updateOptions()` invalidates cache without re-sanitizing existing keys

**Location:** `core/storely/src/sanitize.ts:173-182`
**Evidence:** Calling `updateOptions()` clears the LRU cache, but keys previously stored using the old patterns remain in the underlying store with their old sanitized form. New writes use new patterns; reads of old keys may miss.

**Fix:** Either document that pattern changes require a manual `clear()` or migration, or block runtime option mutation.

### I14 — KeyDB `commandTimeout` not surfaced in README or public types

**Location:** `storage/keydb/src/index.ts:972-973` (used) vs `storage/keydb/README.md` (absent)
**Evidence:** Cluster 3 wired `commandTimeout` into batch ops, but README's options table doesn't list it. Users cannot discover this critical knob.

**Fix:** Add to the options table in README and `StorelyKeyDBOptions` type JSDoc.

---

## Minor findings (post-launch / nits)

### M1 — Etcd `_leaseBuckets` cleanup in `disconnect()` is sequential

`storage/etcd/src/index.ts:535-554` — revokes leases one by one. For a process with hundreds of buckets, `disconnect()` blocks per-lease. Use `Promise.allSettled(buckets.map(b => b.lease.revoke()))`.

### M2 — `StorelyStats.hitKeys` / `missKeys` live-Map exposure

`core/storely/src/stats.ts:117-148` — getters return live Maps. Documented as "treat as read-only" but no `Object.freeze` or copy-on-read. Accidental external mutation can corrupt LRU invariants.

### M3 — RocksDB temp dir cleanup silently fails

`storage/rocksdb/src/index.ts:751-757` — `try { rmSync(tempDir, recursive:true, force:true) } catch {}`. Disk leaks under EBUSY or permission errors. At minimum, emit an `error` event so observers can detect it.

### M4 — Memcache/KeyDB `setTimeout(...).unref()` shutdown-race not documented

`storage/keydb/src/index.ts:991`, `storage/memcache/src/index.ts:97` — timeouts unref so they don't keep process alive. If the timeout fires during shutdown, error callbacks may not run. Document as best-effort.

### M5 — `StorelyOptions` type not exported from `core/storely/src/index.ts`

Users extending Storely must reach into the internal path. Add `export type { StorelyOptions }`.

### M6 — `BridgeAdapter.clear()` has dead `Array.isArray(entry) ? entry[0] : entry` branch

`core/storely/src/adapters/bridge.ts:387-406` — iterator contract guarantees an array; the non-array branch is unreachable.

### M7 — Mongo GridFS `set` swallows stream errors

`storage/mongo/src/index.ts:354-364` — `stream.on('error', ...)` resolves `false` but doesn't emit on the adapter. Caller loses observability into why the write failed.

### M8 — Postgres `_poolConfig` validation only runs in constructor

`storage/postgres/src/index.ts:788-804` — runtime mutation of `_poolConfig.max = -1` bypasses validation. Make it a setter.

### M9 — DynamoDB `clear()` and `iterator()` FilterExpression namespace isolation untested for prefix overlap

`storage/dynamo/src/index.ts:466-487, 607-642` — `begins_with(id, :prefix)` matches `"ns1:key"` against prefix `"ns:"`. Add a test case for adjacent namespaces.

### M10 — KeyDB/Valkey iterator no-namespace branch can match unrelated keys

`storage/keydb/src/index.ts:752-763` filters keys lacking the separator. Pathological keys (e.g. `"user:123"` with default separator `"::"`) bypass. Edge case but documented.

### M11 — Encryption: no rotation helper, only doc guidance

`encryption/encrypt-node/src/index.ts:114-116` documents rotation as a manual decrypt-then-re-encrypt loop. Provide a `reEncrypt(oldKey, newKey, value)` helper to make rotation tractable.

### M12 — Compression: no decompression-bomb defense / size limit option

All three compression adapters happily expand malicious inputs. README warns "trust the source." Add an optional `maxOutputSize` option for callers who can't.

### M13 — `iovalkey@0.3.x` pre-1.0 not documented as risk

`storage/valkey/package.json:49` — same as `memcache`, this dep is on the cusp. Unlike memcache, `iovalkey` is actively maintained — but README doesn't note the pre-1.0 caveat.

### M14 — SQLite `iterationLimit > 0 ? : 10` defensive fallback unreachable

`storage/sqlite/src/index.ts:663` — setter validates positive integer; the fallback to 10 in iterator never fires. Code smell or trust-the-setter.

### M15 — Mongo README lacks GridFS limitations / cost warnings

`storage/mongo/README.md` — GridFS mode is enabled by option, but per-file 256-byte metadata overhead and lack of pooling for bulk ops aren't documented.

### M16 — `LRU` eviction in `sanitize.ts` and `stats.ts` is duplicate logic

Both rely on `Map.keys().next().value`. Extract to a shared helper if a third caller appears. Not urgent.

### M17 — `biome-ignore noExplicitAny` suppressions are accumulating in `core/storely/src`

Multiple legitimate generic-recursion cases. Consider a project-level allow rule for known patterns to reduce noise.

### M18 — Brotli `engines.node:>=18` (root requires `>=20`)

Subset of I9; specifically `compression/compress-brotli/package.json:59`.

### M19 — All four compression and two encryption packages lack a `package.json` `repository.directory` pointing to their subpath

Affects npm-side metadata and "view on GitHub" links. Add `"repository": { "type": "git", "url": "…", "directory": "compression/compress-brotli" }`.

---

## Recommended remediation order

Each cluster below can be its own brainstorm → spec → plan → impl cycle. Sequenced by blast radius and unblocking effect.

### Cluster 11 — restore CI/CD and operational docs (0.5–1 day, **HIGHEST PRIORITY**)
- Selectively revert `7f2068f` to restore `.github/workflows/*`, `.github/dependabot.yml`, `docs/audits/`, `docs/RUNBOOK.md`, `docs/API_STABILITY.md`, `docs/DEPRECATION_POLICY.md`, `docs/adapters/*-operations.md`. Preserve the marketing changes from the same commit.
- Add a guard workflow (`workflows-protected.yml`) that fails if `.github/workflows/ci.yml` is missing from a PR.
- Add CODEOWNERS so future edits to `.github/` and `docs/` require explicit review.
- Investigate process: how a 163-file commit titled "marketing" merged without flagging the workflow deletions.

### Cluster 12 — close the regressed/never-fixed adapter critical bugs (1–2 days)
- DynamoDB `deleteMany` → chunked `BatchWriteItem` mirroring `setMany` (C1).
- Etcd lease bucket: eviction + lifetime guard (C2).
- Postgres concurrent DDL: advisory lock + re-throw non-race errors (C3, I5).
- Valkey cluster `iterator()`: detect cluster, refuse or fan out (C4).
- Memcache: plan migration off `memcache@1.x` (C5) — defer adapter from 1.0.0 release if not feasible in window.

### Cluster 13 — README / wire-format / version-sync drift (0.5 day)
- DynamoDB README "6h default" claim (I3).
- RocksDB `iterationLimit` doc/code reconcile (I4).
- `.changeset/config.json` package name (I1).
- Run `pnpm version:sync` to align core to 1.0.3 (I2).
- Restore `CHANGELOG.md` truncated entries (I7).
- Encryption wire-format docs (I10).

### Cluster 14 — repo hygiene / config consistency (0.5 day)
- `biome.json` `vcs.enabled:true` + `useIgnoreFile:true` (I6).
- `engines.node` uniformity across all 24 packages (I9).
- "Experimental" `keywords` + console.warn for the 6 experimental adapters (I8).
- Document KeyDB `commandTimeout` in README + types (I14).

### Cluster 15 — encryption + dependency follow-ups (1 day)
- Memcache → memjs migration (or remove from 1.0.0) (C5).
- Encryption `reEncrypt(oldKey, newKey, value)` helper (M11).
- Compression `maxOutputSize` option (M12).
- iovalkey pre-1.0 note in README (M13).

### Cluster 16 — core API doc gaps and stats hardening (0.5 day)
- Hook execution-order JSDoc (I12).
- Sanitize pattern-change semantics doc (I13).
- `StorelyOptions` export (M5).
- Stats live-Map immutability — snapshot-by-default or freeze (M2).
- Misc minor cleanups (M1, M3, M4, M6, M7, M8, M9, M10, M14, M15, M16, M17, M18, M19).

After Cluster 11+12, the **GREEN** adapters (Redis, MongoDB, SQLite, Core, Compression, Encryption) are defensible for production. Postgres becomes GREEN after C3+I5. MySQL is acceptable as long as users tolerate the seconds-unit footgun (or it gets renamed to `intervalExpirationSeconds`). KeyDB, Valkey, Etcd, DynamoDB, Memcache, RocksDB should remain experimental until their respective bugs land.

---

## Methodology / caveats

- **Method:** four parallel `Explore` agents over four bounded slices (core+serialization / 5 major adapters / 6 newer adapters / cross-cutting), then targeted spot-check of high-impact / surprising claims before synthesis.
- **Source of truth:** the working tree on disk (HEAD `8f07c50` + 125 uncommitted modifications, mostly mechanical rebrand). The prior audit at `docs/audits/2026-05-09-production-readiness-audit.md` was used as the verification checklist; the file itself was deleted in `7f2068f` and was read via `git show 087c9ec:…`.
- **Static read only.** No load tests, no chaos runs, no fuzzing, no live database integration. Cluster integration tests were not executed.
- **Two prior agent findings reclassified during synthesis spot-check** (see "Verification of prior findings" notes): the Mongo `countDocuments` "deprecation" alarm (Slice 2 C1) is a false positive — `countDocuments` is the current recommended API; only `count()` was deprecated. The SQLite "test files in git" recurrence (Slice 2 C4) was based on a `find` of working-tree disk files; `git ls-files` confirms `.gitignore:10-14` correctly excludes them.
- **"Production-ready" in this audit means:** handles transient failures without deadlock or data loss; has a credible release/security policy; behaves consistently across documented APIs. Does not assess scale (no perf signal post-bench-removal), operability, or threat modeling beyond what the prior audit flagged.
- **Bench infrastructure** was intentionally removed in `9e32f1f` and is not in scope. The performance gate in `perf-gate.yml` (deleted in `7f2068f`) would not have been usable in any case.
- **Limitations:** sub-agent context windows constrain depth. Where an agent's claim seemed surprising or load-bearing (CI deletion, DynamoDB regression, MongoDB "deprecation", SQLite gitignore), it was verified against current code or `git show` before inclusion. Findings without such verification are propagated as the agent reported them.
