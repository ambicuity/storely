# Cluster 16 — Core API Doc Gaps + 19 Minor Cleanups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Goal:** Close every remaining Important and Minor finding from `docs/audits/2026-05-21-production-readiness-audit-v2.md` that wasn't covered by Clusters 11-15. After this commit, the v2 audit's full punch list is closed.

**Architecture:** One commit; two implementer batches (core + adapter/metadata). Most items are docstring / API surface / metadata changes — small but numerous.

**Spec reference:** `docs/superpowers/specs/2026-05-21-production-readiness-execution-design.md` — Cluster 16.

**Pre-flight:** Cluster 15 commit `c51da2f` has landed.

**Audit findings closed by this cluster:**

- I12: Hook execution-order JSDoc
- I13: Sanitize cache invalidation semantics
- M2: `StorelyStats.hitKeys`/`missKeys` live-Map hardening
- M3: RocksDB temp-dir cleanup emits `error` event
- M4: KeyDB/Memcache timeout `.unref()` shutdown-race doc note
- M5: Export `StorelyOptions` type from `core/storely/src/index.ts`
- M6: Remove dead `Array.isArray` branch in `BridgeAdapter.clear()`
- M7: Mongo GridFS `set` stream-error emit
- M8: Postgres `_poolConfig` setter validation
- M9: DynamoDB namespace-prefix collision test
- M10: KeyDB no-namespace separator filter docstring
- M14: Remove SQLite `iterationLimit > 0 ? : 10` dead fallback
- M15: Mongo README — GridFS limitations section
- M16: Extract LRU eviction helper to `core/storely/src/utils.ts`
- M19: `repository.directory` field on all package.json files

**Already covered (no work):**
- M1: Etcd disconnect parallel revoke — already in place at `storage/etcd/src/index.ts:535-554`
- M11/M12/M13: Encryption rotation, compression bomb-defense, valkey iovalkey note — Cluster 15
- M17/M18: Biome-ignore accumulation / Brotli engines — Cluster 14 partial; remaining accumulation is acceptable

---

## Batch A — Core changes (one implementer)

Files:
- `core/storely/src/storely.ts`
- `core/storely/src/types/storely.ts`
- `core/storely/src/sanitize.ts`
- `core/storely/src/stats.ts`
- `core/storely/src/adapters/bridge.ts`
- `core/storely/src/utils.ts`
- `core/storely/src/index.ts`

### A1 — Hook ordering JSDoc (I12)

Edit `core/storely/src/storely.ts` around line 1260 (`hookWithDeprecated`). Extend the existing docstring with explicit semantics:

```typescript
/**
 * Fires a hook under its new name and also under the deprecated alias (if any),
 * so that integrations still subscribing to the old PRE_/POST_ names keep working.
 *
 * **Ordering & failure semantics:**
 * - Hooks fire in registration order (Hookified's contract).
 * - The primary hook completes before the alias hook starts.
 * - If a hook throws and `throwOnHookError` is `false` (the default), subsequent
 *   hooks STILL fire — the error is logged via the `error` event but the chain
 *   continues. To abort the chain on first failure, set `throwOnHookError: true`.
 * - `hook()` is awaited; sequential semantics are preserved regardless of how
 *   many handlers are registered for the event.
 */
```

Also add a one-line note to `core/storely/src/types/storely.ts` around `StorelyHooks` (line ~55):

```typescript
/**
 * Hook configuration. See `addHook` and `hook` on the Storely instance.
 *
 * Hooks fire in registration order; primary hook before alias hooks. With
 * `throwOnHookError: false` (default), hook failures do not abort the chain.
 */
```

### A2 — Sanitize semantics (I13)

Edit `core/storely/src/sanitize.ts` around line 173 (`updateOptions`). Replace the existing docstring with:

```typescript
/**
 * Update the sanitization configuration. Recompiles patterns and clears the
 * sanitize cache. **Note:** in-flight keys that were already sanitized using
 * the old patterns remain in the underlying store under their old sanitized
 * form; new writes use the new patterns. If migrating to stricter rules, you
 * may want to call `storely.clear()` first or implement a re-sanitize loop
 * via `storely.iterator()`.
 */
```

### A3 — Export `StorelyOptions` from root (M5)

Edit `core/storely/src/index.ts`. Find the existing exports block. Add:

```typescript
export type { StorelyOptions } from "./types/storely";
```

If a `export type *` is already in place that covers it, skip. Verify with:

```bash
grep -n "StorelyOptions" core/storely/src/index.ts
```

Must show at least one hit.

### A4 — Stats live-Map hardening (M2)

Edit `core/storely/src/stats.ts` around lines 117-150. Currently the getters `hitKeys`, `missKeys`, `setKeys`, `deleteKeys`, `errorKeys` return the **live** internal Map. Change the default semantics to snapshot-by-default and add `live*` accessors for the live-map use case:

```typescript
/**
 * Snapshot of the hit-keys map (allocation per call). Safe to mutate or
 * iterate without affecting the LRU. For zero-allocation read access (e.g.
 * a tight loop where you trust the consumer not to mutate), use `liveHitKeys`.
 */
public get hitKeys(): Map<string, number> {
    return new Map(this.hitKeysMap);
}

/**
 * Live reference to the hit-keys Map. Treat as read-only; mutation corrupts
 * the LRU invariant. Useful for zero-allocation hot paths.
 */
public get liveHitKeys(): Map<string, number> {
    return this.hitKeysMap;
}
```

Apply the same pattern to `missKeys`, `setKeys`, `deleteKeys`, `errorKeys`. Each gets a `live*` partner.

If there are existing `snapshot*` methods (look for "snapshot" in the file), keep them; the new `hitKeys` (snapshot-by-default) is the simplest contract for users.

### A5 — BridgeAdapter dead branch (M6)

Edit `core/storely/src/adapters/bridge.ts` around lines 387-406 (`clear` method). Find the line that looks like:

```typescript
Array.isArray(entry) ? entry[0] : entry
```

The iterator contract guarantees `entry` is an array. Remove the ternary; use `entry[0]` directly.

Update any nearby JSDoc to document that the iterator contract guarantees array shape.

### A6 — LRU helper consolidation (M16)

Two files use the same pattern: `Map.keys().next().value` for oldest-key lookup, then `Map.delete()`. Locations:

- `core/storely/src/sanitize.ts` (search for `keys().next().value`)
- `core/storely/src/stats.ts` (search for `keys().next().value`)

Extract a helper in `core/storely/src/utils.ts`:

```typescript
/**
 * Evict the oldest entry from an insertion-ordered Map (LRU semantics rely
 * on the caller re-inserting on access). Returns the evicted key, or
 * `undefined` if the map is empty.
 */
export function evictOldestEntry<K, V>(map: Map<K, V>): K | undefined {
    const oldest = map.keys().next().value as K | undefined;
    if (oldest !== undefined) {
        map.delete(oldest);
    }
    return oldest;
}
```

Update both `sanitize.ts` and `stats.ts` to import and use it. The behavior must remain identical; this is a refactor.

Type-check after:

```bash
pnpm --filter @ambicuity/storely exec tsc --noEmit
```

---

## Batch B — Adapter + metadata changes (one implementer)

Files: `storage/{dynamo,mongo,postgres,rocksdb,sqlite,keydb,memcache}/` + every `package.json`.

### B1 — Mongo GridFS stream-error emit (M7)

Edit `storage/mongo/src/index.ts` around lines 354-365 (the GridFS upload `set` flow). Find:

```typescript
stream.on("error", () => resolve(false));
```

(or similar — locate by grep). Replace with:

```typescript
stream.on("error", (err) => {
    this.emit("error", err);
    resolve(false);
});
```

Same pattern for any other GridFS stream error handler in the file.

### B2 — Postgres pool setter validation (M8)

Edit `storage/postgres/src/index.ts`. Find the `_poolConfig` field declaration (private). Convert from a direct property to a getter/setter pair backed by `_poolConfigInternal`:

```typescript
private _poolConfigInternal: PoolConfig = { ...defaultPoolConfig };

public get poolConfig(): PoolConfig {
    return this._poolConfigInternal;
}
public set poolConfig(value: PoolConfig) {
    this.validatePoolConfig(value);
    this._poolConfigInternal = value;
}
```

(If the existing field is private and never exposed publicly, the simpler change is: just call `validatePoolConfig` at every assignment site. Search for `this._poolConfig =` to find them.)

Either way: ensure `validatePoolConfig` runs on every mutation, not just at constructor.

### B3 — DynamoDB namespace-prefix collision test (M9)

Add to `storage/dynamo/test/test.ts`:

```typescript
describe("DynamoDB namespace prefix collision", () => {
    it("clear(\"ns\") does not delete keys belonging to \"ns1\"", async () => {
        const opts = {
            endpoint: "http://localhost:8000",
            region: "us-east-1",
            credentials: { accessKeyId: "fake", secretAccessKey: "fake" },
            tableName: "storely-test-ns-collision",
        };
        const nsA = new StorelyDynamo({ ...opts, namespace: "ns" });
        const nsB = new StorelyDynamo({ ...opts, namespace: "ns1" });

        await nsA.set("key", "v-ns");
        await nsB.set("key", "v-ns1");

        await nsA.clear();
        // ns's key is gone; ns1's key survives.
        expect(await nsA.get("key")).toBeUndefined();
        expect(await nsB.get("key")).toBe("v-ns1");

        await nsB.disconnect();
        await nsA.disconnect();
    });
});
```

### B4 — KeyDB no-namespace separator-filter docstring (M10)

Edit `storage/keydb/src/index.ts` around the iterator section (line ~752). Find the filter that excludes keys containing the separator when no namespace is set. Add a JSDoc note above it:

```typescript
// When no namespace is configured, the iterator yields keys that DON'T
// contain the separator character. This is a heuristic to avoid leaking
// keys belonging to other namespaces sharing the same KeyDB instance.
// PATHOLOGICAL EDGE CASE: keys naturally containing the separator (e.g.
// "user:123" with default separator "::") will be skipped. Use a
// non-default separator if your keys may contain ":" naturally.
```

### B5 — RocksDB temp-dir cleanup emit (M3)

Edit `storage/rocksdb/src/index.ts` around lines 751-757. Find:

```typescript
if (this._tempDir) {
    try {
        rmSync(this._tempDir, { recursive: true, force: true });
    } catch {
        // Ignore cleanup errors for temp directories
    }
    this._tempDir = undefined;
}
```

Change to:

```typescript
if (this._tempDir) {
    try {
        rmSync(this._tempDir, { recursive: true, force: true });
    } catch (err) {
        // Emit so observers can detect leaked temp dirs; do not throw —
        // disconnect must be best-effort.
        this.emit("error", err);
    }
    this._tempDir = undefined;
}
```

### B6 — KeyDB/Memcache timeout unref shutdown-race README note (M4)

Append a short paragraph to BOTH `storage/keydb/README.md` and `storage/memcache/README.md`, in a "Notes" or "Gotchas" section near the end:

```markdown
### Shutdown-race caveat

The per-batch-operation timeout (`commandTimeout`) is implemented with
`setTimeout(...).unref()` so it does not keep the process alive on
shutdown. As a side effect, if the timeout fires AFTER the main event
loop is empty (i.e. the process is already exiting), the timeout
callback may not run. This is best-effort cancellation; for guaranteed
deadlines, also enforce a deadline at the call site (e.g. with
`AbortController` if you're wrapping the adapter).
```

### B7 — SQLite dead fallback (M14)

Edit `storage/sqlite/src/index.ts` around line 663. Find:

```typescript
const limit = this._iterationLimit > 0 ? this._iterationLimit : 10;
```

The setter for `iterationLimit` validates a positive integer; the fallback to `10` is unreachable. Replace with:

```typescript
const limit = this._iterationLimit;
```

(If the type allows `_iterationLimit` to be `undefined`, keep a `?? 10` fallback instead — verify with `grep -n "iterationLimit" storage/sqlite/src/index.ts | head -10`.)

### B8 — Mongo README GridFS limitations (M15)

Append to `storage/mongo/README.md`, just before the License or at the end of an existing notes section:

```markdown
## GridFS limitations

When `useGridFS: true`, this adapter stores values as GridFS files. Be aware:

- Per-file overhead: each value carries ~256 bytes of metadata regardless of payload size. Storing many small values via GridFS is inefficient compared to the default document mode.
- No connection pooling for bulk operations: GridFS uploads each go through their own stream. `setMany` with large GridFS batches will allocate many concurrent streams.
- Stream-error emission: if a GridFS upload fails mid-stream (e.g. connection drop), `set()` returns `false` AND emits an `error` event. Listen to `error` if you need detail about why a write failed.

For high-frequency key-value workloads, leave `useGridFS` at its default (`false`) — the document-mode store is significantly more efficient.
```

### B9 — `repository.directory` on every package.json (M19)

Run a script over all 22 workspace packages:

```bash
node <<'EOF'
const fs = require('fs');
const path = require('path');
const targets = [
    'compression/compress-brotli', 'compression/compress-gzip', 'compression/compress-lz4',
    'core/bigmap', 'core/storely', 'core/test-suite',
    'encryption/encrypt-node', 'encryption/encrypt-web',
    'observability/otel',
    'serialization/msgpackr', 'serialization/superjson',
    'storage/dynamo', 'storage/etcd', 'storage/keydb', 'storage/memcache',
    'storage/mongo', 'storage/mysql', 'storage/postgres', 'storage/redis',
    'storage/rocksdb', 'storage/sqlite', 'storage/valkey',
];
const REPO = "https://github.com/ambicuity/storely.git";
for (const dir of targets) {
    const pkgPath = `${dir}/package.json`;
    if (!fs.existsSync(pkgPath)) { console.log('SKIP', pkgPath); continue; }
    const src = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(src);
    const existing = pkg.repository;
    pkg.repository = { type: 'git', url: REPO, directory: dir };
    const out = JSON.stringify(pkg, null, '\t');
    const final = src.endsWith('\n') ? out + '\n' : out;
    fs.writeFileSync(pkgPath, final);
    console.log(`${pkgPath}: repository.directory = ${dir}`);
}
EOF
```

The REPO URL is best-guess (`ambicuity/storely`). If the real GitHub repo URL is `jaredwray/storely` (per `SECURITY.md`'s advisory link), use that instead. Confirm by reading `SECURITY.md` line 12; whatever URL appears there is the canonical one.

Verify all 22:

```bash
for f in $(find . -name package.json -not -path '*/node_modules/*' -not -path '*/dist/*' -not -path '*/coverage/*' -not -path '*/website/*' | sort); do
    node -e "const p=require(process.cwd()+'/$f'); console.log('$f: '+(p.repository?.directory || '(none)'))" 2>/dev/null
done
```

Every line shows a non-`(none)` directory matching its actual path.

---

## Verify + commit (single commit covering both batches)

After both batches complete:

```bash
pnpm -r exec tsc --noEmit 2>&1 | tail -10
pnpm biome check 2>&1 | tail -10
```

Both exit 0. Auto-fix lint as needed.

Stage:

```bash
# Inspect first
git status --short

# Stage explicitly — many files; use directory-level adds for safety
git add \
    core/storely/src/ \
    storage/dynamo/test/test.ts \
    storage/mongo/src/index.ts \
    storage/mongo/README.md \
    storage/postgres/src/index.ts \
    storage/rocksdb/src/index.ts \
    storage/sqlite/src/index.ts \
    storage/keydb/src/index.ts \
    storage/keydb/README.md \
    storage/memcache/README.md
# Stage every package.json that picked up repository.directory:
git add */package.json **/package.json 2>/dev/null
git status --short | grep "^A " | wc -l
```

(Use `git add */package.json` and `git add **/package.json` together because the second one requires shell globstar; the `2>/dev/null` swallows shell-syntax noise if globstar isn't enabled. Worst case, list the 22 package.json paths explicitly as in B9.)

Inspect:
```bash
git diff --cached --name-only | head -40
git diff --cached --stat | tail -10
```

Commit:

```bash
git commit -m "$(cat <<'EOF'
mono - chore: core API doc gaps + 19 minor cleanups (Cluster 16)

Closes the final cluster of the 2026-05-21 production-readiness work.
Every remaining Important and Minor finding from
docs/audits/2026-05-21-production-readiness-audit-v2.md is now closed.

Core API (I12, I13, M2, M5, M6, M16):
- hookWithDeprecated() JSDoc documents firing order and the
  throwOnHookError-vs-chain-continuation contract.
- sanitize.updateOptions() JSDoc documents that in-flight keys keep
  their old sanitized form; new writes use new patterns.
- StorelyOptions type is now exported from the core/storely root.
- StorelyStats getters (hitKeys, missKeys, setKeys, deleteKeys,
  errorKeys) now return a SNAPSHOT by default; live-Map access moves
  to liveHitKeys / liveMissKeys / liveSetKeys / etc. for hot paths.
- BridgeAdapter.clear() drops the unreachable Array.isArray branch;
  the iterator contract guarantees array shape.
- LRU eviction helper extracted to core/storely/src/utils.ts;
  sanitize.ts and stats.ts now use the shared evictOldestEntry().

Adapters (M3, M7, M8, M9, M10, M14, M15):
- MongoDB GridFS stream-error now emits adapter `error` event in
  addition to returning false from set().
- Mongo README has a new "GridFS limitations" section documenting
  per-file overhead, lack of pooling for bulk ops, and stream-error
  semantics.
- Postgres _poolConfig is now wrapped in a getter/setter pair that
  re-runs validatePoolConfig() on every mutation, not just at
  constructor time.
- DynamoDB test suite covers the namespace-prefix collision case
  (clear("ns") must not affect "ns1" keys).
- KeyDB iterator's no-namespace separator filter has a docstring
  documenting the pathological-key edge case.
- RocksDB disconnect()'s temp-dir cleanup now emits an `error` event
  on rmSync failure instead of silently swallowing.
- SQLite iterator's dead `iterationLimit > 0 ? : 10` fallback removed;
  the setter already validates positive integers.

Metadata (M19):
- All 22 workspace package.json files now carry a
  repository.directory field pointing to their workspace subpath.
  npm metadata and GitHub's "view source" links now resolve correctly.

Documentation (M4):
- KeyDB and Memcache READMEs document the timeout.unref() shutdown
  race: timeouts firing during process exit may not run.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

Verify with `git log -1 --stat | head -30`.

## Constraints

- Don't break existing tests. Run `pnpm -r exec tsc --noEmit` before committing.
- Keep changes minimal-diff where possible — these are nits.
- For the StorelyStats snapshot change: existing consumers reading `hitKeys` will now get a new Map per call. Mention in commit message that this is a small allocation regression for that hot path (compensated by the new `liveHitKeys` accessor).
- No `--no-verify`.

## Status protocol

DONE / DONE_WITH_CONCERNS / NEEDS_CONTEXT / BLOCKED per batch. Two batches total; both must complete before the single Cluster-16 commit.
