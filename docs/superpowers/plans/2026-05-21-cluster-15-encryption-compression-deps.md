# Cluster 15 — Encryption Helpers + Compression Bomb-Defense + Dep Notes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Goal:** Close M11 (reEncrypt helper for key rotation), M12 (`maxOutputSize` bomb-defense option for compression), M13 (Valkey iovalkey pre-1.0 README caveat) from the v2 audit.

**Architecture:** One commit; three sub-tasks. Mostly small additions to existing files plus matching README sections.

**Spec reference:** `docs/superpowers/specs/2026-05-21-production-readiness-execution-design.md` — Cluster 15.

**Pre-flight:** Cluster 14 commit `c11c27a` has landed.

---

### Task 1: `reEncrypt` helper for both encrypt-node and encrypt-web

The simplest rotation primitive is adapter-to-adapter: decrypt with the old adapter, encrypt with the new. Two helpers, one per package.

#### 1a — encrypt-node

**File:** `encryption/encrypt-node/src/index.ts`

Add as a top-level export, after the `deriveKey` function and before the class declaration:

```typescript
/**
 * Re-encrypt a single ciphertext under a new key/algorithm by routing
 * it through the old adapter's decrypt and the new adapter's encrypt.
 *
 * Use this helper to rotate keys without changing wire format. Iterate
 * your store, call `reEncrypt(oldStore.encryption, newStore.encryption,
 * ciphertext)`, write the result back.
 *
 * Caveat: this re-encryption is plaintext-in-memory. For very large
 * values, do the rotation off-line (export, re-encrypt with a streamed
 * decrypt/encrypt loop, re-import).
 *
 * @example
 * const oldAdapter = new StorelyEncryptNode({ key: oldKey, algorithm: "aes-256-gcm" });
 * const newAdapter = new StorelyEncryptNode({ key: newKey, algorithm: "aes-256-gcm" });
 * const rotated = reEncrypt(oldAdapter, newAdapter, ciphertext);
 */
export function reEncrypt(
    oldAdapter: StorelyEncryptNode,
    newAdapter: StorelyEncryptNode,
    ciphertext: string,
): string {
    const plaintext = oldAdapter.decrypt(ciphertext);
    return newAdapter.encrypt(plaintext);
}
```

Add a test in `encryption/encrypt-node/test/test.ts`:

```typescript
describe("reEncrypt key rotation", () => {
    it("rotates ciphertext from one key to another", () => {
        const oldKey = Buffer.alloc(32, 1);
        const newKey = Buffer.alloc(32, 2);
        const oldA = new StorelyEncryptNode({ key: oldKey, algorithm: "aes-256-gcm" });
        const newA = new StorelyEncryptNode({ key: newKey, algorithm: "aes-256-gcm" });

        const plaintext = "rotation test";
        const oldCipher = oldA.encrypt(plaintext);
        const rotated = reEncrypt(oldA, newA, oldCipher);

        expect(newA.decrypt(rotated)).toBe(plaintext);
        // The old adapter can still decrypt the OLD ciphertext (sanity).
        expect(oldA.decrypt(oldCipher)).toBe(plaintext);
        // But cannot decrypt the rotated one.
        expect(() => oldA.decrypt(rotated)).toThrow();
    });
});
```

If `reEncrypt` isn't imported in the existing top-of-test imports, add it. Existing imports likely look like `import { StorelyEncryptNode, deriveKey } from "../src/index";` — extend with `reEncrypt`.

#### 1b — encrypt-web

**File:** `encryption/encrypt-web/src/index.ts`

Same shape, async:

```typescript
/**
 * Re-encrypt a single ciphertext under a new key/algorithm by routing
 * it through the old adapter's decrypt and the new adapter's encrypt.
 *
 * See the JSDoc on encrypt-node's reEncrypt for the use case.
 */
export async function reEncrypt(
    oldAdapter: StorelyEncryptWeb,
    newAdapter: StorelyEncryptWeb,
    ciphertext: string,
): Promise<string> {
    const plaintext = await oldAdapter.decrypt(ciphertext);
    return newAdapter.encrypt(plaintext);
}
```

Add the equivalent test to `encryption/encrypt-web/test/test.ts`, async:

```typescript
describe("reEncrypt key rotation", () => {
    it("rotates ciphertext from one key to another", async () => {
        const oldKey = new Uint8Array(32).fill(1);
        const newKey = new Uint8Array(32).fill(2);
        const oldA = new StorelyEncryptWeb({ key: oldKey, algorithm: "AES-GCM" });
        const newA = new StorelyEncryptWeb({ key: newKey, algorithm: "AES-GCM" });

        const plaintext = "rotation test";
        const oldCipher = await oldA.encrypt(plaintext);
        const rotated = await reEncrypt(oldA, newA, oldCipher);

        expect(await newA.decrypt(rotated)).toBe(plaintext);
        await expect(oldA.decrypt(rotated)).rejects.toBeDefined();
    });
});
```

(Algorithm name shape depends on the type definition in encrypt-web — verify with `grep -n "WebAlgorithm" encryption/encrypt-web/src/index.ts`. The string `"AES-GCM"` should match the union.)

#### 1c — README updates

Add a `## Key rotation` section to both `encryption/encrypt-node/README.md` and `encryption/encrypt-web/README.md` after the existing Wire Format / Cross-Compatibility section:

```markdown
## Key rotation

Use `reEncrypt` to rotate a ciphertext under a new key:

\```typescript
import { StorelyEncryptNode, reEncrypt } from "@ambicuity/encrypt-node";

const oldAdapter = new StorelyEncryptNode({ key: oldKey, algorithm: "aes-256-gcm" });
const newAdapter = new StorelyEncryptNode({ key: newKey, algorithm: "aes-256-gcm" });

for await (const [key, ciphertext] of store.iterator()) {
    const rotated = reEncrypt(oldAdapter, newAdapter, ciphertext);
    await store.set(key, rotated);
}
\```

The ciphertext format (`STv0` envelope) is identical across keys, so you can mix rotated and pre-rotation values during a migration — the new adapter will decrypt new ciphertexts; the old adapter is needed only until every value is rotated.
```

(Strip the backslashes from the inner triple-backticks — those are just to prevent fence collision in my outer markdown.)

For `encrypt-web/README.md`, replace `StorelyEncryptNode` with `StorelyEncryptWeb` and add `await` to the `reEncrypt` calls.

Type-check both packages:
```bash
pnpm --filter @ambicuity/encrypt-node exec tsc --noEmit
pnpm --filter @ambicuity/encrypt-web exec tsc --noEmit
```

Both exit 0.

---

### Task 2: Compression `maxOutputSize` option

Add an optional `maxOutputSize?: number` (bytes) constructor option to all three compression adapters. **Implementation note: this is a post-decompress size check, not a true allocation guard** (the full decompressed buffer is allocated before the check). Document this honestly. A true streaming defense would require rewriting against `zlib.createBrotliDecompress`/`zlib.createGunzip` streams, which is out of scope for this cluster (would change the public API for `decompress(string): Promise<string>` to need a stream input).

Add to a shared error class — actually, simplest: each adapter throws a typed error.

#### 2a — Brotli

**File:** `compression/compress-brotli/src/index.ts`

Find the `Options` type (around line 16). Add the field:

```typescript
export type Options = {
    compressOptions?: BrotliOptions;
    decompressOptions?: BrotliOptions;
    /**
     * Defensive post-decompress size limit (in bytes). When set, the adapter
     * throws `StorelyDecompressionLimitError` if the decompressed output
     * exceeds this size. Default: undefined (no limit).
     *
     * **Caveat:** this is a post-decompress check. The full output buffer
     * is allocated before the size is compared. Use this as defense-in-depth
     * for trusted-but-bounded payloads; for hostile input, also enforce an
     * input-size limit at the transport layer.
     */
    maxOutputSize?: number;
};

export class StorelyDecompressionLimitError extends Error {
    constructor(actualSize: number, maxSize: number) {
        super(
            `@ambicuity/compress-brotli: decompressed output (${actualSize} bytes) ` +
                `exceeds configured maxOutputSize (${maxSize} bytes).`,
        );
        this.name = "StorelyDecompressionLimitError";
    }
}
```

Find the class. Add a private field and constructor wiring:

```typescript
export class StorelyBrotli implements StorelyCompressionAdapter {
    // ... existing fields ...
    private readonly _maxOutputSize?: number;

    constructor(options?: Options) {
        // ... existing assignments ...
        this._maxOutputSize = options?.maxOutputSize;
    }

    // ... existing compress method ...

    async decompress(value: string): Promise<string> {
        const buffer = Buffer.from(value, "base64");
        const decompressed = await brotliDecompressAsync(buffer, {
            ...this._decompressOptions,
        });
        if (this._maxOutputSize !== undefined && decompressed.length > this._maxOutputSize) {
            throw new StorelyDecompressionLimitError(decompressed.length, this._maxOutputSize);
        }
        return decompressed.toString();
    }
}
```

#### 2b — Gzip

**File:** `compression/compress-gzip/src/index.ts`

Same shape. Inspect current file structure:
```bash
cat compression/compress-gzip/src/index.ts
```

Add the option to the existing `Options` type (likely in `compression/compress-gzip/src/types.ts`):

```typescript
/** Defensive post-decompress size limit (in bytes). See README for caveats. */
maxOutputSize?: number;
```

Add the error class to `compression/compress-gzip/src/index.ts`:

```typescript
export class StorelyDecompressionLimitError extends Error {
    constructor(actualSize: number, maxSize: number) {
        super(
            `@ambicuity/compress-gzip: decompressed output (${actualSize} bytes) ` +
                `exceeds configured maxOutputSize (${maxSize} bytes).`,
        );
        this.name = "StorelyDecompressionLimitError";
    }
}
```

Wire into the class:

```typescript
private readonly _maxOutputSize?: number;

constructor(options?: Options) {
    // ... existing ...
    this._maxOutputSize = options?.maxOutputSize;
}

async decompress(value: string): Promise<string> {
    const buffer = Buffer.from(value, "base64");
    const decompressed = ungzip(buffer, { ...this._decompressOptions, to: "string" });
    if (this._maxOutputSize !== undefined && decompressed.length > this._maxOutputSize) {
        throw new StorelyDecompressionLimitError(decompressed.length, this._maxOutputSize);
    }
    return decompressed;
}
```

#### 2c — LZ4

**File:** `compression/compress-lz4/src/index.ts`

Mirror the same pattern. The LZ4 lib returns a Buffer or string; treat `.length` as the size in bytes (for strings, this is character count which is close enough for English text — for true byte safety, use `Buffer.byteLength`).

Use Buffer.byteLength for correctness:

```typescript
const decompressed = lz4uncompress(buffer);
const decompressedBytes = Buffer.byteLength(decompressed);
if (this._maxOutputSize !== undefined && decompressedBytes > this._maxOutputSize) {
    throw new StorelyDecompressionLimitError(decompressedBytes, this._maxOutputSize);
}
return decompressed.toString();
```

Add the error class to LZ4 too.

#### 2d — README updates for all three

Add a new section to each compression README, after the existing Features section, before the API:

```markdown
## Decompression safety

By default this adapter places no bound on decompressed output size — the underlying library will allocate whatever the input expands to. For trusted compressed data (e.g. values you wrote yourself), this is fine. For data from untrusted sources, set `maxOutputSize` to bound the output:

\```typescript
new StorelyBrotli({ maxOutputSize: 10 * 1024 * 1024 }); // 10 MiB cap
\```

When the cap is exceeded, `decompress()` throws `StorelyDecompressionLimitError`. Note: the check is post-decompress — the full output buffer is allocated before the size is compared. For hostile input, also enforce an input-size limit at the transport layer.
```

(Strip the inner-fence backslashes in the actual README.)

#### 2e — Tests for all three

Add a test to each compression adapter's test file. Pattern (for brotli):

```typescript
describe("brotli maxOutputSize bomb defense", () => {
    it("throws StorelyDecompressionLimitError when decompressed output exceeds limit", async () => {
        // Compress a string that decompresses to > 100 bytes.
        const baseline = new StorelyBrotli();
        const plaintext = "A".repeat(1000);
        const compressed = await baseline.compress(plaintext);

        // Bounded adapter must refuse.
        const bounded = new StorelyBrotli({ maxOutputSize: 100 });
        await expect(bounded.decompress(compressed)).rejects.toThrow(
            StorelyDecompressionLimitError,
        );
    });

    it("allows decompression under the limit", async () => {
        const baseline = new StorelyBrotli();
        const plaintext = "small";
        const compressed = await baseline.compress(plaintext);

        const bounded = new StorelyBrotli({ maxOutputSize: 1000 });
        const result = await bounded.decompress(compressed);
        expect(result).toBe(plaintext);
    });
});
```

Mirror for gzip and lz4 (the imports change but the structure is the same).

#### 2f — Type-check all three

```bash
pnpm --filter @ambicuity/compress-brotli --filter @ambicuity/compress-gzip --filter @ambicuity/compress-lz4 exec tsc --noEmit
```

All exit 0.

---

### Task 3: Valkey README iovalkey pre-1.0 caveat note

**File:** `storage/valkey/README.md`

Find a reasonable location (right after the package's intro paragraph, before installation instructions, or at the end of an existing "Notes" section). Add:

```markdown
> **Driver note:** this adapter depends on [`iovalkey`](https://github.com/ohlivier/iovalkey) at `^0.3.x`. `iovalkey` is pre-1.0; its public API may change before its 1.0 release. If your application requires strict API stability, pin a specific minor version in your own `package.json` overrides until iovalkey reaches 1.0.
```

(Confirm the upstream repo URL — the package may have moved. Use `pnpm view iovalkey homepage` to check; if it differs, use the actual homepage. If you can't determine it, drop the link and keep the text.)

---

### Task 4: Verify + commit

```bash
pnpm -r exec tsc --noEmit 2>&1 | tail -10
pnpm biome check 2>&1 | tail -10
```

Both exit 0. Auto-fix lint with `--write` if needed.

Stage:

```bash
git add \
    encryption/encrypt-node/src/index.ts \
    encryption/encrypt-node/test/test.ts \
    encryption/encrypt-node/README.md \
    encryption/encrypt-web/src/index.ts \
    encryption/encrypt-web/test/test.ts \
    encryption/encrypt-web/README.md \
    compression/compress-brotli/src/index.ts \
    compression/compress-brotli/test/test.ts \
    compression/compress-brotli/README.md \
    compression/compress-gzip/src/index.ts \
    compression/compress-gzip/src/types.ts \
    compression/compress-gzip/test/test.ts \
    compression/compress-gzip/README.md \
    compression/compress-lz4/src/index.ts \
    compression/compress-lz4/test/test.ts \
    compression/compress-lz4/README.md \
    storage/valkey/README.md
```

Adjust the list based on actual file structure (e.g. brotli's test file may be named differently — check `ls compression/compress-brotli/test/`). The gzip `types.ts` may or may not exist as a separate file; if not, the type went into `index.ts` only.

Commit:

```bash
git commit -m "$(cat <<'EOF'
mono - feat: reEncrypt helper + maxOutputSize compression option + iovalkey note (Cluster 15)

Closes Cluster 15 of the 2026-05-21 production-readiness work.

reEncrypt helper (encryption M11): both encrypt-node and encrypt-web
now export `reEncrypt(oldAdapter, newAdapter, ciphertext)` — a
single-call key-rotation primitive. Decrypts with the old adapter,
re-encrypts with the new. Documented in both READMEs with a worked
migration loop using `storely.iterator()`.

maxOutputSize bomb defense (compression M12): all three compression
adapters (brotli, gzip, lz4) accept a new `maxOutputSize?: number`
(bytes) constructor option. When set and exceeded, `decompress()`
throws `StorelyDecompressionLimitError`. Caveat: the check is
post-decompress — the full buffer is allocated before the size
comparison. Honest documentation in each README.

Valkey iovalkey caveat (M13): README now flags that the underlying
`iovalkey` dep is pre-1.0 (^0.3.x) and may change before its own 1.0.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

Verify with `git log -1 --stat | head -30`.

## Constraints

- Don't change existing encrypt/decrypt or compress/decompress signatures.
- `reEncrypt` does NOT mutate either adapter's state.
- Don't add a streaming decompression path — out of scope.
- No `--no-verify`.

## Status protocol

DONE / DONE_WITH_CONCERNS / NEEDS_CONTEXT / BLOCKED.
