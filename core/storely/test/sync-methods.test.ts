import { describe, expect, it } from "vitest";
import Storely, { StorelyHooks } from "../src/index.js";

describe("Storely sync methods", () => {
	describe("getSync", () => {
		it("returns value from in-memory store", () => {
			const storely = new Storely({ serialization: false });
			storely.setSync("key1", "value1");
			expect(storely.getSync("key1")).toBe("value1");
		});

		it("returns undefined for missing key", () => {
			const storely = new Storely({ serialization: false });
			expect(storely.getSync("missing")).toBeUndefined();
		});

		it("returns undefined for empty key", () => {
			const storely = new Storely({ serialization: false });
			storely.setSync("", "value");
			expect(storely.getSync("")).toBeUndefined();
		});

		it("throws when hooks are registered", () => {
			const storely = new Storely({ serialization: false });
			storely.addHook(StorelyHooks.BEFORE_GET, () => {});
			expect(() => storely.getSync("key")).toThrow("getSync() is only available on the fast path");
		});

		it("throws when stats are enabled", () => {
			const storely = new Storely({ serialization: false, stats: true });
			expect(() => storely.getSync("key")).toThrow("getSync() is only available on the fast path");
		});

		it("returns value for non-expired key", () => {
			const storely = new Storely({ serialization: false });
			storely.setSync("key1", "value1", 60000);
			expect(storely.getSync("key1")).toBe("value1");
		});
	});

	describe("setSync", () => {
		it("stores value in in-memory store", () => {
			const storely = new Storely({ serialization: false });
			const result = storely.setSync("key1", "value1");
			expect(result).toBe(true);
			expect(storely.getSync("key1")).toBe("value1");
		});

		it("returns false for empty key", () => {
			const storely = new Storely({ serialization: false });
			expect(storely.setSync("", "value")).toBe(false);
		});

		it("throws when hooks are registered", () => {
			const storely = new Storely({ serialization: false });
			storely.addHook(StorelyHooks.BEFORE_SET, () => {});
			expect(() => storely.setSync("key", "value")).toThrow(
				"setSync() is only available on the fast path",
			);
		});

		it("throws when stats are enabled", () => {
			const storely = new Storely({ serialization: false, stats: true });
			expect(() => storely.setSync("key", "value")).toThrow(
				"setSync() is only available on the fast path",
			);
		});

		it("rejects symbol values", () => {
			const storely = new Storely({ serialization: false });
			expect(storely.setSync("key", Symbol("test"))).toBe(false);
		});

		it("stores with TTL", () => {
			const storely = new Storely({ serialization: false });
			storely.setSync("key1", "value1", 60000);
			expect(storely.getSync("key1")).toBe("value1");
		});
	});

	describe("performance comparison", () => {
		it("getSync is faster than get for in-memory stores", async () => {
			const storely = new Storely({ serialization: false });
			const iterations = 10000;

			for (let i = 0; i < 100; i++) {
				storely.setSync(`key:${i}`, { id: i, name: `user-${i}` });
			}

			const syncStart = performance.now();
			for (let i = 0; i < iterations; i++) {
				storely.getSync(`key:${i % 100}`);
			}
			const syncTime = performance.now() - syncStart;

			const asyncStart = performance.now();
			for (let i = 0; i < iterations; i++) {
				await storely.get(`key:${i % 100}`);
			}
			const asyncTime = performance.now() - asyncStart;

			expect(syncTime).toBeLessThan(asyncTime);
		});
	});
});
