import { describe, expect, it } from "vitest";
import Storely from "../src/index.js";
import { StorelyJsonSerializer } from "../src/json-serializer.js";
import type { StorelyCompressionAdapter, StorelyEncryptionAdapter } from "../src/types/adapters.js";

/**
 * Mock compression adapter for testing the pipeline.
 */
class MockCompression implements StorelyCompressionAdapter {
	async compress(value: string): Promise<string> {
		return `compressed:${value}`;
	}

	async decompress(value: string): Promise<string> {
		return value.replace("compressed:", "");
	}
}

/**
 * Mock encryption adapter for testing the pipeline.
 */
class MockEncryption implements StorelyEncryptionAdapter {
	encrypt(data: string): string {
		return `encrypted:${data}`;
	}

	decrypt(data: string): string {
		return data.replace("encrypted:", "");
	}
}

describe("Full pipeline integration", () => {
	it("serializes, compresses, encrypts, and stores values", async () => {
		const storely = new Storely({
			serialization: new StorelyJsonSerializer(),
			compression: new MockCompression(),
			encryption: new MockEncryption(),
		});

		const key = "test-key";
		const value = { name: "Alice", age: 30, nested: { data: [1, 2, 3] } };

		await storely.set(key, value);
		const result = await storely.get(key);

		expect(result).toEqual(value);
	});

	it("handles TTL through the full pipeline", async () => {
		const storely = new Storely({
			serialization: new StorelyJsonSerializer(),
			compression: new MockCompression(),
			encryption: new MockEncryption(),
		});

		const key = "ttl-key";
		const value = "ttl-value";

		await storely.set(key, value, 60000);
		const result = await storely.get(key);

		expect(result).toBe(value);
	});

	it("handles BigInt through the full pipeline", async () => {
		const storely = new Storely({
			serialization: new StorelyJsonSerializer(),
			compression: new MockCompression(),
			encryption: new MockEncryption(),
		});

		const key = "bigint-key";
		const value = BigInt("12345678901234567890");

		await storely.set(key, value);
		const result = await storely.get(key);

		expect(result).toBe(value);
	});

	it("handles Buffer through the full pipeline", async () => {
		const storely = new Storely({
			serialization: new StorelyJsonSerializer(),
			compression: new MockCompression(),
			encryption: new MockEncryption(),
		});

		const key = "buffer-key";
		const value = Buffer.from([1, 2, 3, 4, 5]);

		await storely.set(key, value);
		const result = await storely.get(key);

		expect(Buffer.isBuffer(result)).toBe(true);
		expect(result).toEqual(value);
	});

	it("handles undefined values through the full pipeline", async () => {
		const storely = new Storely({
			serialization: new StorelyJsonSerializer(),
			compression: new MockCompression(),
			encryption: new MockEncryption(),
		});

		const key = "undefined-key";

		await storely.set(key, undefined);
		const result = await storely.get(key);

		expect(result).toBeUndefined();
	});

	it("handles null values through the full pipeline", async () => {
		const storely = new Storely({
			serialization: new StorelyJsonSerializer(),
			compression: new MockCompression(),
			encryption: new MockEncryption(),
		});

		const key = "null-key";

		await storely.set(key, null);
		const result = await storely.get(key);

		expect(result).toBeNull();
	});

	it("works with only serialization (no compression/encryption)", async () => {
		const storely = new Storely({
			serialization: new StorelyJsonSerializer(),
		});

		const key = "serialize-only";
		const value = { data: "test" };

		await storely.set(key, value);
		const result = await storely.get(key);

		expect(result).toEqual(value);
	});

	it("works with only compression (no serialization/encryption)", async () => {
		const storely = new Storely({
			serialization: false,
			compression: new MockCompression(),
		});

		const key = "compress-only";
		const value = "test-value";

		await storely.set(key, value);
		const result = await storely.get(key);

		expect(result).toBe(value);
	});

	it("works with only encryption (no serialization/compression)", async () => {
		const storely = new Storely({
			serialization: false,
			encryption: new MockEncryption(),
		});

		const key = "encrypt-only";
		const value = "test-value";

		await storely.set(key, value);
		const result = await storely.get(key);

		expect(result).toBe(value);
	});

	it("pipeline order is correct: serialize → compress → encrypt", async () => {
		const operations: string[] = [];

		const trackingSerializer = {
			stringify: (obj: unknown) => {
				operations.push("serialize");
				return JSON.stringify(obj);
			},
			parse: <T>(data: string) => {
				operations.push("deserialize");
				return JSON.parse(data) as T;
			},
		};

		const trackingCompression = {
			compress: async (value: string) => {
				operations.push("compress");
				return `compressed:${value}`;
			},
			decompress: async (value: string) => {
				operations.push("decompress");
				return value.replace("compressed:", "");
			},
		};

		const trackingEncryption = {
			encrypt: (data: string) => {
				operations.push("encrypt");
				return `encrypted:${data}`;
			},
			decrypt: (data: string) => {
				operations.push("decrypt");
				return data.replace("encrypted:", "");
			},
		};

		const storely = new Storely({
			serialization: trackingSerializer,
			compression: trackingCompression,
			encryption: trackingEncryption,
		});

		await storely.set("key", "value");
		expect(operations).toEqual(["serialize", "compress", "encrypt"]);

		operations.length = 0;
		await storely.get("key");
		expect(operations).toEqual(["decrypt", "decompress", "deserialize"]);
	});
});
