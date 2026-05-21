import { Buffer } from "node:buffer";
import type { StorelyCompressionAdapter } from "@ambicuity/storely";
import { compress, uncompress } from "lz4-napi";

export type StorelyLz4Options = {
	dictionary?: string;
	/**
	 * Defensive post-decompress size limit (in bytes). When set, the adapter
	 * throws `StorelyDecompressionLimitError` if the decompressed output
	 * exceeds this size. Default: undefined (no limit).
	 *
	 * Caveat: this is a post-decompress check. The full output buffer is
	 * allocated before the size is compared. Use as defense-in-depth for
	 * trusted-but-bounded payloads; for hostile input, also enforce an
	 * input-size limit at the transport layer.
	 */
	maxOutputSize?: number;
};

export class StorelyDecompressionLimitError extends Error {
	constructor(actualSize: number, maxSize: number) {
		super(
			`@ambicuity/compress-lz4: decompressed output (${actualSize} bytes) ` +
				`exceeds configured maxOutputSize (${maxSize} bytes).`,
		);
		this.name = "StorelyDecompressionLimitError";
	}
}

export class StorelyLz4 implements StorelyCompressionAdapter {
	private readonly dictionary?: string;
	private readonly _maxOutputSize?: number;

	/**
	 * @param options - Either a dictionary string (legacy positional form) or
	 *   an options object with `dictionary` and/or `maxOutputSize`.
	 */
	constructor(options?: string | StorelyLz4Options) {
		if (typeof options === "string" || options === undefined) {
			this.dictionary = options;
			this._maxOutputSize = undefined;
		} else {
			this.dictionary = options.dictionary;
			this._maxOutputSize = options.maxOutputSize;
		}
	}

	async compress(data: string): Promise<string> {
		const compressed = await compress(Buffer.from(data), this.getDictionary());
		return compressed.toString("base64");
	}

	async decompress(data: string): Promise<string> {
		const buffer = Buffer.from(data, "base64");
		const value = await uncompress(buffer, this.getDictionary());
		if (this._maxOutputSize !== undefined && value.length > this._maxOutputSize) {
			throw new StorelyDecompressionLimitError(value.length, this._maxOutputSize);
		}
		return value.toString("utf8");
	}

	private getDictionary() {
		if (this.dictionary) {
			return Buffer.from(this.dictionary);
		}

		return undefined;
	}
}

export default StorelyLz4;
