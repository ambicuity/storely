# Cluster 14 — Config Consistency + MySQL Rename Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Goal:** Uniform tooling/config across all 22 packages, plus the MySQL `intervalExpiration` → `intervalExpirationSeconds` rename.

**Architecture:** One commit; five sub-tasks. The MySQL rename is the largest piece (8 README hits + 4 source hits + 1 type definition). The rest is mechanical.

**Spec reference:** `docs/superpowers/specs/2026-05-21-production-readiness-execution-design.md` — Cluster 14 section.

**Pre-flight:** Cluster 13 commit `7ff10c7` has landed.

---

### Task 1: `biome.json` — enable VCS-aware linting

**File:** `biome.json`

- [ ] **Current `vcs` block (lines 3-6):**

```json
"vcs": {
    "enabled": false,
    "clientKind": "git",
    "useIgnoreFile": false
},
```

- [ ] **Replace with:**

```json
"vcs": {
    "enabled": true,
    "clientKind": "git",
    "useIgnoreFile": true
},
```

- [ ] **Verify:**

```bash
grep -A3 '"vcs":' biome.json
pnpm biome check 2>&1 | tail -5
```

Biome must still pass. If new findings appear (e.g. Biome was previously lint-skipping files in subdirectories that aren't in `.gitignore`), fix or `pnpm biome check --write` them. If a previously-passing path now fails, investigate before forcing-fix.

---

### Task 2: `engines.node` uniformity — bump every package to `>= 20`

Inventory at planning time (run again to confirm):

```bash
for f in $(find . -name package.json -not -path '*/node_modules/*' -not -path '*/dist/*' -not -path '*/coverage/*' | sort); do
    node -e "const p=require(process.cwd()+'/$f'); console.log(p.name+' : '+(p.engines?.node||'(none)'))" 2>/dev/null
done
```

Packages currently at `>= 18` or `(none)` that must change to `>= 20`:

- `compression/compress-brotli` (`>= 18`)
- `compression/compress-gzip` (`>= 18`)
- `core/bigmap` (`>= 18`)
- `core/storely` (`(none)` — add)
- `core/test-suite` (`(none)` — add)
- `encryption/encrypt-node` (`>= 18`)
- `encryption/encrypt-web` (`>= 18`)
- `serialization/msgpackr` (`(none)` — add)
- `serialization/superjson` (`(none)` — add)
- `storage/dynamo` (`(none)` — add)
- `storage/etcd` (`(none)` — add)
- `storage/keydb` (`>= 18`)
- `storage/memcache` (`(none)` — add)
- `storage/mongo` (`(none)` — add)
- `storage/mysql` (`>= 18`)
- `storage/postgres` (`>= 18`)
- `storage/redis` (`>= 18`)
- `storage/rocksdb` (`>= 18`)
- `storage/sqlite` (`>= 18`)
- `storage/valkey` (`>= 18`)
- `website` (`(none)` — add)

Already at `>= 20` (no change): `compress-lz4`, `otel`, root, mongo? — recheck.

- [ ] **Apply via a single script** (this avoids 22 hand-edits):

```bash
node <<'EOF'
const fs = require('fs');
const path = require('path');
const targets = [
    'compression/compress-brotli/package.json',
    'compression/compress-gzip/package.json',
    'compression/compress-lz4/package.json',
    'core/bigmap/package.json',
    'core/storely/package.json',
    'core/test-suite/package.json',
    'encryption/encrypt-node/package.json',
    'encryption/encrypt-web/package.json',
    'observability/otel/package.json',
    'serialization/msgpackr/package.json',
    'serialization/superjson/package.json',
    'storage/dynamo/package.json',
    'storage/etcd/package.json',
    'storage/keydb/package.json',
    'storage/memcache/package.json',
    'storage/mongo/package.json',
    'storage/mysql/package.json',
    'storage/postgres/package.json',
    'storage/redis/package.json',
    'storage/rocksdb/package.json',
    'storage/sqlite/package.json',
    'storage/valkey/package.json',
    'website/package.json',
];
for (const t of targets) {
    if (!fs.existsSync(t)) { console.log('SKIP missing:', t); continue; }
    const pkg = JSON.parse(fs.readFileSync(t, 'utf8'));
    pkg.engines = pkg.engines || {};
    const before = pkg.engines.node;
    pkg.engines.node = '>= 20';
    fs.writeFileSync(t, JSON.stringify(pkg, null, '\t') + '\n');
    console.log(`${t}: ${before || '(none)'} -> >= 20`);
}
EOF
```

(Use `JSON.stringify(..., null, '\t')` to match the existing tab indentation in this repo's package.json files. Verify one with `cat core/storely/package.json | head -5` to confirm tabs not spaces. If spaces, switch to `JSON.stringify(..., null, 2)`.)

- [ ] **Verify all package.json files parse and now show `>= 20`:**

```bash
for f in $(find . -name package.json -not -path '*/node_modules/*' -not -path '*/dist/*' -not -path '*/coverage/*' | sort); do
    node -e "console.log('$f : '+require(process.cwd()+'/$f').engines?.node)" 2>/dev/null
done | grep -v ">= 20" | grep -v "undefined"
# Expected: no output (everything is at >= 20).
```

(`undefined` lines are fine if they're the root or website — confirm by inspection.)

- [ ] **Re-install to confirm no breakage:**

```bash
pnpm install
```

Look for any "engines does not match" warnings. If pnpm reports the workspace satisfies all `engines` constraints, proceed.

---

### Task 3: "experimental" keyword + runtime warning for experimental adapters

Six adapters are marked experimental: `keydb`, `memcache`, `etcd`, `valkey`, `dynamo`, `rocksdb`.

- [ ] **Add `"experimental"` to `keywords` in each `package.json`:**

For each of the six, open `package.json`, find the `keywords` array, ensure `"experimental"` is included. If the array doesn't exist, add it:

```json
"keywords": ["storely", "experimental", "..."]
```

Quick automation:

```bash
node <<'EOF'
const fs = require('fs');
const targets = [
    'storage/keydb/package.json',
    'storage/memcache/package.json',
    'storage/etcd/package.json',
    'storage/valkey/package.json',
    'storage/dynamo/package.json',
    'storage/rocksdb/package.json',
];
for (const t of targets) {
    const pkg = JSON.parse(fs.readFileSync(t, 'utf8'));
    pkg.keywords = pkg.keywords || [];
    if (!pkg.keywords.includes('experimental')) {
        pkg.keywords.push('experimental');
        console.log(`${t}: added "experimental"`);
    } else {
        console.log(`${t}: already present`);
    }
    fs.writeFileSync(t, JSON.stringify(pkg, null, '\t') + '\n');
}
EOF
```

- [ ] **Add a one-time runtime warning to each experimental adapter's source:**

Add to each of the six adapter's `src/index.ts` a top-of-file warning helper. Place after imports and before the main class:

```typescript
// One-time per-process warning that this adapter is experimental.
// Silenceable via STORELY_SILENCE_EXPERIMENTAL=1.
let _experimentalWarned = false;
function warnExperimentalOnce(adapterName: string): void {
    if (_experimentalWarned) return;
    if (process.env.STORELY_SILENCE_EXPERIMENTAL === "1") return;
    _experimentalWarned = true;
    process.emitWarning(
        `${adapterName} is an experimental Storely adapter. ` +
            `APIs may change without a SemVer major bump. ` +
            `Set STORELY_SILENCE_EXPERIMENTAL=1 to suppress this warning.`,
        "ExperimentalAdapterWarning",
    );
}
```

In the class constructor, after `super(...)`, add:

```typescript
warnExperimentalOnce("@ambicuity/<adapter-name>");
```

Replace `<adapter-name>` with the actual adapter (`keydb`, `memcache`, `etcd`, `valkey`, `dynamo`, `rocksdb`).

For each of the six, also export `warnExperimentalOnce` as a named export (so users can suppress it from a wrapper):

```typescript
export { warnExperimentalOnce };
```

(Actually — that's unnecessary surface. Drop the export; users have `STORELY_SILENCE_EXPERIMENTAL` instead.)

- [ ] **Type-check each:**

```bash
for pkg in keydb memcache etcd valkey dynamo rocksdb; do
    pnpm --filter "@ambicuity/${pkg}" exec tsc --noEmit || { echo "FAIL: $pkg"; break; }
done
```

All exit 0.

---

### Task 4: KeyDB `commandTimeout` docs

The option works (added in Cluster 3) but isn't surfaced in README or `StorelyKeyDBOptions` JSDoc.

- [ ] **Locate the type:**

```bash
grep -rn "StorelyKeyDBOptions\|commandTimeout" storage/keydb/src
```

- [ ] **Add JSDoc to the type** (in `storage/keydb/src/types.ts` or wherever `StorelyKeyDBOptions` is defined):

```typescript
/**
 * Per-batch-operation timeout in milliseconds. Applied to `getMany`,
 * `setMany`, `deleteMany`, and `hasMany`. When a batch operation does
 * not complete within this window, it is rejected with a timeout error
 * rather than hanging indefinitely (which was the pre-Cluster-3
 * behavior when the KeyDB server became transiently unreachable).
 *
 * Default: `5000` (5 seconds). Set to `0` to disable.
 */
commandTimeout?: number;
```

- [ ] **Add to README options table** (`storage/keydb/README.md`):

Find the options table. Add a row:

```markdown
| `commandTimeout` | `number` | `5000` | Per-batch-operation timeout in milliseconds. Set to `0` to disable. |
```

(Match the existing table's column structure.)

---

### Task 5: MySQL `intervalExpiration` → `intervalExpirationSeconds` rename

Largest piece. Eight README hits + 4-5 source hits + 1 type field.

- [ ] **Rename the type field** (`storage/mysql/src/types.ts:8`):

```typescript
// Before:
intervalExpiration?: number;

// After:
/**
 * Interval in seconds between automatic expired-key cleanups via the
 * MySQL EVENT scheduler. Note: this is the only Storely adapter option
 * measured in seconds; all other adapter intervals (Storely core's
 * `clearExpiredInterval`, Postgres's `clearExpiredInterval`, etc.) are
 * in milliseconds. The unit difference reflects MySQL's native EVENT
 * scheduler grammar (`EVERY n SECOND`).
 *
 * @default undefined (no automatic cleanup)
 */
intervalExpirationSeconds?: number;

/**
 * @deprecated Use `intervalExpirationSeconds`. The old name is accepted
 * for backwards compatibility but emits a DeprecationWarning. Will be
 * removed in the next minor release.
 */
intervalExpiration?: number;
```

(Keep BOTH for the deprecation overlap window.)

- [ ] **Rename source field** (`storage/mysql/src/index.ts:69`):

```typescript
// Before:
private _intervalExpiration?: number;

// After:
private _intervalExpirationSeconds?: number;
```

- [ ] **Rename the getter/setter** (lines 163-171):

```typescript
// Before:
public get intervalExpiration(): number | undefined {
    return this._intervalExpiration;
}
public set intervalExpiration(value: number | undefined) {
    this._intervalExpiration = value;
}

// After:
public get intervalExpirationSeconds(): number | undefined {
    return this._intervalExpirationSeconds;
}
public set intervalExpirationSeconds(value: number | undefined) {
    this._intervalExpirationSeconds = value;
}
/**
 * @deprecated Use `intervalExpirationSeconds`.
 */
public get intervalExpiration(): number | undefined {
    return this._intervalExpirationSeconds;
}
public set intervalExpiration(value: number | undefined) {
    this._intervalExpirationSeconds = value;
}
```

- [ ] **Update the options-application code** (~line 229):

```typescript
// Before:
if (options.intervalExpiration !== undefined) {
    this._intervalExpiration = options.intervalExpiration;
}

// After:
if (options.intervalExpirationSeconds !== undefined) {
    this._intervalExpirationSeconds = options.intervalExpirationSeconds;
} else if (options.intervalExpiration !== undefined) {
    process.emitWarning(
        "@ambicuity/mysql: 'intervalExpiration' is deprecated. Use 'intervalExpirationSeconds' instead. The old name will be removed in the next minor release.",
        "DeprecationWarning",
    );
    this._intervalExpirationSeconds = options.intervalExpiration;
}
```

- [ ] **Update all other internal references** to `_intervalExpiration` → `_intervalExpirationSeconds`. Use:

```bash
grep -n "_intervalExpiration" storage/mysql/src/*.ts
```

Replace every hit.

- [ ] **Update the SQL string** that uses the field. The current code (likely around line 328) builds something like:

```typescript
`EVERY ${this._intervalExpiration} SECOND`
```

Update to use the new field name. The SQL semantics don't change (still seconds).

- [ ] **Update `storage/mysql/README.md`** — replace every `intervalExpiration` occurrence with `intervalExpirationSeconds`. Use:

```bash
grep -n "intervalExpiration" storage/mysql/README.md
```

Eight hits. Update each. The example line:

```markdown
intervalExpiration: 60
```

becomes:

```markdown
intervalExpirationSeconds: 60 // 60 seconds — every other Storely adapter measures time in milliseconds; MySQL is the exception because the EVENT scheduler is native-seconds.
```

The options table row:

```markdown
| `intervalExpiration` | `number` | `undefined` | Interval in seconds for automatic expiration cleanup via MySQL event scheduler |
```

becomes:

```markdown
| `intervalExpirationSeconds` | `number` | `undefined` | Interval **in seconds** for automatic expiration cleanup via the MySQL EVENT scheduler. Note: this is the only Storely option in seconds; everything else is milliseconds. |
```

Add a short migration note at the end of the README:

```markdown
## Migration from `intervalExpiration`

`intervalExpiration` is deprecated. Rename to `intervalExpirationSeconds`. The old name still works (with a `DeprecationWarning`) and will be removed in the next minor release.

```typescript
// Before
new StorelyMysql({ uri: '...', intervalExpiration: 60 });

// After
new StorelyMysql({ uri: '...', intervalExpirationSeconds: 60 });
```
```

- [ ] **Add a unit test** in `storage/mysql/test/test.ts` for the deprecation warning:

```typescript
describe("MySQL intervalExpiration deprecation", () => {
    it("emits DeprecationWarning when old option name used", () => {
        const warnings: Array<{ name: string; message: string }> = [];
        const handler = (warning: Error) => {
            warnings.push({ name: warning.name, message: warning.message });
        };
        process.on("warning", handler);
        try {
            // biome-ignore lint/suspicious/noExplicitAny: deprecated option
            new StorelyMysql({ uri: "mysql://localhost/x", intervalExpiration: 60 } as any);
        } catch {
            // Connection may fail; we only care that the warning fired.
        }
        process.removeListener("warning", handler);
        const dep = warnings.find((w) => w.name === "DeprecationWarning");
        expect(dep).toBeDefined();
        expect(dep?.message).toMatch(/intervalExpirationSeconds/);
    });
});
```

- [ ] **Type-check:**

```bash
pnpm --filter @ambicuity/mysql exec tsc --noEmit
```

Exit 0.

---

### Task 6: Verify + commit

- [ ] **Type-check every touched package:**

```bash
pnpm -r exec tsc --noEmit 2>&1 | tail -20
```

All exit 0. (If a non-touched package now errors because of `engines.node` mismatch with a dep, investigate.)

- [ ] **Lint:**

```bash
pnpm biome check 2>&1 | tail -10
```

Exit 0. Auto-fix with `--write` if needed.

- [ ] **Lockfile sanity:** the engines bump should not require a `pnpm install` rerun, but check:

```bash
pnpm install 2>&1 | tail -5
```

No errors.

- [ ] **Stage:**

```bash
git add \
    biome.json \
    compression/compress-brotli/package.json \
    compression/compress-gzip/package.json \
    compression/compress-lz4/package.json \
    core/bigmap/package.json \
    core/storely/package.json \
    core/test-suite/package.json \
    encryption/encrypt-node/package.json \
    encryption/encrypt-web/package.json \
    observability/otel/package.json \
    serialization/msgpackr/package.json \
    serialization/superjson/package.json \
    storage/dynamo/package.json \
    storage/etcd/package.json \
    storage/keydb/package.json \
    storage/keydb/README.md \
    storage/memcache/package.json \
    storage/mongo/package.json \
    storage/mysql/package.json \
    storage/mysql/src/index.ts \
    storage/mysql/src/types.ts \
    storage/mysql/test/test.ts \
    storage/mysql/README.md \
    storage/postgres/package.json \
    storage/redis/package.json \
    storage/rocksdb/package.json \
    storage/sqlite/package.json \
    storage/valkey/package.json \
    website/package.json
# Also stage adapter src/index.ts files where you added the experimental warning:
git add \
    storage/keydb/src/index.ts \
    storage/memcache/src/index.ts \
    storage/etcd/src/index.ts \
    storage/valkey/src/index.ts \
    storage/dynamo/src/index.ts \
    storage/rocksdb/src/index.ts
# If keydb has a types.ts file used for the new JSDoc, stage it too:
git add storage/keydb/src/types.ts 2>/dev/null || true
```

- [ ] **Confirm staged set:**

```bash
git diff --cached --name-only | wc -l   # Expect ~32-35 files.
git diff --cached --stat | tail -10
```

- [ ] **Commit:**

```bash
git commit -m "$(cat <<'EOF'
mono - chore: config consistency + experimental markers + MySQL rename (Cluster 14)

Closes Cluster 14 of the 2026-05-21 production-readiness work.

biome.json: vcs.enabled and useIgnoreFile are now both true, so Biome
honors .gitignore. Previously, linter could pick up dist/, coverage/,
or generated files.

engines.node: every package now requires Node >= 20, matching the root.
Previously a mix of >= 18, >= 20, and absent fields. Users on Node 18
will see a clear engines mismatch instead of subtle runtime failures
on Node-20-only APIs.

Experimental adapters: keydb, memcache, etcd, valkey, dynamo, rocksdb
package.json now carry the "experimental" keyword, and the adapter
constructors emit a one-time ExperimentalAdapterWarning per process
(silenceable via STORELY_SILENCE_EXPERIMENTAL=1). Install-time and
runtime signal now match the README banners introduced in Cluster 4.

KeyDB: commandTimeout (added in Cluster 3) is now documented in the
README options table and in the StorelyKeyDBOptions JSDoc. Default
remains 5000 ms.

MySQL: intervalExpiration renamed to intervalExpirationSeconds to make
the unit explicit. (Every other Storely adapter measures intervals in
milliseconds; MySQL is in seconds because the underlying EVENT
scheduler grammar is native-seconds.) The old name remains accepted
with a DeprecationWarning for one minor cycle; both name and unit are
documented in the type's JSDoc and the README's new migration section.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

- [ ] **Verify:**

```bash
git log -1 --stat | head -25
```

---

## Constraints

- Don't run `pnpm version:sync` here — Cluster 13 confirmed versions are already consistent in committed state.
- The MySQL rename keeps the old name accepted. Don't fully remove `intervalExpiration` from the public surface.
- Don't touch the published wire format of any adapter.
- No `--no-verify`.

## Status protocol

DONE / DONE_WITH_CONCERNS / NEEDS_CONTEXT / BLOCKED.
