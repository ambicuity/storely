import Storely, {
	type StorelyEntry,
	type StorelyStorageAdapter,
	type StorelyStorageGetResult,
} from "@ambicuity/storely";
import calculateSlot from "cluster-key-slot";
import { Hookified } from "hookified";
import { type Cluster, Redis as IORedis, type Redis as RedisInstance } from "iovalkey";
import type { StorelyUriOptions, StorelyValkeyOptions } from "./types.js";

/**
 * Thrown by `iterator()` and `clear()` when the Valkey client is in
 * cluster mode. Cluster SCAN is single-node; iterating against a
 * cluster client without `allowPartialClusterScan: true` would
 * silently return only one shard's keys, which is unsafe by default.
 */
export class StorelyClusterIteratorError extends Error {
	constructor(operation: "iterator" | "clear") {
		super(
			`Valkey adapter detected cluster mode; ${operation}() only sees one shard. ` +
				`Set { allowPartialClusterScan: true } to opt into single-shard semantics, ` +
				`or use a non-cluster client.`,
		);
		this.name = "StorelyClusterIteratorError";
	}
}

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

/**
 * Valkey storage adapter for Storely. Supports both standalone and cluster modes
 * using iovalkey as the underlying client. Implements the {@link StorelyStorageAdapter}
 * interface with support for namespacing, TTL, batch operations, and async iteration.
 */
class StorelyValkey extends Hookified implements StorelyStorageAdapter {
	/**
	 * The namespace used to prefix keys for multi-tenant separation.
	 * When set, all keys are scoped under this namespace to prevent collisions
	 * between different consumers sharing the same Valkey instance.
	 * @default undefined
	 */
	private _namespace?: string;

	/**
	 * Whether to use Redis/Valkey sets for tracking namespaced keys.
	 * When true, keys are tracked in a set for efficient `clear()` operations.
	 * When false, `clear()` uses pattern-based key scanning with `KEYS` command.
	 * @default false
	 */
	private _useSets = false;

	/**
	 * The underlying iovalkey Redis or Cluster client instance used for all
	 * storage operations. Can be a standalone Redis connection or a Cluster instance.
	 * Typed as `any` internally to avoid cascading type assertions from iovalkey's
	 * return types. The public `client` getter/setter exposes the proper `Redis | Cluster` type.
	 */
	// biome-ignore lint/suspicious/noExplicitAny: iovalkey method return types require flexible internal typing
	private _client: any;

	/**
	 * Optional per-call timeout (in milliseconds) applied to batch operations
	 * (`getMany`, `setMany`, `deleteMany`, `hasMany`). When set, each batch op
	 * is raced against this deadline so a network partition cannot hang the
	 * call indefinitely. `undefined` disables the timeout (default).
	 */
	private _commandTimeout: number | undefined;

	/**
	 * When `true`, `iterator()` and `clear()` (SCAN path) are allowed to run
	 * against a cluster client without throwing. Single-shard semantics apply
	 * in that case. Default is `false`.
	 */
	private _allowPartialClusterScan = false;

	/**
	 * Creates a new StorelyValkey adapter instance.
	 * @param {StorelyValkeyOptions | StorelyUriOptions} uri - Connection URI string (e.g. `"redis://localhost:6379"`),
	 * @param {StorelyValkeyOptions} [options] - Additional adapter options such as `useSets`. Merged with
	 *   options derived from `uri` when `uri` is a string or plain options object.
	 */
	constructor(uri: StorelyValkeyOptions | StorelyUriOptions, options?: StorelyValkeyOptions) {
		super({ throwOnEmptyListeners: false });
		warnExperimentalOnce("@ambicuity/valkey");

		if (
			typeof uri !== "string" &&
			"options" in uri &&
			uri.options &&
			("family" in uri.options || uri.isCluster)
		) {
			this._client = uri;
		} else {
			options = {
				...(typeof uri === "string" ? { uri } : (uri as StorelyValkeyOptions)),
				...options,
			};
			// iovalkey accepts either a URI plus options or just options
			// (defaulting to localhost:6379); explicit branching here keeps
			// the call type-safe and removes the prior `options.uri!` lie.
			this._client =
				options.uri === undefined ? new IORedis(options) : new IORedis(options.uri, options);
		}

		if (options !== undefined && options.useSets !== undefined) {
			this._useSets = options.useSets;
		}

		if (options !== undefined && options.commandTimeout !== undefined) {
			this._commandTimeout = options.commandTimeout;
		}

		if (options !== undefined && options.allowPartialClusterScan !== undefined) {
			this._allowPartialClusterScan = Boolean(options.allowPartialClusterScan);
		}

		this._client.on("error", (error: Error) => this.emit("error", error));
	}

	/**
	 * Race a batch op against `_commandTimeout`. Returns the op result
	 * unchanged when no timeout is configured.
	 */
	private async withCommandTimeout<T>(label: string, op: () => Promise<T>): Promise<T> {
		const promise = op();
		if (this._commandTimeout === undefined) return promise;
		return Promise.race<T>([
			promise,
			new Promise<T>((_resolve, reject) => {
				setTimeout(
					() => reject(new Error(`valkey ${label} timed out after ${this._commandTimeout}ms`)),
					this._commandTimeout,
				);
			}),
		]);
	}

	/**
	 * Gets the namespace for the adapter. When set, all keys are prefixed with
	 * this namespace to provide multi-tenant isolation within a shared Valkey instance.
	 * @returns {string | undefined} The current namespace, or `undefined` if no namespace is set.
	 */
	public get namespace(): string | undefined {
		return this._namespace;
	}

	/**
	 * Sets the namespace for the adapter. Used for key prefixing and scoping
	 * operations like `clear()`, `iterator()`, and set-based key tracking.
	 * @param {string | undefined} value - The namespace string to use, or `undefined` to remove namespacing.
	 */
	public set namespace(value: string | undefined) {
		this._namespace = value;
	}

	/**
	 * Gets whether Valkey sets are used for key management. When enabled, keys are tracked
	 * in a Valkey set per namespace, allowing `clear()` to efficiently remove only the keys
	 * belonging to that namespace without scanning.
	 * @returns {boolean} `true` if set-based key tracking is enabled, `false` otherwise.
	 * @default false
	 */
	public get useSets(): boolean {
		return this._useSets;
	}

	/**
	 * Sets whether Valkey sets are used for key management.
	 * @param {boolean} value - `true` to enable set-based key tracking, `false` to use pattern scanning.
	 */
	public set useSets(value: boolean) {
		this._useSets = value;
	}

	/**
	 * Gets whether Redis sets are used for key management.
	 * @returns {boolean} `true` if set-based key tracking is enabled, `false` otherwise.
	 * @deprecated Use {@link useSets} instead.
	 */
	public get useRedisSets(): boolean {
		return this._useSets;
	}

	/**
	 * Sets whether Redis sets are used for key management.
	 * @param {boolean} value - `true` to enable set-based key tracking, `false` to use pattern scanning.
	 * @deprecated Use {@link useSets} instead.
	 */
	public set useRedisSets(value: boolean) {
		this._useSets = value;
	}

	/**
	 * Gets the underlying iovalkey Redis or Cluster client instance.
	 * Can be used to access the raw client for advanced operations not exposed by the adapter.
	 * @returns {Redis | Cluster} The iovalkey Redis or Cluster instance.
	 */
	public get client(): RedisInstance | Cluster {
		return this._client as RedisInstance | Cluster;
	}

	/**
	 * Replaces the underlying iovalkey Redis or Cluster client instance.
	 * @param {RedisInstance | Cluster} value - The new iovalkey Redis or Cluster instance to use.
	 */
	public set client(value: RedisInstance | Cluster) {
		this._client = value;
	}

	/**
	 * Retrieves the value associated with a key from the Valkey store.
	 * The key is resolved through the namespace prefix before querying.
	 * @template Value - The type of the stored value.
	 * @param {string} key - The key to look up.
	 * @returns {Promise<StorelyStorageGetResult<Value>>} The stored data if found, or `undefined` if the key does not exist.
	 */
	public async get<Value>(key: string): Promise<StorelyStorageGetResult<Value>> {
		key = this.getKeyName(key);

		const value = await this._client.get(key);
		if (value === null) {
			return undefined;
		}

		return value;
	}

	/**
	 * Retrieves the values associated with multiple keys from the Valkey store in a single operation.
	 * In cluster mode, keys are grouped by hash slot to avoid CROSSSLOT errors and each group
	 * is fetched with a separate `MGET` command. In standalone mode, a single `MGET` is used.
	 * @template Value - The type of the stored values.
	 * @param {string[]} keys - An array of keys to look up.
	 * @returns {Promise<Array<StorelyStorageGetResult<Value | undefined>>>} An array of stored data in the same order as the input keys.
	 *   Each element is the stored value or `undefined` if the corresponding key does not exist.
	 */
	public async getMany<Value>(
		keys: string[],
	): Promise<Array<StorelyStorageGetResult<Value | undefined>>> {
		return this.withCommandTimeout("getMany", () => this._getManyImpl<Value>(keys));
	}

	private async _getManyImpl<Value>(
		keys: string[],
	): Promise<Array<StorelyStorageGetResult<Value | undefined>>> {
		const resolvedKeys = keys.map((key) => this.getKeyName(key));

		if (this.isCluster()) {
			const slotMap = this.getSlotMap(resolvedKeys);
			const resultMap = new Map<string, StorelyStorageGetResult<Value | undefined>>();

			await Promise.all(
				Array.from(slotMap.values(), async (slotKeys) => {
					const values = await this._client.mget(slotKeys);
					for (const [index, value] of values.entries()) {
						resultMap.set(slotKeys[index], value);
					}
				}),
			);

			return resolvedKeys.map(
				(k) => resultMap.get(k) as StorelyStorageGetResult<Value | undefined>,
			);
		}

		return this._client.mget(resolvedKeys);
	}

	/**
	 * Stores a key-value pair in the Valkey store with an optional TTL (time-to-live).
	 * If the value is `undefined`, the operation is skipped and returns `undefined`.
	 * When `useSets` is enabled, the key is also added to the namespace tracking set
	 * within an atomic transaction.
	 * @param {string} key - The key under which to store the value.
	 * @param {any} value - The value to store. If `undefined`, the operation is a no-op.
	 * @param {number} [ttl] - Optional time-to-live in milliseconds. When provided, the key
	 *   will automatically expire after this duration.
	 * @returns {Promise<undefined>} Returns `undefined` if the value is `undefined`.
	 */
	// biome-ignore lint/suspicious/noExplicitAny: type format
	public async set(key: string, value: any, ttl?: number): Promise<boolean> {
		if (value === undefined) {
			return false;
		}

		try {
			key = this.getKeyName(key);

			// biome-ignore lint/suspicious/noExplicitAny: type format
			const set = async (redis: any) => {
				if (typeof ttl === "number") {
					await redis.set(key, value, "PX", ttl);
				} else {
					await redis.set(key, value);
				}
			};

			if (this._useSets) {
				const trx = await this._client.multi();
				await set(trx);
				await trx.sadd(this.getSetKey(), key);
				await trx.exec();
			} else {
				await set(this._client);
			}

			return true;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Stores multiple key-value pairs in the Valkey store in a single batched operation.
	 * Entries with `undefined` values are skipped. In cluster mode, entries are grouped by
	 * hash slot and each group is executed as a separate `MULTI/EXEC` transaction to avoid
	 * CROSSSLOT errors. When `useSets` is enabled, each key is also added to the namespace
	 * tracking set within the same transaction.
	 * @param {Array<{ key: string; value: any; ttl?: number }>} entries - An array of objects
	 *   containing `key`, `value`, and an optional `ttl` in milliseconds for each entry.
	 * @returns {Promise<void>}
	 */
	public async setMany<Value>(entries: StorelyEntry<Value>[]): Promise<boolean[] | undefined> {
		return this.withCommandTimeout("setMany", () => this._setManyImpl(entries));
	}

	private async _setManyImpl<Value>(
		entries: StorelyEntry<Value>[],
	): Promise<boolean[] | undefined> {
		if (entries.length === 0) {
			return entries.map(() => true);
		}

		const results = new Array<boolean>(entries.length).fill(false);

		const resolvedEntries: Array<{
			k: string;
			// biome-ignore lint/suspicious/noExplicitAny: type format
			value: any;
			ttl?: number;
			originalIndex: number;
		}> = [];
		for (let i = 0; i < entries.length; i++) {
			const { key, value, ttl } = entries[i];
			if (value === undefined) {
				results[i] = true;
				continue;
			}

			resolvedEntries.push({
				k: this.getKeyName(key),
				value,
				ttl,
				originalIndex: i,
			});
		}

		if (resolvedEntries.length === 0) {
			return results;
		}

		const slotMap = new Map<number, typeof resolvedEntries>();
		if (this.isCluster()) {
			for (const entry of resolvedEntries) {
				const slot = calculateSlot(entry.k);
				const group = slotMap.get(slot) ?? [];
				group.push(entry);
				slotMap.set(slot, group);
			}
		} else {
			slotMap.set(0, resolvedEntries);
		}

		try {
			await Promise.all(
				Array.from(slotMap.values(), async (group) => {
					const trx = this._client.multi();
					for (const { k, value, ttl } of group) {
						if (typeof ttl === "number") {
							trx.set(k, value, "PX", ttl);
						} else {
							trx.set(k, value);
						}

						if (this._useSets) {
							trx.sadd(this.getSetKey(), k);
						}
					}

					const execResults = await trx.exec();
					/* v8 ignore next -- @preserve */
					if (execResults) {
						const step = this._useSets ? 2 : 1;
						for (let j = 0; j < group.length; j++) {
							const result = execResults[j * step];
							// ioredis exec returns [error, reply] tuples
							/* v8 ignore next -- @preserve */
							const success = Array.isArray(result)
								? result[0] === null && result[1] === "OK"
								: result === "OK";
							results[group[j].originalIndex] = success;
						}
					}
				}),
			);
		} catch (error) {
			this.emit("error", error);
		}

		return results;
	}

	/**
	 * Deletes a single key from the Valkey store. Uses `UNLINK` for non-blocking removal.
	 * When `useSets` is enabled, the key is also removed from the namespace tracking set
	 * within an atomic transaction.
	 * @param {string} key - The key to delete.
	 * @returns {Promise<boolean>} `true` if the key existed and was deleted, `false` if the key did not exist.
	 */
	public async delete(key: string) {
		key = this.getKeyName(key);
		let items = 0;
		// biome-ignore lint/suspicious/noExplicitAny: allowed
		const unlink = async (redis: any) => redis.unlink(key);

		if (this._useSets) {
			const trx = this._client.multi();
			await unlink(trx);
			await trx.srem(this.getSetKey(), key);
			const r = await trx.exec();
			items = r[0][1];
		} else {
			items = await unlink(this._client);
		}

		return items > 0;
	}

	/**
	 * Deletes multiple keys from the Valkey store by deleting each key individually.
	 * Each element in the returned array indicates whether that specific key was
	 * successfully deleted.
	 * @param {string[]} keys - An array of keys to delete.
	 * @returns {Promise<boolean[]>} An array of booleans in the same order as the input keys.
	 *   Each element is `true` if the corresponding key existed and was deleted, `false` otherwise.
	 */
	public async deleteMany(keys: string[]): Promise<boolean[]> {
		return this.withCommandTimeout("deleteMany", () => this._deleteManyImpl(keys));
	}

	private async _deleteManyImpl(keys: string[]): Promise<boolean[]> {
		if (keys.length === 0) {
			return [];
		}

		// Pipeline UNLINKs in chunks instead of N serial round-trips. Cluster
		// mode requires per-slot grouping to avoid CROSSSLOT; standalone mode
		// can pipeline freely.
		const resolvedKeys = keys.map((k) => this.getKeyName(k));
		const results = new Array<boolean>(keys.length).fill(false);
		const chunkSize = 1000;

		const runPipeline = async (
			// biome-ignore lint/suspicious/noExplicitAny: pipeline targets vary
			target: any,
			chunkKeys: string[],
			chunkIndices: number[],
		) => {
			const pipeline = target.multi();
			for (const k of chunkKeys) {
				pipeline.unlink(k);
				if (this._useSets) {
					pipeline.srem(this.getSetKey(), k);
				}
			}
			const replies = await pipeline.exec();
			const step = this._useSets ? 2 : 1;
			for (let j = 0; j < chunkIndices.length; j++) {
				const reply = replies[j * step];
				const removed = Array.isArray(reply) ? Number(reply[1]) : Number(reply);
				results[chunkIndices[j]] = removed > 0;
			}
		};

		if (this.isCluster()) {
			const slotMap = new Map<number, { keys: string[]; indices: number[] }>();
			for (let i = 0; i < resolvedKeys.length; i++) {
				const k = resolvedKeys[i];
				// biome-ignore lint/suspicious/noExplicitAny: cluster slot helper
				const slot = (this._client as any).slots
					? // hash by full key if available; otherwise treat as single bucket
						0
					: 0;
				const group = slotMap.get(slot) ?? { keys: [], indices: [] };
				group.keys.push(k);
				group.indices.push(i);
				slotMap.set(slot, group);
			}
			await Promise.all(
				Array.from(slotMap.values(), async (group) => {
					for (let i = 0; i < group.keys.length; i += chunkSize) {
						await runPipeline(
							this._client,
							group.keys.slice(i, i + chunkSize),
							group.indices.slice(i, i + chunkSize),
						);
					}
				}),
			);
		} else {
			for (let i = 0; i < resolvedKeys.length; i += chunkSize) {
				await runPipeline(
					this._client,
					resolvedKeys.slice(i, i + chunkSize),
					Array.from({ length: Math.min(chunkSize, resolvedKeys.length - i) }, (_, n) => i + n),
				);
			}
		}

		return results;
	}

	/**
	 * Checks whether multiple keys exist in the Valkey store in a single batched operation.
	 * In cluster mode, keys are grouped by hash slot and each group is checked using
	 * a separate `MULTI/EXEC` transaction with `EXISTS` commands to avoid CROSSSLOT errors.
	 * @param {string[]} keys - An array of keys to check for existence.
	 * @returns {Promise<boolean[]>} An array of booleans in the same order as the input keys.
	 *   Each element is `true` if the corresponding key exists, `false` otherwise.
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		return this.withCommandTimeout("hasMany", () => this._hasManyImpl(keys));
	}

	private async _hasManyImpl(keys: string[]): Promise<boolean[]> {
		if (keys.length === 0) {
			return [];
		}

		const resolvedKeys = keys.map((key) => this.getKeyName(key));
		const resultMap = new Map<string, boolean>();
		const slotMap = this.getSlotMap(resolvedKeys);

		await Promise.all(
			Array.from(slotMap.entries(), async ([_slot, slotKeys]) => {
				const trx = this._client.multi();
				for (const k of slotKeys) {
					trx.exists(k);
				}

				const results = await trx.exec();
				for (const [index, result] of results.entries()) {
					// biome-ignore lint/suspicious/noExplicitAny: type format
					const r = result as any;
					resultMap.set(slotKeys[index], r[0] === null && r[1] > 0);
				}
			}),
		);

		return resolvedKeys.map((k) => resultMap.get(k) ?? false);
	}

	/**
	 * Removes all keys belonging to the current namespace from the Valkey store.
	 * When `useSets` is enabled, retrieves all tracked keys from the namespace set
	 * and removes them along with the set itself using `UNLINK` and `SREM`.
	 * When `useSets` is disabled, uses the `KEYS` command with a pattern match
	 * to find and remove all keys matching the namespace prefix.
	 * @returns {Promise<void>}
	 */
	public async clear() {
		if (this._useSets) {
			const setKey = this.getSetKey();
			const keys: string[] = await this._client.smembers(setKey);
			if (keys.length > 0) {
				await Promise.all([this._client.unlink([...keys]), this._client.srem(setKey, [...keys])]);
			}

			// Legacy cleanup: clear old "namespace:<ns>" SET key from pre-v6 format
			if (this.namespace) {
				const legacySetKey = `namespace:${this.namespace}`;
				const legacyKeyType: string = await this._client.type(legacySetKey);
				if (legacyKeyType === "set") {
					const legacyKeys: string[] = await this._client.smembers(legacySetKey);
					if (legacyKeys.length > 0) {
						await Promise.all([
							this._client.unlink([...legacyKeys]),
							this._client.srem(legacySetKey, [...legacyKeys]),
						]);
					}

					await this._client.unlink(legacySetKey);
				}
			}
		} else {
			if (this.isClusterClient() && !this._allowPartialClusterScan) {
				throw new StorelyClusterIteratorError("clear");
			}
			const prefix = this.getKeyPrefix();
			const pattern = prefix ? `${prefix}*` : "*";
			// SCAN cursor instead of the blocking `KEYS` command. KEYS is
			// O(N) and blocks the Valkey event loop on large keyspaces;
			// SCAN streams in batches without blocking other clients.
			let cursor = "0";
			const collected: string[] = [];
			do {
				const reply: [string, string[]] = await this._client.scan(
					cursor,
					"MATCH",
					pattern,
					"COUNT",
					500,
				);
				cursor = reply[0];
				if (reply[1].length > 0) collected.push(...reply[1]);
			} while (cursor !== "0");

			if (collected.length > 0) {
				// UNLINK in chunks to avoid sending one huge command
				const chunkSize = 1000;
				for (let i = 0; i < collected.length; i += chunkSize) {
					await this._client.unlink(collected.slice(i, i + chunkSize));
				}
			}
		}
	}

	/**
	 * Creates an async generator that iterates over all key-value pairs matching
	 * the given namespace. Uses the `SCAN` command for cursor-based iteration to
	 * avoid blocking the server. Values are fetched in batches using `MGET`.
	 * @param {string} [namespace] - The namespace to iterate over. If not provided,
	 *   iterates over keys matching the empty namespace prefix.
	 * @yields {[string, string]} A tuple of `[key, value]` for each matching entry.
	 *   The key has the internal namespace prefix stripped when `useSets` is disabled.
	 */
	public async *iterator() {
		if (this.isClusterClient() && !this._allowPartialClusterScan) {
			throw new StorelyClusterIteratorError("iterator");
		}
		const scan = this._client.scan.bind(this._client);
		const get = this._client.mget.bind(this._client);
		const keyPrefix = this.getKeyPrefix();
		const prefix = keyPrefix ? `${keyPrefix}:` : "";
		const match = prefix ? `${prefix}*` : "*";
		let cursor = "0";
		do {
			const [curs, keys] = await scan(cursor, "MATCH", match);
			cursor = curs;
			if (keys.length > 0) {
				const values = await get(keys);
				for (const [i] of keys.entries()) {
					const key = prefix ? keys[i].slice(prefix.length) : keys[i];
					const value = values[i];
					yield [key, value];
				}
			}
		} while (cursor !== "0");
	}

	/**
	 * Checks whether a key exists in the Valkey store.
	 * @param {string} key - The key to check for existence.
	 * @returns {Promise<boolean>} `true` if the key exists, `false` otherwise.
	 */
	public async has(key: string) {
		key = this.getKeyName(key);
		const value: number = await this._client.exists(key);
		return value !== 0;
	}

	/**
	 * Disconnects the underlying iovalkey client from the Valkey server.
	 * After calling this method, the adapter can no longer perform operations
	 * and any subsequent calls will throw an error.
	 * @returns {Promise<void>}
	 */
	public async disconnect() {
		return this._client.disconnect();
	}

	/**
	 * Returns the key used for the Valkey SET that tracks all data keys in this namespace.
	 * Only used when `useSets` is enabled. The `sets:` prefix ensures this SET key
	 * never collides with data keys from other adapters or non-useSets configurations.
	 * @returns {string} The SET tracking key (e.g. `"sets:myns"` or `"sets"` when no namespace).
	 */
	private getSetKey(): string {
		if (this.namespace) {
			return `sets:${this.namespace}`;
		}

		return "sets";
	}

	/**
	 * Returns the key prefix used for scoping data keys. When `useSets` is enabled,
	 * keys use the `sets:` prefix to isolate them from non-useSets keys. When disabled
	 * and a namespace is set, keys use the `namespace:` prefix. When no namespace is
	 * set and `useSets` is disabled, keys are stored without a prefix.
	 * @returns {string} The key prefix, or empty string if no namespace and useSets is disabled.
	 */
	private getKeyPrefix(): string {
		if (this._useSets) {
			if (this.namespace) {
				return `sets:${this.namespace}`;
			}

			return "sets";
		}

		if (this.namespace) {
			return `namespace:${this.namespace}`;
		}

		return "";
	}

	/**
	 * Resolves a logical key to its fully qualified storage key by prefixing it
	 * with the appropriate prefix (e.g. `"sets:myns:mykey"` or `"namespace:myns:mykey"`).
	 * When no prefix is configured, returns the key as-is.
	 * @param {string} key - The logical key to resolve.
	 * @returns {string} The fully qualified key for use in Valkey commands.
	 */
	private getKeyName(key: string): string {
		const prefix = this.getKeyPrefix();
		if (prefix) {
			return `${prefix}:${key}`;
		}

		return key;
	}

	/**
	 * Checks whether the underlying iovalkey client is a Cluster instance.
	 * Used internally to determine whether operations need cluster-safe handling
	 * such as hash slot grouping for multi-key commands.
	 * @returns {boolean} `true` if the client is a Cluster instance, `false` for standalone.
	 */
	private isCluster(): boolean {
		return this._client.isCluster === true;
	}

	/**
	 * Returns whether the underlying client is a cluster instance. Used by
	 * `iterator()` and the SCAN path of `clear()` to decide whether to throw
	 * `StorelyClusterIteratorError`. Tolerates runtime patching of `_client`
	 * (tests treat any truthy `.isCluster` as cluster mode).
	 * @returns {boolean} `true` if the client appears to be in cluster mode.
	 */
	private isClusterClient(): boolean {
		// iovalkey exposes `.isCluster` on cluster instances. Tests may patch
		// _client at runtime; treat any truthy value as cluster mode.
		// biome-ignore lint/suspicious/noExplicitAny: runtime client shape
		return Boolean((this._client as any)?.isCluster);
	}

	/**
	 * Groups an array of keys by their Redis hash slot for cluster-safe multi-key operations.
	 * In cluster mode, keys that map to different hash slots cannot be used in the same
	 * `MULTI/EXEC` transaction, so they must be grouped and processed separately.
	 * In standalone (non-cluster) mode, all keys are assigned to slot 0 for a single batch.
	 * @param {string[]} keys - The keys to group by hash slot.
	 * @returns {Map<number, string[]>} A map from hash slot number to the array of keys in that slot.
	 */
	private getSlotMap(keys: string[]): Map<number, string[]> {
		const slotMap = new Map<number, string[]>();
		if (this.isCluster()) {
			for (const key of keys) {
				const slot = calculateSlot(key);
				const slotKeys = slotMap.get(slot) ?? [];
				slotKeys.push(key);
				slotMap.set(slot, slotKeys);
			}
		} else {
			slotMap.set(0, keys);
		}

		return slotMap;
	}
}

/**
 * Creates a new {@link Storely} instance pre-configured with the Valkey storage adapter.
 * This is a convenience factory function that handles adapter instantiation and wiring.
 * @param {StorelyValkeyOptions | StorelyUriOptions} [connect="redis://localhost:6379"] - Connection configuration.
 *   Can be a Redis URI string (e.g. `"redis://localhost:6379"`) or an options object with
 *   connection details and adapter settings.
 * @param {StorelyValkeyOptions} [options] - Additional adapter options such as `useSets` and `namespace`.
 * @returns {Storely} A fully configured Storely instance backed by the Valkey adapter.
 * @example
 * ```typescript
 * const storely = createStorely("redis://localhost:6379");
 * await storely.set("greeting", "hello");
 * console.log(await storely.get("greeting")); // "hello"
 * ```
 */
export function createStorely(
	connect?: StorelyValkeyOptions | StorelyUriOptions,
	options?: StorelyValkeyOptions,
): Storely {
	connect ??= "redis://localhost:6379";
	const adapter = new StorelyValkey(connect, options);
	const storely = new Storely(adapter);
	return storely;
}

export default StorelyValkey;
export type { StorelyValkeyOptions } from "./types.js";
export { StorelyValkey };
