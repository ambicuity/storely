import type {
	StorelyEntry,
	StorelyStorageAdapter,
	StorelyStorageGetResult,
} from "@ambicuity/storely";
import { Storely } from "@ambicuity/storely";
import { Hookified } from "hookified";
import { Client as MemjsClient } from "memjs";

/**
 * SASL credentials for memjs connections. memjs forwards `username`/`password`
 * to each server's authentication phase. We keep this shape stable across the
 * driver swap (the previous adapter accepted `{ sasl: { username, password } }`)
 * by accepting it here and unpacking into the per-server config.
 */
export type StorelyMemcacheSaslOptions = {
	username: string;
	password: string;
};

/**
 * Configuration options for the StorelyMemcache adapter.
 *
 * The previous (`memcache@1.x`) driver exposed a sprawling option surface
 * (KetamaHash node objects, retry backoff function, ElastiCache auto-discovery
 * polling, etc.) of which only a handful were ever wired through to Storely
 * users. The migration to [`memjs`](https://www.npmjs.com/package/memjs)
 * keeps the most commonly used options in place and degrades the rest:
 *
 * - `nodes` — accepted as the same `(string | MemcacheNode)[]` shape; node
 *   objects are coerced to `host:port` strings when forwarded to memjs.
 * - `timeout` (ms) — converted to seconds for memjs's per-request timeout.
 * - `keepAlive`, `retries`, `retryDelay` — forwarded with shape conversions.
 * - `sasl` — forwarded as `username`/`password` in the memjs connection
 *   string; memjs handles SASL PLAIN auth on connect.
 * - `autoDiscover` — no longer supported (memjs does not implement
 *   ElastiCache config-endpoint polling). The option is accepted for source
 *   compatibility but ignored at runtime. Use a static node list instead.
 */
export type MemcacheNode = string | { host: string; port?: number };

/**
 * AutoDiscovery options. Retained for source compatibility with the previous
 * adapter; memjs does not implement ElastiCache Auto Discovery, so these
 * fields are accepted but ignored at runtime.
 */
export type AutoDiscoverOptions = {
	enabled?: boolean;
	pollingInterval?: number;
	configEndpoint?: string;
	useLegacyCommand?: boolean;
};

export type StorelyMemcacheOptions = {
	/** Optional namespace for key prefixing */
	namespace?: string;
	/** One or more memcached endpoints (e.g. `"localhost:11211"`). */
	nodes?: MemcacheNode[];
	/** Per-operation timeout in milliseconds. Default 5000. */
	timeout?: number;
	/** Keep the underlying TCP socket alive. Default true. */
	keepAlive?: boolean;
	/** Number of memjs-level retries per command. */
	retries?: number;
	/** Delay (ms) between retries. memjs accepts seconds; this is converted. */
	retryDelay?: number;
	/** SASL PLAIN credentials. */
	sasl?: StorelyMemcacheSaslOptions;
	/**
	 * Accepted for source compatibility with the previous adapter; ignored at
	 * runtime. memjs does not implement ElastiCache Auto Discovery.
	 */
	autoDiscover?: AutoDiscoverOptions;
	/**
	 * Per-operation timeout in milliseconds for the Storely-side wrapper.
	 * Each `get`/`set`/`delete` (and the per-entry calls inside the bulk
	 * helpers) is raced against this deadline via `Promise.race`. memjs's
	 * own per-request `timeout` covers the connect/IO path, but this
	 * wrapper remains the public-facing batch-op deadline guarantee from
	 * Cluster 3 of the production-readiness work.
	 *
	 * Default: 5000 ms.
	 */
	commandTimeout?: number;
};

const coerceNode = (node: MemcacheNode): string => {
	if (typeof node === "string") return node;
	return `${node.host}:${node.port ?? 11211}`;
};

/**
 * Memcache storage adapter for Storely.
 *
 * Backed by [`memjs`](https://www.npmjs.com/package/memjs), an actively
 * maintained Node.js memcached client. The previous `memcache@1.x` driver
 * was last published in 2013 and unmaintained; it was replaced in
 * Cluster 12 of the 2026-05-21 production-readiness work.
 *
 * @example
 * ```typescript
 * const store = new StorelyMemcache('localhost:11211');
 * const storely = new Storely({ store });
 * ```
 */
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

export class StorelyMemcache extends Hookified implements StorelyStorageAdapter {
	/** Optional namespace used to prefix all keys */
	public namespace?: string;
	/** The underlying memjs client instance */
	public client: MemjsClient;
	private readonly _nodes: MemcacheNode[];
	private readonly _timeout?: number;
	private readonly _keepAlive?: boolean;
	private readonly _retries?: number;
	private readonly _retryDelay?: number;
	private readonly _commandTimeout: number;

	/**
	 * Creates a new StorelyMemcache instance.
	 * @param uri - The memcache server URI (e.g., `'localhost:11211'`) or an options object. Defaults to `'localhost:11211'`.
	 * @param options - Additional configuration options, merged with the first argument if it is an object.
	 */
	constructor(uri?: string | StorelyMemcacheOptions, options?: StorelyMemcacheOptions) {
		super({ throwOnEmptyListeners: false });
		warnExperimentalOnce("@ambicuity/memcache");

		const allOptions: StorelyMemcacheOptions = {
			...(typeof uri === "object" ? uri : {}),
			...options,
		};

		if (!allOptions.nodes) {
			allOptions.nodes = typeof uri === "string" ? [uri] : ["localhost:11211"];
		}

		this._nodes = allOptions.nodes;
		this._timeout = allOptions.timeout;
		this._keepAlive = allOptions.keepAlive;
		this._retries = allOptions.retries;
		this._retryDelay = allOptions.retryDelay;
		this._commandTimeout = allOptions.commandTimeout ?? 5000;
		this.namespace = allOptions.namespace;

		// memjs accepts a single comma-separated server string. SASL credentials
		// can be embedded per-server as `user:pass@host:port`.
		const sasl = allOptions.sasl;
		const serverString = this._nodes
			.map(coerceNode)
			.map((hostPort) => (sasl ? `${sasl.username}:${sasl.password}@${hostPort}` : hostPort))
			.join(",");

		// memjs `timeout` is in seconds and applies per-request. We convert the
		// Storely-wide millisecond convention. Use a sensible floor of 1s so
		// callers supplying e.g. 500ms still get a >0 timeout in memjs's units.
		const memjsTimeoutSec =
			typeof allOptions.timeout === "number"
				? Math.max(1, Math.ceil(allOptions.timeout / 1000))
				: undefined;

		this.client = MemjsClient.create(serverString, {
			...(memjsTimeoutSec !== undefined ? { timeout: memjsTimeoutSec } : {}),
			...(typeof allOptions.keepAlive === "boolean" ? { keepAlive: allOptions.keepAlive } : {}),
			...(typeof allOptions.retries === "number" ? { retries: allOptions.retries } : {}),
			...(typeof allOptions.retryDelay === "number"
				? { retry_delay: Math.max(0, allOptions.retryDelay / 1000) }
				: {}),
			failover: false,
		});
	}

	/**
	 * Race a memjs call against `_commandTimeout`. memjs has a per-request
	 * timeout of its own, but we keep the Storely-side wrapper from Cluster 3
	 * because the public contract documents this batch-op timeout knob and
	 * tests rely on it firing for batch operations.
	 */
	private withTimeout<T>(op: Promise<T>, label: string): Promise<T> {
		return Promise.race([
			op,
			new Promise<T>((_resolve, reject) =>
				setTimeout(
					() => reject(new Error(`memcache ${label} timed out after ${this._commandTimeout}ms`)),
					this._commandTimeout,
				).unref(),
			),
		]);
	}

	/**
	 * Gets the configured nodes.
	 */
	public get nodes(): MemcacheNode[] {
		return this._nodes;
	}

	/**
	 * Gets the configured timeout.
	 */
	public get timeout(): number | undefined {
		return this._timeout;
	}

	/**
	 * Gets the configured keepAlive setting.
	 */
	public get keepAlive(): boolean | undefined {
		return this._keepAlive;
	}

	/**
	 * Gets the configured retries.
	 */
	public get retries(): number | undefined {
		return this._retries;
	}

	/**
	 * Gets the configured retry delay.
	 */
	public get retryDelay(): number | undefined {
		return this._retryDelay;
	}

	/**
	 * Wraps a value with expiry metadata for storage.
	 */
	private wrapValue(value: unknown, ttl?: number): string {
		const expires = typeof ttl === "number" ? Date.now() + ttl : null;
		return JSON.stringify({ v: value, e: expires });
	}

	/**
	 * Unwraps a stored value, checking expiry metadata.
	 * Handles legacy data (stored without envelope) gracefully.
	 */
	private unwrapValue<T>(raw: unknown): { value: T | undefined; expired: boolean } {
		/* v8 ignore next -- @preserve */
		if (raw === null || raw === undefined) {
			return { value: undefined, expired: false };
		}

		try {
			const parsed = JSON.parse(raw as string) as { v: T; e: number | null };
			if (parsed.v === undefined) {
				return { value: raw as T, expired: false };
			}

			if (parsed.e !== null && Date.now() > parsed.e) {
				return { value: undefined, expired: true };
			}

			return { value: parsed.v, expired: false };
		} catch {
			return { value: raw as T, expired: false };
		}
	}

	/**
	 * Decodes a memjs `get` result into the string payload our wrap/unwrap
	 * pipeline expects. memjs returns `{ value: Buffer | null, flags }`;
	 * we coerce the Buffer to UTF-8 because our `wrapValue` only ever
	 * writes UTF-8 JSON.
	 */
	private decodeRaw(result: { value: Buffer | null }): string | undefined {
		const v = result.value;
		if (v === null || v === undefined) return undefined;
		return v.toString("utf8");
	}

	/**
	 * Retrieves a value from the memcache server.
	 * @param key - The key to retrieve
	 * @returns The stored data, or undefined if the key does not exist or is expired
	 */
	async get<Value>(key: string): Promise<StorelyStorageGetResult<Value>> {
		try {
			const result = await this.withTimeout(this.client.get(this.formatKey(key)), "get");
			const raw = this.decodeRaw(result);
			if (raw === undefined) {
				return undefined;
			}

			const { value, expired } = this.unwrapValue<Value>(raw);
			if (expired) {
				await this.delete(key);
				return undefined;
			}

			return value as StorelyStorageGetResult<Value>;
		} catch (error) {
			this.emit("error", error);
		}

		return undefined;
	}

	/**
	 * Retrieves multiple values from the memcache server.
	 * @param keys - An array of keys to retrieve
	 * @returns An array of stored data corresponding to each key
	 */
	async getMany<Value>(keys: string[]) {
		const promises = [];
		for (const key of keys) {
			promises.push(this.get(key));
		}

		return Promise.allSettled(promises).then((values) => {
			const data: Array<StorelyStorageGetResult<Value>> = [];
			for (const value of values) {
				// @ts-expect-error - value is an object
				data.push(value.value as StorelyStorageGetResult<Value>);
			}

			return data;
		});
	}

	/**
	 * Stores a value in the memcache server.
	 * @param key - The key to store
	 * @param value - The value to store
	 * @param ttl - Time to live in milliseconds. Converted to seconds internally for memcache.
	 */
	// biome-ignore lint/suspicious/noExplicitAny: type format
	async set(key: string, value: any, ttl?: number): Promise<boolean> {
		const expiresSec = typeof ttl === "number" && ttl > 0 ? Math.ceil(ttl / 1000) : 0;
		try {
			await this.withTimeout(
				this.client.set(this.formatKey(key), this.wrapValue(value, ttl), { expires: expiresSec }),
				"set",
			);
			return true;
		} catch (error) {
			this.emit("error", error);
			return false;
		}
	}

	/**
	 * Stores multiple values in the memcache server.
	 * @param entries - An array of objects containing key, value, and optional ttl
	 */
	async setMany<Value>(entries: StorelyEntry<Value>[]): Promise<boolean[] | undefined> {
		const settled = await Promise.allSettled(
			entries.map(async ({ key, value, ttl }) => this.set(key, value, ttl)),
		);
		return settled.map((result) => (result.status === "fulfilled" ? result.value : false));
	}

	/**
	 * Deletes a key from the memcache server.
	 * @param key - The key to delete
	 * @returns `true` if the key was deleted, `false` otherwise
	 */
	async delete(key: string): Promise<boolean> {
		try {
			return await this.withTimeout(this.client.delete(this.formatKey(key)), "delete");
		} catch (error) {
			this.emit("error", error);
		}

		return false;
	}

	/**
	 * Deletes multiple keys from the memcache server.
	 * @param keys - An array of keys to delete
	 * @returns An array of booleans indicating whether each key was successfully deleted.
	 */
	async deleteMany(keys: string[]): Promise<boolean[]> {
		const promises = keys.map(async (key) => this.delete(key));
		const results = await Promise.allSettled(promises);
		return results.map((x) => (x.status === "fulfilled" ? x.value : false));
	}

	/**
	 * Checks whether a key exists in the memcache server.
	 * @param key - The key to check
	 * @returns `true` if the key exists, `false` otherwise. Returns `false` on any error.
	 */
	async has(key: string): Promise<boolean> {
		try {
			const result = await this.withTimeout(this.client.get(this.formatKey(key)), "has");
			const raw = this.decodeRaw(result);
			if (raw === undefined) {
				return false;
			}

			const { expired } = this.unwrapValue(raw);
			if (expired) {
				await this.delete(key);
				return false;
			}

			return true;
		} catch {
			/* v8 ignore next -- @preserve */
			return false;
		}
	}

	/**
	 * Checks whether multiple keys exist in the memcache server.
	 * @param keys - An array of keys to check
	 * @returns An array of booleans indicating whether each key exists
	 */
	async hasMany(keys: string[]): Promise<boolean[]> {
		const promises = keys.map(async (key) => this.has(key));
		const results = await Promise.allSettled(promises);
		return results.map((result) => (result.status === "fulfilled" ? result.value : false));
	}

	/**
	 * Clears data from the memcache server.
	 *
	 * Memcached does not support key enumeration, so the only way to
	 * "clear" is `flush_all` — which flushes **the entire server**,
	 * including data owned by other namespaces or other applications.
	 * That is rarely what a caller of `storely.clear()` actually wants.
	 *
	 * - When a `namespace` is configured, this method throws unless the
	 *   caller explicitly opted into the destructive flush by passing
	 *   `{ destructive: true }`. This prevents a namespaced consumer
	 *   from accidentally wiping a shared cluster.
	 * - When no namespace is configured, the flush proceeds (the caller
	 *   has implicitly accepted the global semantics).
	 */
	async clear(options: { destructive?: boolean } = {}): Promise<void> {
		if (this.namespace && !options.destructive) {
			const err = new Error(
				"@ambicuity/memcache: clear() flushes the entire Memcached server, not just the namespace. Pass { destructive: true } to acknowledge.",
			);
			this.emit("error", err);
			throw err;
		}
		try {
			await this.withTimeout(this.client.flush(), "flush");
		} catch (error) {
			this.emit("error", error);
		}
	}

	/**
	 * Gracefully disconnects from the memcache server.
	 *
	 * memjs's `quit()` is synchronous (it writes a QUIT frame and tears
	 * down sockets without awaiting acknowledgement). We keep the async
	 * signature for parity with the prior adapter and the other Storely
	 * adapters.
	 */
	async disconnect(): Promise<void> {
		try {
			this.client.quit();
		} catch (error) {
			/* v8 ignore start -- @preserve */
			this.emit("error", error);
			/* v8 ignore stop -- @preserve */
		}
	}

	/**
	 * Formats a key by prepending the namespace if one is set.
	 * @param key - The key to format
	 * @returns The formatted key (e.g., `'namespace:key'`), or the original key if no namespace is set
	 */
	formatKey(key: string) {
		let result = key;

		if (this.namespace) {
			result = `${this.namespace.trim()}:${key.trim()}`;
		}

		return result;
	}
}

/**
 * Creates a new Storely instance backed by a Memcache store.
 * @param uri - The memcache server URI (e.g., `'localhost:11211'`) or an options object.
 * @param options - Additional configuration options, merged with the first argument if it is an object.
 * @returns A configured Storely instance using StorelyMemcache as the store.
 *
 * @example
 * ```typescript
 * const storely = createStorely('localhost:11211');
 * await storely.set('foo', 'bar');
 * ```
 */
export const createStorely = (
	uri?: string | StorelyMemcacheOptions,
	options?: StorelyMemcacheOptions,
) => new Storely({ store: new StorelyMemcache(uri, options) });

export default StorelyMemcache;
