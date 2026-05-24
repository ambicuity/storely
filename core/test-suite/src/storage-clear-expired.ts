import { faker } from "@faker-js/faker";
import type { StorageFn, TestFunction } from "./types.js";

interface ClearExpiredCapable {
	clearExpired(): Promise<boolean | undefined>;
}

function hasClearExpired(s: unknown): s is ClearExpiredCapable {
	return typeof (s as ClearExpiredCapable).clearExpired === "function";
}

/**
 * Registers clearExpired() tests on a storage adapter.
 * These tests verify that adapters with clearExpired() support can bulk-remove
 * expired entries while preserving valid ones.
 *
 * @param test - The test registration function (e.g. vitest `it`)
 * @param store - Factory that returns a fresh {@link StorelyStorageAdapter} instance
 */
const storageClearExpiredTests = (test: TestFunction, store: StorageFn) => {
	test("clearExpired() removes expired entries and keeps valid ones", async (t) => {
		const s = store();
		if (!hasClearExpired(s)) {
			t.expect(true).toBe(true);
			return;
		}

		const expiredKey = faker.string.alphanumeric(10);
		const validKey = faker.string.alphanumeric(10);
		const noTtlKey = faker.string.alphanumeric(10);

		await s.set(expiredKey, JSON.stringify({ value: "old", expires: Date.now() - 60_000 }));
		await s.set(validKey, JSON.stringify({ value: "fresh", expires: Date.now() + 60_000 }));
		await s.set(noTtlKey, JSON.stringify({ value: "forever" }));

		const result = await s.clearExpired();

		// Some adapters (e.g. MongoDB in standard mode) return false to indicate
		// clearExpired is a no-op. In that case, skip the assertions.
		if (result === false) {
			t.expect(true).toBe(true);
			return;
		}

		t.expect(await s.get(expiredKey)).toBeUndefined();
		t.expect(await s.get(validKey)).toBeDefined();
		t.expect(await s.get(noTtlKey)).toBeDefined();
	});

	test("clearExpired() is a no-op when no entries are expired", async (t) => {
		const s = store();
		if (!hasClearExpired(s)) {
			t.expect(true).toBe(true);
			return;
		}

		const key = faker.string.alphanumeric(10);
		await s.set(key, JSON.stringify({ value: "ok", expires: Date.now() + 60_000 }));

		const result = await s.clearExpired();

		// Some adapters return false to indicate clearExpired is a no-op
		if (result === false) {
			t.expect(true).toBe(true);
			return;
		}

		t.expect(await s.get(key)).toBeDefined();
	});
};

export { storageClearExpiredTests };
