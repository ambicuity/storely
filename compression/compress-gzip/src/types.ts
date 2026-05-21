import type { DeflateFunctionOptions, InflateOptions } from "pako";

/**
 * Options applied at compress-time (gzip).
 */
export type CompressOptions = DeflateFunctionOptions;

/**
 * Options applied at decompress-time (gunzip). `to` is implicitly set
 * to `"string"` by the adapter and should not be supplied directly.
 */
export type DecompressOptions = Omit<InflateOptions, "to">;

/**
 * Combined adapter options.
 *
 * Earlier revisions used a single intersection of deflate + inflate
 * option types, which silently passed inflate-only options to deflate
 * and vice versa. The two are now separated.
 */
export type Options = {
	compress?: CompressOptions;
	decompress?: DecompressOptions;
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
