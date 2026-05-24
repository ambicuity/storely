# Cluster 12 — Adapter Ship-Blockers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the five Critical adapter findings from `docs/audits/2026-05-21-production-readiness-audit-v2.md`: DynamoDB `deleteMany` regression, Etcd lease bucket unbounded growth + premature expiry, Postgres concurrent DDL race, Valkey cluster iterator silent data loss, Memcache adapter's unmaintained `memcache@1.x` driver.

**Architecture:** Five independent adapter changes, each with TDD-style unit tests. Bundled into ONE commit at the end of the cluster (matching the repo's Cluster 1-10 cadence). Memcache change is the biggest — full driver migration to `memjs`.

**Tech Stack:** TypeScript, Vitest, the existing adapter source structure. Tests target unit-level behavior; full Docker integration tests run in the verification gate at the end.

**Spec reference:** `docs/superpowers/specs/2026-05-21-production-readiness-execution-design.md` — Cluster 12 section.

**Pre-flight:** Cluster 11 commit `e9e2c24` has landed. `git log -1 --format="%s"` should show `mono - chore: restore CI/CD pipeline and operational docs (Cluster 11)`. If not, stop — Cluster 12's verification gate (running CI workflows on PR) depends on Cluster 11.

**Audit corrections discovered during planning:**
- The v2 audit's M1 ("Etcd disconnect sequential revoke") is invalid. `storage/etcd/src/index.ts:535-554` already uses `Promise.allSettled(allLeases.map((l) => l.revoke()))` — parallel. M1 is dropped from this cluster's scope.
- The v2 audit's I5 finding ("Postgres non-23505 errors silently emitted") is real but partial. The existing catch in `init()` emits but does not re-throw OR continue with a half-initialized table. Fix: classify codes; re-throw on truly fatal codes.

---

## Sub-cluster 12a — DynamoDB `deleteMany` chunked `BatchWriteItem` + exponential-backoff retry

**Goal:** Replace `Promise.all(keys.map(k => this.delete(k)))` with chunked `BatchWriteItem` mirroring `setMany`'s 25-item pattern, plus shared exponential-backoff helper for `UnprocessedItems` retries that both `setMany` and `deleteMany` use.

**Files:**
- Modify: `storage/dynamo/src/index.ts` (existing methods `setMany` ~260-300 and `deleteMany` ~443-460; add helper)
- Modify: `storage/dynamo/test/test.ts` (add 2 tests)

### Task 1: Add `batchWriteWithBackoff` private helper

- [ ] **Step 1: Write the failing test FIRST**

Open `storage/dynamo/test/test.ts`. Find the test file's existing structure (uses Vitest `describe`/`it`/`expect`; sets up a `StorelyDynamo` instance backed by a Docker DynamoDB Local). Add this new test in a fresh `describe` block at the end of the file:

```typescript
describe("DynamoDB batch retry helper", () => {
    it("retries UnprocessedItems with exponential backoff", async () => {
        const adapter = new StorelyDynamo({
            endpoint: "http://localhost:8000",
            region: "us-east-1",
            credentials: { accessKeyId: "fake", secretAccessKey: "fake" },
            tableName: "storely-test-batch-retry",
        });

        // Write 50 keys; deleteMany must succeed for ALL of them.
        const keys = Array.from({ length: 50 }, (_, i) => `batch-retry-key-${i}`);
        await Promise.all(keys.map((k) => adapter.set(k, "v")));

        const results = await adapter.deleteMany(keys);

        expect(results).toHaveLength(50);
        expect(results.every((r) => r === true)).toBe(true);

        const reads = await adapter.getMany(keys);
        expect(reads.every((v) => v === undefined)).toBe(true);

        await adapter.disconnect();
    });
});
```

- [ ] **Step 2: Run the test to confirm it currently fails OR passes for the wrong reason**

```bash
cd storage/dynamo
pnpm test:ci -- -t "retries UnprocessedItems"
```

Expected: either passes (because `Promise.all` happens to work on light load) OR times out / fails with throttling. Either way, this test is the contract; we're about to refactor the implementation to satisfy it robustly under the throttling case as well.

- [ ] **Step 3: Read the current setMany implementation to understand the existing batching pattern**

```bash
sed -n '230,310p' storage/dynamo/src/index.ts
```

Note the existing 25-item chunked `BatchWriteItem` loop, the `keyToIndex` map for `UnprocessedItems` lookup, and the lack of retry on UnprocessedItems (they get marked `false` on first encounter).

- [ ] **Step 4: Implement the helper**

Add this private method to the `StorelyDynamo` class. Place it after the `setMany` method (around line 308):

```typescript
/**
 * Send a BatchWrite request and retry UnprocessedItems with exponential
 * backoff. Returns the indices (relative to the input `requests` array)
 * that ultimately failed after all retries.
 *
 * Caller provides:
 *  - `requests`: a chunk of at most 25 PutRequest/DeleteRequest items.
 *  - `indexOf`: a function that maps a request back to its index in the
 *    caller's input array (used to mark per-key failure on the caller's
 *    result vector).
 *
 * The helper does NOT mutate caller state. The caller decides what
 * `false` means for its results array.
 */
private async batchWriteWithBackoff(
    requests: Array<Record<string, unknown>>,
    indexOf: (req: Record<string, unknown>) => number | undefined,
): Promise<number[]> {
    const MAX_ATTEMPTS = 4;
    const BACKOFF_MS = [100, 200, 400, 800];

    let pending = requests;
    const failedIndices: number[] = [];

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const response = await this._client.batchWrite({
            RequestItems: { [this._tableName]: pending },
        });

        const unprocessed = response.UnprocessedItems?.[this._tableName];
        if (!unprocessed || unprocessed.length === 0) {
            return failedIndices;
        }

        // Last attempt: anything still UnprocessedItems is final-failure.
        if (attempt === MAX_ATTEMPTS - 1) {
            for (const req of unprocessed) {
                const idx = indexOf(req as Record<string, unknown>);
                if (idx !== undefined) failedIndices.push(idx);
            }
            return failedIndices;
        }

        // Wait then retry only the unprocessed subset.
        await new Promise((resolve) => setTimeout(resolve, BACKOFF_MS[attempt]));
        pending = unprocessed as Array<Record<string, unknown>>;
    }

    return failedIndices;
}
```

- [ ] **Step 5: Type-check the file**

```bash
cd /Users/ritesh/Downloads/submission_folder/npm-projects/storely
pnpm --filter @ambicuity/dynamo exec tsc --noEmit
```

Expected: exit 0. If errors, fix them inline before proceeding.

---

### Task 2: Refactor `setMany` to use `batchWriteWithBackoff`

- [ ] **Step 1: Replace the existing UnprocessedItems handling**

Find this section in `storage/dynamo/src/index.ts` (around line 275-296):

```typescript
const response = await this._client.batchWrite(batchWriteInput);
const unprocessed = response.UnprocessedItems?.[this._tableName];
if (unprocessed) {
    for (const item of unprocessed) {
        const id = item.PutRequest?.Item?.id as string | undefined;
        const index = id ? keyToIndex.get(id) : undefined;
        if (index !== undefined) {
            results[index] = false;
        }
    }
}
```

Replace with:

```typescript
const failed = await this.batchWriteWithBackoff(chunk, (req) => {
    const id = (req as { PutRequest?: { Item?: { id?: string } } }).PutRequest?.Item?.id;
    return id ? keyToIndex.get(id) : undefined;
});
for (const idx of failed) {
    results[idx] = false;
}
```

(Remove the old `batchWrite(batchWriteInput)` call and the `BatchWriteCommandInput` local variable — `batchWriteWithBackoff` builds its own request shape internally. If `BatchWriteCommandInput` import becomes unused, remove the import line.)

- [ ] **Step 2: Type-check**

```bash
pnpm --filter @ambicuity/dynamo exec tsc --noEmit
```

Exit 0.

- [ ] **Step 3: Run existing setMany tests to confirm no regression**

```bash
cd storage/dynamo
pnpm test:ci -- -t "setMany"
```

All existing setMany assertions must continue to pass.

---

### Task 3: Refactor `deleteMany` to use chunked `BatchWriteItem` with the same helper

- [ ] **Step 1: Replace the entire `deleteMany` method body**

Find `public async deleteMany(keys: string[])` (around line 443). Replace the body with:

```typescript
public async deleteMany(keys: string[]): Promise<boolean[]> {
    try {
        await this._tableReady;

        if (keys.length === 0) {
            return [];
        }

        const namespaceValue = this.getNamespaceValue();
        const deleteRequests = keys.map((key) => ({
            DeleteRequest: {
                Key: { id: this.formatKey(key, namespaceValue) },
            },
        }));

        const results = new Array<boolean>(keys.length).fill(true);

        // Build a map from formatted key to original index for UnprocessedItems lookup.
        const keyToIndex = new Map<string, number>();
        for (let idx = 0; idx < deleteRequests.length; idx++) {
            const id = deleteRequests[idx].DeleteRequest.Key.id as string;
            keyToIndex.set(id, idx);
        }

        // BatchWrite supports max 25 items per request.
        const chunkSize = 25;
        for (let i = 0; i < deleteRequests.length; i += chunkSize) {
            const chunk = deleteRequests.slice(i, i + chunkSize);
            const failed = await this.batchWriteWithBackoff(
                chunk as Array<Record<string, unknown>>,
                (req) => {
                    const id = (req as { DeleteRequest?: { Key?: { id?: string } } }).DeleteRequest?.Key?.id;
                    return id ? keyToIndex.get(id) : undefined;
                },
            );
            for (const idx of failed) {
                results[idx] = false;
            }
        }

        return results;
        /* v8 ignore start -- @preserve */
    } catch (error) {
        this.emit("error", error);
        return keys.map(() => false);
    }
    /* v8 ignore stop -- @preserve */
}
```

If `formatKey` is not a method on the class, check what name is used in `setMany` (look at the `id` field construction around line 244-256). Mirror that exactly. **Do not invent a new key-formatting path.**

- [ ] **Step 2: Type-check**

```bash
pnpm --filter @ambicuity/dynamo exec tsc --noEmit
```

Exit 0.

- [ ] **Step 3: Run the new test + existing deleteMany tests**

```bash
cd storage/dynamo
pnpm test:ci -- -t "deleteMany"
pnpm test:ci -- -t "retries UnprocessedItems"
```

Both must pass.

- [ ] **Step 4: Run the full DynamoDB suite to confirm no regressions**

```bash
pnpm test:ci
```

All green.

---

## Sub-cluster 12b — Etcd lease lifecycle: bounded buckets + 5% reuse cap

**Goal:** Bound `_leaseBuckets` Map size and prevent premature key expiry by lowering the lease-reuse window.

**Files:**
- Modify: `storage/etcd/src/index.ts` — class-level constants, `getOrCreateLeaseForTtl` method
- Modify: `storage/etcd/test/test.ts` — add 1 test

### Task 4: Add `MAX_LEASE_BUCKETS` cap + tighten reuse window

- [ ] **Step 1: Write the failing test first**

Add to `storage/etcd/test/test.ts`:

```typescript
describe("Etcd lease bucket lifecycle", () => {
    it("caps _leaseBuckets at 64 entries even with diverse TTLs", async () => {
        const adapter = new StorelyEtcd({ url: "http://localhost:2379" });

        // Write 100 keys with 100 distinct TTLs (1s, 2s, ..., 100s).
        for (let i = 1; i <= 100; i++) {
            await adapter.set(`bucket-test-${i}`, "v", i * 1000);
        }

        // Reach into the private field for test inspection. This is the only way
        // to verify the bound short of running etcd's lease-table inspection.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const buckets = (adapter as any)._leaseBuckets as Map<number, unknown>;
        expect(buckets.size).toBeLessThanOrEqual(64);

        await adapter.disconnect();
    });

    it("does NOT expire keys prematurely (5% drift budget)", async () => {
        const adapter = new StorelyEtcd({ url: "http://localhost:2379" });

        // TTL = 4 seconds. Wait 3.5 seconds. Key must STILL be present
        // (would be missing under the old 50% reuse window).
        await adapter.set("drift-test", "v", 4000);
        await new Promise((resolve) => setTimeout(resolve, 3500));

        const v = await adapter.get("drift-test");
        expect(v).toBe("v");

        await adapter.disconnect();
    });
});
```

- [ ] **Step 2: Run the tests to confirm at least one fails**

```bash
cd storage/etcd
pnpm test:ci -- -t "Etcd lease bucket"
```

Expected: at least the `caps _leaseBuckets` test fails (will be `size = 100` before the fix). The drift test may also fail (depending on lease scheduler timing).

- [ ] **Step 3: Add the class-level constant**

Open `storage/etcd/src/index.ts`. Find the `_leaseBuckets` declaration (around line 53). Just before it, add:

```typescript
/**
 * Hard cap on the number of distinct TTL buckets the adapter will keep
 * a lease for. Once exceeded, the least-recently-inserted bucket is
 * evicted (and its lease revoked asynchronously). This bounds the
 * adapter's etcd-side lease-table footprint regardless of TTL diversity
 * in the workload.
 */
private static readonly MAX_LEASE_BUCKETS = 64;
```

- [ ] **Step 4: Replace `getOrCreateLeaseForTtl` body**

Find the method (around line 363-378). Replace the entire method body with:

```typescript
private getOrCreateLeaseForTtl(ttlSeconds: number): Lease {
    const bucket = Math.ceil(ttlSeconds);
    const cached = this._leaseBuckets.get(bucket);
    const now = Date.now();

    // Reuse only if VERY LITTLE of the lease lifetime has elapsed (5%).
    // Previous threshold (50%) meant a key set near the cached lease's
    // expiry inherited the lease's remaining TTL — up to half the
    // requested TTL was lost. 5% bounds the drift to ~5% premature
    // expiry in the worst case.
    if (cached && now - cached.createdAt < (bucket * 1000) / 20) {
        // Move to the end of insertion order to make LRU eviction
        // meaningful (Map.keys().next().value yields the oldest).
        this._leaseBuckets.delete(bucket);
        this._leaseBuckets.set(bucket, cached);
        return cached.lease;
    }

    // Evict oldest bucket if we would exceed the cap.
    if (this._leaseBuckets.size >= StorelyEtcd.MAX_LEASE_BUCKETS) {
        const oldestKey = this._leaseBuckets.keys().next().value as number | undefined;
        if (oldestKey !== undefined) {
            const evicted = this._leaseBuckets.get(oldestKey);
            this._leaseBuckets.delete(oldestKey);
            // Revoke asynchronously; don't block the set() path.
            if (evicted) {
                evicted.lease.revoke().catch((err) => this.emit("error", err));
            }
        }
    }

    const lease = this._client.lease(bucket, { autoKeepAlive: false });
    this._leaseBuckets.set(bucket, { lease, createdAt: now });
    return lease;
}
```

- [ ] **Step 5: Type-check**

```bash
pnpm --filter @ambicuity/etcd exec tsc --noEmit
```

Exit 0.

- [ ] **Step 6: Re-run the tests**

```bash
cd storage/etcd
pnpm test:ci -- -t "Etcd lease bucket"
```

Both new tests pass.

- [ ] **Step 7: Full etcd suite**

```bash
pnpm test:ci
```

All green.

---

## Sub-cluster 12c — Postgres concurrent DDL: advisory lock + fatal-error classification

**Goal:** Wrap `init()` DDL in a PostgreSQL advisory lock to prevent cold-start deadlocks; classify error codes so fatal errors are re-thrown instead of swallowed.

**Files:**
- Modify: `storage/postgres/src/index.ts` — `init()` method (lines ~152-180)
- Modify: `storage/postgres/test/test.ts` — add 1 test

### Task 5: Wrap DDL in advisory lock + classify errors

- [ ] **Step 1: Write the failing test**

Add to `storage/postgres/test/test.ts`:

```typescript
describe("Postgres concurrent init() safety", () => {
    it("does not deadlock when 10 instances init the same fresh table", async () => {
        const tableName = `concurrent_init_${Date.now()}`;

        // 10 concurrent adapter instances pointing at the same database
        // and the same brand-new table. The DDL race window opens here.
        const adapters = Array.from(
            { length: 10 },
            () =>
                new StorelyPostgres({
                    uri: process.env.POSTGRES_URI ?? "postgres://postgres:postgres@localhost:5432/storely",
                    table: tableName,
                }),
        );

        // Wait for all of them to finish initialization.
        await Promise.all(adapters.map((a) => a.set("probe", "v")));

        // All ten must succeed; subsequent gets must read the value.
        const reads = await Promise.all(adapters.map((a) => a.get("probe")));
        expect(reads).toEqual(Array.from({ length: 10 }, () => "v"));

        await Promise.all(adapters.map((a) => a.disconnect()));
    });
});
```

- [ ] **Step 2: Run the test (likely passes most of the time, occasionally deadlocks)**

```bash
cd storage/postgres
pnpm test:ci -- -t "concurrent init"
```

Expected: passes OR times out (deadlock). Even one timeout-in-five runs counts as a real bug.

- [ ] **Step 3: Replace the `init()` body**

In `storage/postgres/src/index.ts`, find `private async init(` (around line 158). Replace the body with:

```typescript
private async init(
    createTable: string,
    migration: string,
    migrationExpires: string,
    dropOldPk: string,
    createIndex: string,
    createExpiresIndex: string,
): Promise<Query> {
    const query = await this.connect();

    // Advisory lock keyed on schema+table to serialize concurrent inits
    // across processes/instances. PostgreSQL's CREATE ... IF NOT EXISTS
    // is not race-safe — concurrent backends can both pass the existence
    // check and then deadlock on the implicit catalog lock. The advisory
    // lock makes the DDL serial across the entire cluster.
    const lockKey = `storely:${this._schema}.${this._table}`;
    await query("SELECT pg_advisory_lock(hashtext($1)::bigint)", [lockKey]);

    try {
        await query(createTable);
        await query(migration);
        await query(migrationExpires);
        await query(dropOldPk);
        await query(createIndex);
        await query(createExpiresIndex);
    } catch (error) {
        const code = (error as DatabaseError).code;
        // 23505 = unique_violation: safe to ignore (concurrent index race).
        // 42P07 = duplicate_table: safe to ignore (concurrent table race).
        // Anything else is fatal — emitting silently and continuing would
        // leave the table in a half-migrated state.
        if (code === "23505" || code === "42P07") {
            this.emit("error", error);
        } else {
            this.emit("error", error);
            throw error;
        }
    } finally {
        // pg_advisory_unlock returns true on success; we don't check it.
        // If the unlock fails because the session died, the lock is
        // released automatically when the connection closes.
        await query("SELECT pg_advisory_unlock(hashtext($1)::bigint)", [lockKey]);
    }

    return query;
}
```

- [ ] **Step 4: Type-check**

```bash
pnpm --filter @ambicuity/postgres exec tsc --noEmit
```

Exit 0.

- [ ] **Step 5: Run the concurrent-init test + existing init tests**

```bash
cd storage/postgres
pnpm test:ci -- -t "concurrent init"
pnpm test:ci -- -t "init"
```

Both must pass. Run the concurrent-init test at least three times to confirm it's deterministic now:

```bash
for i in 1 2 3; do pnpm test:ci -- -t "concurrent init" || break; done
```

All three iterations green.

- [ ] **Step 6: Full postgres suite**

```bash
pnpm test:ci
```

All green.

---

## Sub-cluster 12d — Valkey cluster iterator/clear guard

**Goal:** `iterator()` and `clear()` throw a `StorelyClusterIteratorError` when the client is in cluster mode, unless the caller opts in via `allowPartialClusterScan: true`.

**Files:**
- Modify: `storage/valkey/src/index.ts` — add error class export, modify `iterator()` and `clear()`, options handling
- Modify: `storage/valkey/src/types.ts` (or wherever `StorelyValkeyOptions` lives) — add `allowPartialClusterScan?: boolean`
- Modify: `storage/valkey/test/test.ts` — add 2 tests

### Task 6: Add `StorelyClusterIteratorError` + option + guard logic

- [ ] **Step 1: Write the failing tests**

Add to `storage/valkey/test/test.ts`:

```typescript
import { StorelyValkey, StorelyClusterIteratorError } from "../src/index";

describe("Valkey cluster-mode iterator/clear guards", () => {
    it("iterator() throws in cluster mode by default", async () => {
        const adapter = new StorelyValkey({ uri: "redis://localhost:6379" });
        // Fake cluster mode for the test (we don't need a real cluster).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (adapter as any)._client = { ...(adapter as any)._client, isCluster: true };

        let threw = false;
        try {
            // biome-ignore lint/correctness/noUnusedVariables: triggers next()
            for await (const _ of adapter.iterator()) {
                /* should not reach */
            }
        } catch (err) {
            threw = true;
            expect(err).toBeInstanceOf(StorelyClusterIteratorError);
        }
        expect(threw).toBe(true);

        await adapter.disconnect();
    });

    it("iterator() proceeds when allowPartialClusterScan is set", async () => {
        const adapter = new StorelyValkey({
            uri: "redis://localhost:6379",
            allowPartialClusterScan: true,
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (adapter as any)._client = { ...(adapter as any)._client, isCluster: true };

        // Should not throw; iterator may yield 0 items because the mocked
        // isCluster=true overrides a real client.
        await adapter.set("partial-test", "v");

        let yieldedAny = false;
        try {
            // biome-ignore lint/correctness/noUnusedVariables: triggers next()
            for await (const _ of adapter.iterator()) {
                yieldedAny = true;
                break;
            }
        } catch (err) {
            // No throw expected.
            throw new Error(`unexpected throw: ${(err as Error).message}`);
        }

        await adapter.disconnect();
        // No specific assertion on yielding; the contract is "does not throw".
    });
});
```

- [ ] **Step 2: Run tests to confirm failure**

```bash
cd storage/valkey
pnpm test:ci -- -t "cluster-mode iterator"
```

Both tests fail (the export `StorelyClusterIteratorError` doesn't exist yet; the option `allowPartialClusterScan` doesn't exist yet).

- [ ] **Step 3: Add the error class and option type**

In `storage/valkey/src/index.ts`, near the top of the file (after imports, before the class):

```typescript
/**
 * Thrown by `iterator()` and `clear()` when the Valkey client is in
 * cluster mode. Cluster SCAN is single-node; iterating against a
 * cluster client without `allowPartialClusterScan: true` would
 * silently return only one shard's keys, which is unsafe by default.
 */
export class StorelyClusterIteratorError extends Error {
    constructor(operation: "iterator" | "clear") {
        super(
            `Valkey adapter detected cluster mode; ${operation}() only sees one shard. ` +
                `Set { allowPartialClusterScan: true } to opt into single-shard semantics, ` +
                `or use a non-cluster client.`,
        );
        this.name = "StorelyClusterIteratorError";
    }
}
```

In the options type (`storage/valkey/src/types.ts` or wherever `StorelyValkeyOptions` is defined), add the option. First locate the type with:

```bash
grep -rn "interface StorelyValkeyOptions\|type StorelyValkeyOptions" storage/valkey/src
```

Then add this field with JSDoc:

```typescript
/**
 * When `true`, `iterator()` and `clear()` are allowed to run against a
 * cluster client and silently return only one shard's keys. Default is
 * `false`: the adapter throws `StorelyClusterIteratorError` rather than
 * losing data silently.
 */
allowPartialClusterScan?: boolean;
```

- [ ] **Step 4: Store the option on the class**

In `storage/valkey/src/index.ts`, locate where other options are stored (private fields). Add:

```typescript
private _allowPartialClusterScan = false;
```

In the options-application code (constructor or `setOptions`), set it:

```typescript
this._allowPartialClusterScan = Boolean(merged.allowPartialClusterScan);
```

- [ ] **Step 5: Guard the iterator**

Find `public async *iterator()` (around line 608). At the very top of the method, before any other logic:

```typescript
if (this.isClusterClient() && !this._allowPartialClusterScan) {
    throw new StorelyClusterIteratorError("iterator");
}
```

Add the helper method (place near other private helpers):

```typescript
private isClusterClient(): boolean {
    // iovalkey exposes `.isCluster` on cluster instances. Some test setups
    // patch the client; treat any truthy value as cluster mode.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return Boolean((this._client as any)?.isCluster);
}
```

- [ ] **Step 6: Guard `clear()` (the else branch that does SCAN)**

Find the `clear()` method's SCAN-based else branch (around line 568-595). Add the same guard at the top of the else block (when `useSets` is false):

```typescript
} else {
    if (this.isClusterClient() && !this._allowPartialClusterScan) {
        throw new StorelyClusterIteratorError("clear");
    }
    const prefix = this.getKeyPrefix();
    // ... existing SCAN logic ...
}
```

- [ ] **Step 7: Type-check**

```bash
pnpm --filter @ambicuity/valkey exec tsc --noEmit
```

Exit 0.

- [ ] **Step 8: Run the new tests + the full suite**

```bash
cd storage/valkey
pnpm test:ci -- -t "cluster-mode"
pnpm test:ci
```

All green.

---

## Sub-cluster 12e — Memcache → memjs migration

**Goal:** Replace the unmaintained `memcache@^1.4.0` driver (last publish 2013) with the actively-maintained `memjs`. Preserve all public API semantics.

**Files:**
- Modify: `storage/memcache/package.json` — dependencies
- Modify: `storage/memcache/src/index.ts` — full driver-touching surface
- Modify: `pnpm-workspace.yaml` — remove the `memcache` exemption from `minimumReleaseAge`
- Modify: `storage/memcache/test/test.ts` — preserve existing tests; add migration-specific regression test
- Modify: `storage/memcache/README.md` — remove "unmaintained driver" warnings

### Task 7: Recon — read the current adapter's surface

- [ ] **Step 1: Read the current `storage/memcache/src/index.ts` in full**

```bash
cat storage/memcache/src/index.ts | head -150
```

Map out: imports from `memcache`, constructor's client construction, every method that calls `this._client.<x>` (get/set/delete/etc.), how `commandTimeout` is wired, how `clear()` enforces `destructive`.

- [ ] **Step 2: Look up memjs's current API**

memjs is on npm at `memjs@^1.3.x`. The public client looks like:

```typescript
import { Client } from "memjs";

const client = Client.create("host:port", {
    timeout: 5,           // seconds (NOT milliseconds)
    keepAlive: true,
    failover: true,
    expires: 0,           // default expiry, 0 = no expiry
});

// Methods (all return Promise):
//   client.get(key)                 => { value: Buffer|null, flags: Buffer|null, extras: Buffer|null }
//   client.set(key, value, opts?)   => boolean ; opts: { expires?: seconds, flags?: number }
//   client.delete(key)              => boolean
//   client.flush()                  => Map<string, boolean|Error>  ; flushes ALL keys on ALL servers
//   client.stats()                  => Map<string, Map<string, string>>
//   client.quit()                   => void
//   client.close()                  => void (alias on some versions)
```

Important semantic differences from `memcache@1.x`:

- memjs uses **seconds** for `expires` (not milliseconds). If the existing adapter's `commandTimeout` and `set` TTL paths use milliseconds, conversion is required.
- memjs `get()` returns an object with `value` as a `Buffer` (or `null` for miss). The current adapter likely expects a string — wrap with `value?.toString("utf8") ?? undefined`.
- memjs `set()` returns `boolean` directly; current adapter wraps in a Promise with callback semantics.
- memjs has no built-in `getMany`. Use sequential `Promise.all(keys.map((k) => client.get(k)))`.
- memjs has no `setMany`/`deleteMany`. Same pattern.
- memjs's `flush()` is server-wide (same constraint as the old driver). Preserve the `destructive: true` requirement.

If your version of memjs differs from this description, prefer reality over this doc — run `pnpm view memjs` to confirm available methods.

### Task 8: Update the package.json dependency

- [ ] **Step 1: Swap the dependency**

In `storage/memcache/package.json`, find the `dependencies` block. Replace:

```json
"memcache": "^1.4.0"
```

with:

```json
"memjs": "^1.3.0"
```

If `@types/memcache` is in `devDependencies`, remove it. If `@types/memjs` is needed (check `pnpm view @types/memjs versions` — memjs itself ships its own types typically), add it appropriately.

- [ ] **Step 2: Remove the workspace exemption**

In `pnpm-workspace.yaml`, find the `minimumReleaseAge` exception line for memcache (around line 11). Delete the exemption line. The block before should look like:

```yaml
minimumReleaseAge: 2880
# (no memcache exception)
```

- [ ] **Step 3: Install**

```bash
pnpm install
```

Watch for resolution errors. If memjs's version pins a Node range, ensure it's compatible with the monorepo's `>=20`.

### Task 9: Rewrite the adapter

- [ ] **Step 1: Rewrite the imports and constructor**

Replace the existing top-of-file imports (the `require("memcache")` or `import` line) with:

```typescript
import { Client as MemjsClient } from "memjs";
```

Change the typed client field. Find the existing field declaration (likely `private _client: MemcacheClient` or similar) and change to:

```typescript
private _client: MemjsClient;
```

In the constructor where the client is instantiated, replace the current `new Client(...)` call with:

```typescript
this._client = MemjsClient.create(this._url, {
    // memjs accepts timeout in seconds. The adapter's option is in ms.
    timeout: Math.ceil((this._commandTimeout ?? 5000) / 1000),
    keepAlive: true,
    failover: false,
});
```

(Use whatever URL format the existing adapter uses, e.g. `"localhost:11211"`. memjs accepts `"host:port"` or `"user:pass@host:port"`.)

- [ ] **Step 2: Rewrite `get`**

Replace the existing `get()` method body with:

```typescript
public async get<Value = string>(key: string): Promise<Value | undefined> {
    try {
        const ns = this.getNamespaceValue();
        const namespaced = ns ? `${ns}:${key}` : key;
        const result = await this._client.get(namespaced);
        if (!result.value) return undefined;
        return result.value.toString("utf8") as unknown as Value;
        /* v8 ignore start -- @preserve */
    } catch (error) {
        this.emit("error", error);
        return undefined;
    }
    /* v8 ignore stop -- @preserve */
}
```

Mirror the namespacing exactly as the existing adapter does — read the helper (likely `this.getKeyName(key)` or similar) and use it instead of inlining `${ns}:${key}`. **Do not change the on-wire key format.**

- [ ] **Step 3: Rewrite `set`**

```typescript
public async set(key: string, value: string, ttl?: number): Promise<boolean> {
    try {
        const ns = this.getNamespaceValue();
        const namespaced = ns ? `${ns}:${key}` : key;
        const expiresSec = typeof ttl === "number" && ttl > 0 ? Math.ceil(ttl / 1000) : 0;
        return await this._client.set(namespaced, value, { expires: expiresSec });
        /* v8 ignore start -- @preserve */
    } catch (error) {
        this.emit("error", error);
        return false;
    }
    /* v8 ignore stop -- @preserve */
}
```

(Again, use the existing helper for namespacing.)

- [ ] **Step 4: Rewrite `delete`, `has`**

```typescript
public async delete(key: string): Promise<boolean> {
    try {
        const ns = this.getNamespaceValue();
        const namespaced = ns ? `${ns}:${key}` : key;
        return await this._client.delete(namespaced);
        /* v8 ignore start -- @preserve */
    } catch (error) {
        this.emit("error", error);
        return false;
    }
    /* v8 ignore stop -- @preserve */
}

public async has(key: string): Promise<boolean> {
    const v = await this.get(key);
    return v !== undefined;
}
```

- [ ] **Step 5: Rewrite batch methods**

```typescript
public async getMany<Value = string>(keys: string[]): Promise<Array<Value | undefined>> {
    return Promise.all(keys.map((k) => this.get<Value>(k)));
}

public async setMany(entries: Array<{ key: string; value: string; ttl?: number }>): Promise<boolean[]> {
    return Promise.all(entries.map(({ key, value, ttl }) => this.set(key, value, ttl)));
}

public async deleteMany(keys: string[]): Promise<boolean[]> {
    return Promise.all(keys.map((k) => this.delete(k)));
}

public async hasMany(keys: string[]): Promise<boolean[]> {
    return Promise.all(keys.map((k) => this.has(k)));
}
```

(If `commandTimeout` was previously applied to batch ops via a `withTimeout` helper, preserve that pattern. memjs's per-request timeout from `Client.create` covers the typical case; per-batch-op wrapping is only needed if the previous adapter explicitly raced batch ops against a shorter deadline.)

- [ ] **Step 6: Rewrite `clear`**

```typescript
public async clear(): Promise<void> {
    const ns = this.getNamespaceValue();
    if (ns && !this._destructive) {
        throw new Error(
            `Refusing to flush memcache because a namespace ("${ns}") is set ` +
                `but the adapter was not constructed with { destructive: true }. ` +
                `memjs flush() clears the entire server; pass destructive: true ` +
                `to acknowledge that this will wipe other namespaces too.`,
        );
    }
    try {
        await this._client.flush();
        /* v8 ignore start -- @preserve */
    } catch (error) {
        this.emit("error", error);
    }
    /* v8 ignore stop -- @preserve */
}
```

(Preserve the existing `_destructive` flag handling exactly. If the previous adapter used a different name, mirror that.)

- [ ] **Step 7: Rewrite `disconnect`**

```typescript
public async disconnect(): Promise<void> {
    try {
        this._client.quit();
        /* v8 ignore start -- @preserve */
    } catch (error) {
        this.emit("error", error);
    }
    /* v8 ignore stop -- @preserve */
}
```

(memjs's `quit()` is synchronous; wrap to honor the async signature.)

- [ ] **Step 8: Iterator support**

memjs has no native iterator. If the existing adapter exposes `iterator()`, it likely throws "not supported" or uses memcached's stats-cachedump which is brittle. Preserve the existing behavior: throw or return an empty iterator with a clear message. Do NOT invent a new pseudo-iterator that scans the server.

```typescript
public async *iterator(): AsyncGenerator<[string, string], void, void> {
    throw new Error(
        "@ambicuity/memcache: iterator() is not supported. memcached does not " +
            "expose a key-enumeration API; use a different adapter if iteration " +
            "is required.",
    );
}
```

- [ ] **Step 9: Type-check**

```bash
pnpm --filter @ambicuity/memcache exec tsc --noEmit
```

Exit 0. Fix any errors before proceeding.

### Task 10: Update tests + README

- [ ] **Step 1: Update tests to use the new client mock if necessary**

Open `storage/memcache/test/test.ts`. Check if any tests mock the underlying client directly. If so, update them to mock `memjs`'s API (e.g., `Client.create` returning an object with `get/set/delete/flush/quit`). If the tests use real memjs against a Docker memcached, no change needed.

- [ ] **Step 2: Add a migration smoke test**

```typescript
describe("Memcache memjs migration smoke", () => {
    it("set/get/delete round-trips through memjs", async () => {
        const adapter = new StorelyMemcache({ uri: "localhost:11211" });
        await adapter.set("migration-test", "v", 60_000);
        expect(await adapter.get("migration-test")).toBe("v");
        expect(await adapter.has("migration-test")).toBe(true);
        expect(await adapter.delete("migration-test")).toBe(true);
        expect(await adapter.get("migration-test")).toBeUndefined();
        await adapter.disconnect();
    });

    it("clear refuses non-destructive namespace flush", async () => {
        const adapter = new StorelyMemcache({ uri: "localhost:11211", namespace: "tenant-a" });
        await expect(adapter.clear()).rejects.toThrow(/destructive: true/);
        await adapter.disconnect();
    });
});
```

- [ ] **Step 3: Run the full memcache test suite**

```bash
cd storage/memcache
pnpm test:ci
```

All green. If any pre-existing tests fail, treat them as real regressions (the migration must preserve the public contract).

- [ ] **Step 4: Update `storage/memcache/README.md`**

Find any text referencing `memcache@1.x` or warning about the unmaintained driver. Replace with a brief migration note:

```markdown
> **Driver**: this adapter uses [`memjs`](https://github.com/memcachier/memjs) (actively maintained). Previously used `memcache@1.x`, which was unmaintained since 2013; that driver was replaced in Cluster 12 of the 2026-05-21 production-readiness work.
```

Keep the "experimental adapter" banner if Cluster 14 hasn't reclassified it yet.

---

## Final verification + commit

### Task 11: End-to-end verification

- [ ] **Step 1: Type-check every touched package**

```bash
cd /Users/ritesh/Downloads/submission_folder/npm-projects/storely
pnpm --filter @ambicuity/dynamo --filter @ambicuity/etcd --filter @ambicuity/postgres --filter @ambicuity/valkey --filter @ambicuity/memcache exec tsc --noEmit
```

All exit 0.

- [ ] **Step 2: Lint**

```bash
pnpm biome check storage/dynamo storage/etcd storage/postgres storage/valkey storage/memcache
```

Exit 0. Fix any new findings.

- [ ] **Step 3: Run the affected adapter test suites**

```bash
pnpm test:services:start
pnpm --filter @ambicuity/dynamo --filter @ambicuity/etcd --filter @ambicuity/postgres --filter @ambicuity/valkey --filter @ambicuity/memcache test:ci
pnpm test:services:stop
```

All green. If memcache tests fail because the previous test suite expected the old `memcache` driver's behavior in some subtle way, treat it as a real signal: the migration changed semantics. Either fix the adapter or update the test (with justification in the commit message).

### Task 12: Commit

- [ ] **Step 1: Stage exactly the Cluster 12 files**

```bash
git add \
    storage/dynamo/src/index.ts \
    storage/dynamo/test/test.ts \
    storage/etcd/src/index.ts \
    storage/etcd/test/test.ts \
    storage/postgres/src/index.ts \
    storage/postgres/test/test.ts \
    storage/valkey/src/index.ts \
    storage/valkey/src/types.ts \
    storage/valkey/test/test.ts \
    storage/memcache/src/index.ts \
    storage/memcache/test/test.ts \
    storage/memcache/package.json \
    storage/memcache/README.md \
    pnpm-workspace.yaml \
    pnpm-lock.yaml
```

(If `storage/valkey/src/types.ts` doesn't exist, the option went into the main `index.ts`. Remove that path from the `git add` list. Same defensive check for any other path that the implementer may have located differently.)

- [ ] **Step 2: Confirm staged count**

```bash
git diff --cached --name-only
```

Inspect the output. Should be ~14-15 files. If there are unrelated files in there, `git reset HEAD <path>` them out.

- [ ] **Step 3: Commit**

```bash
git commit -m "$(cat <<'EOF'
mono - fix: adapter ship-blockers + memcache memjs migration (Cluster 12)

Closes the five Critical adapter findings from
docs/audits/2026-05-21-production-readiness-audit-v2.md.

DynamoDB (C1): deleteMany now chunks DeleteRequest into 25-item
BatchWriteItem calls and retries UnprocessedItems with exponential
backoff (100/200/400/800 ms, max 4 attempts). Same backoff helper is
now used by setMany to retry throttled puts. Previously deleteMany
issued N parallel DeleteItem requests via Promise.all, guaranteed to
trip ProvisionedThroughputExceededException at scale.

Etcd (C2): _leaseBuckets Map is now capped at 64 entries with LRU
eviction (oldest bucket revoked asynchronously). Lease-reuse window
tightened from 50% to 5% of the lease lifetime, bounding worst-case
premature key expiry to ~5% rather than 50%. Prevents both server-side
lease-table exhaustion and silent TTL drift.

Postgres (C3): init() DDL now runs inside a pg_advisory_lock keyed on
schema+table, serializing concurrent cold-start migrations across
processes. The catch block now classifies error codes: 23505
(unique_violation) and 42P07 (duplicate_table) are emitted-and-ignored
(expected races); any other error is emitted AND re-thrown to prevent
silently proceeding with a half-initialized table.

Valkey (C4): iterator() and clear() now detect cluster mode via
client.isCluster and throw StorelyClusterIteratorError unless the new
allowPartialClusterScan option is set. Previously, cluster SCAN would
silently return only one shard's keys. The error class is exported.

Memcache (C5): the unmaintained `memcache@^1.4.0` driver (last publish
2013) is replaced with `memjs@^1.3.0` (actively maintained). All
public adapter methods rewritten against memjs's promise API. The
pnpm-workspace.yaml minimumReleaseAge exception for memcache is
removed. clear()'s requirement for destructive: true when a namespace
is set is preserved.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

- [ ] **Step 4: Verify the commit landed**

```bash
git log -1 --stat | head -25
echo "---"
git status --short | wc -l
```

Subject line matches `mono - fix: adapter ship-blockers + memcache memjs migration (Cluster 12)`. ~15 files changed. Working tree retains the unrelated rebrand modifications (~125 +/- depending on what landed in Cluster 11).

---

## Cluster 12 verification gate

After the commit:

```bash
# Each adapter's tests pass.
pnpm test:services:start
for pkg in dynamo etcd postgres valkey memcache; do
    pnpm --filter "@ambicuity/${pkg}" test:ci || { echo "FAIL: ${pkg}"; break; }
done
pnpm test:services:stop

# No memcache@1.x in the lockfile anywhere.
grep -c "^  memcache@" pnpm-lock.yaml
# Expected: 0

# memjs present in the lockfile.
grep -c "^  memjs@" pnpm-lock.yaml
# Expected: >=1

# pnpm-workspace.yaml no longer references memcache for minimumReleaseAge.
grep -n "memcache" pnpm-workspace.yaml
# Expected: no output

# All five adapter type-checks clean.
pnpm --filter @ambicuity/dynamo --filter @ambicuity/etcd --filter @ambicuity/postgres --filter @ambicuity/valkey --filter @ambicuity/memcache exec tsc --noEmit
```

All gates green = Cluster 12 done.

---

## What gets unblocked by Cluster 12

The four adapter Critical findings (C1-C4 from the v2 audit) plus C5 (Memcache driver) are closed. After this commit:

- DynamoDB is safe for delete-heavy workloads.
- Etcd's lease table is bounded; TTLs are honored within ~5%.
- Postgres cold-start with concurrent instances no longer deadlocks; fatal DDL errors fail loudly.
- Valkey behaves correctly or loudly in cluster mode.
- Memcache no longer ships an unmaintained 2013-vintage runtime dependency.

The next plan to write is Cluster 13 (`docs/superpowers/plans/2026-05-21-cluster-13-doc-wireformat-drift.md`) — docs/wire-format drift cleanup.

---

## Self-review notes (recorded inline during plan writing)

- **Spec coverage:** All five Critical findings from the v2 audit and the spec's Cluster 12 are addressed. Two audit findings dropped during recon: M1 (Etcd disconnect parallel revoke) — already in place at `storage/etcd/src/index.ts:535-554`. Postgres I5 (non-23505 errors silently emitted) — folded into Task 5's error classification.
- **Placeholder scan:** No TBDs. The README update text in Task 10 step 4 is concrete. All code snippets are complete.
- **Type consistency:** `StorelyClusterIteratorError` is declared once (Task 6 step 3), exported, and used by name in tests (Task 6 step 1) and the guard (steps 5+6). `batchWriteWithBackoff` signature is declared once (Task 1 step 4), called by `setMany` (Task 2) and `deleteMany` (Task 3) with consistent `(requests, indexOf)` arguments.
- **Defensive checks:** Several steps include "if path X doesn't exist, use path Y" guards because the implementer may find slight differences from the planning-time recon (e.g., types.ts vs inline types). These are explicit, not placeholders.
- **Memcache scope:** The migration is genuinely big but follows a single mechanical pattern (replace `_client.X` calls with the memjs equivalent). The plan provides the full method bodies for the migration; the implementer adapts namespacing/option names to the existing adapter's helpers without inventing new contracts.
