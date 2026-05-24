import { Storely } from "@ambicuity/storely";
import { compressionTestSuite } from "@ambicuity/test-suite";
import { describe, expect, it } from "vitest";
import StorelyLz4, { StorelyDecompressionLimitError } from "../src/index.js";

compressionTestSuite(it, new StorelyLz4());

it("object type compression/decompression", async (t) => {
	const storely = new StorelyLz4();
	const value = JSON.stringify({
		a: 1,
		b: "test",
		c: true,
	});
	const compressed = await storely.compress(value);
	const decompressed = await storely.decompress(compressed);
	t.expect(decompressed).toEqual(value);
});

it("compression with dictionary option", async (t) => {
	const storely = new StorelyLz4("test");
	const compressed = await storely.compress("whatever");
	t.expect(typeof compressed).toBe("string");
	t.expect(compressed).not.toBe("whatever");
	const decompressed = await storely.decompress(compressed);
	t.expect(decompressed).toBe("whatever");
});

it("decompress should not throw error when empty with lz4", async (t) => {
	const storely = new Storely({ store: new Map(), compression: new StorelyLz4() });
	await t.expect(storely.get("foo")).resolves.not.toThrowError();
});

it("should not throw error when empty", async (t) => {
	const storely = new Storely({ store: new Map() });
	await t.expect(storely.get("foo")).resolves.not.toThrowError();
});

describe("lz4 maxOutputSize bomb defense", () => {
	it("throws StorelyDecompressionLimitError when decompressed output exceeds limit", async () => {
		const baseline = new StorelyLz4();
		const plaintext = "A".repeat(1000);
		const compressed = await baseline.compress(plaintext);

		const bounded = new StorelyLz4({ maxOutputSize: 100 });
		await expect(bounded.decompress(compressed)).rejects.toThrow(StorelyDecompressionLimitError);
	});

	it("allows decompression under the limit", async () => {
		const baseline = new StorelyLz4();
		const plaintext = "small";
		const compressed = await baseline.compress(plaintext);

		const bounded = new StorelyLz4({ maxOutputSize: 1000 });
		const result = await bounded.decompress(compressed);
		expect(result).toBe(plaintext);
	});
});
