import { constants as zlibConstants } from "node:zlib";
import { compressionTestSuite } from "@ambicuity/test-suite";
import { describe, expect, it } from "vitest";
import StorelyBrotli, { StorelyDecompressionLimitError } from "../src/index.js";

const { BROTLI_PARAM_MODE, BROTLI_PARAM_QUALITY } = zlibConstants;

compressionTestSuite(it, new StorelyBrotli());

it("compression with compression options", async (t) => {
	const options = {
		compressOptions: {
			chunkSize: 1024,
			parameters: {
				[BROTLI_PARAM_MODE]: 2,
				[BROTLI_PARAM_QUALITY]: 7,
			},
		},
	};

	const storely = new StorelyBrotli(options);
	const compressed = await storely.compress("whatever");
	t.expect(typeof compressed).toBe("string");
	t.expect(compressed).not.toBe("whatever");
	const decompressed = await storely.decompress(compressed);
	t.expect(decompressed).toBe("whatever");
});

it("decompression with decompression options", async (t) => {
	const options = {
		decompressOptions: {
			chunkSize: 1024,
			parameters: {
				[BROTLI_PARAM_MODE]: 2,
			},
		},
	};

	const storely = new StorelyBrotli(options);
	const compressed = await storely.compress("whatever");
	const decompressed = await storely.decompress(compressed);
	t.expect(decompressed).toBe("whatever");
});

it("compression/decompression with compression/decompression options", async (t) => {
	const options = {
		compressOptions: {
			chunkSize: 1024,
			parameters: {
				[BROTLI_PARAM_MODE]: 2,
			},
		},
		decompressOptions: {
			chunkSize: 1024,
			parameters: {
				[BROTLI_PARAM_MODE]: 2,
			},
		},
	};

	const storely = new StorelyBrotli(options);
	const compressed = await storely.compress("whatever");
	const decompressed = await storely.decompress(compressed);
	t.expect(decompressed).toBe("whatever");
});

describe("brotli maxOutputSize bomb defense", () => {
	it("throws StorelyDecompressionLimitError when decompressed output exceeds limit", async () => {
		const baseline = new StorelyBrotli();
		const plaintext = "A".repeat(1000);
		const compressed = await baseline.compress(plaintext);

		const bounded = new StorelyBrotli({ maxOutputSize: 100 });
		await expect(bounded.decompress(compressed)).rejects.toThrow(StorelyDecompressionLimitError);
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
