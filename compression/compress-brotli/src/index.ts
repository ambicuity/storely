import { promisify } from "node:util";
import { type BrotliOptions, brotliCompress, brotliDecompress, constants } from "node:zlib";
import type { StorelyCompressionAdapter } from "@ambicuity/storely";

const brotliCompressAsync = promisify(brotliCompress);
const brotliDecompressAsync = promisify(brotliDecompress);

/**
 * Default quality for brotli compression. Node's underlying default is 11
 * (maximum), which is ~5–10× slower than quality 4 for typical cache payloads
 * with marginal additional compression ratio. Quality 4 is the standard
 * cache-storage tradeoff. Override via `compressOptions.params`.
 */
const DEFAULT_BROTLI_QUALITY = 4;

export type Options = {
	compressOptions?: BrotliOptions;
	decompressOptions?: BrotliOptions;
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
			`@ambicuity/compress-brotli: decompressed output (${actualSize} bytes) ` +
				`exceeds configured maxOutputSize (${maxSize} bytes).`,
		);
		this.name = "StorelyDecompressionLimitError";
	}
}

export class StorelyBrotli implements StorelyCompressionAdapter {
	private readonly _compressOptions: BrotliOptions;
	private readonly _decompressOptions?: BrotliOptions;
	private readonly _maxOutputSize?: number;

	constructor(options?: Options) {
		const userParams = options?.compressOptions?.params ?? {};
		const params = {
			[constants.BROTLI_PARAM_QUALITY]: DEFAULT_BROTLI_QUALITY,
			...userParams,
		};
		this._compressOptions = { ...options?.compressOptions, params };
		this._decompressOptions = options?.decompressOptions;
		this._maxOutputSize = options?.maxOutputSize;
	}

	async compress(value: string): Promise<string> {
		const compressed = await brotliCompressAsync(value, this._compressOptions);
		return compressed.toString("base64");
	}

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

export default StorelyBrotli;
