import type { IEventEmitter } from "hookified";
import { evictOldestEntry } from "./utils.js";

/**
 * Structure of a telemetry event emitted by Storely.
 */
export type StorelyTelemetryEvent = {
	/** The event type (e.g. "hit", "miss", "set", "delete", "error"). */
	event: string;
	/** The cache key involved, if applicable. */
	key?: string;
	/** The namespace of the Storely instance. */
	namespace?: string;
	/** Unix timestamp in milliseconds when the event occurred. */
	timestamp: number;
};

export type StorelyStatsOptions = {
	/**
	 * Enable or disable stats tracking.
	 * @default false
	 */
	enabled?: boolean;
	/**
	 * Maximum number of entries per event-type LRU map.
	 * @default 1000
	 */
	maxEntries?: number;
	/**
	 * The event emitter (e.g. a Storely instance) to subscribe to for telemetry events.
	 * If provided, StorelyStats will automatically subscribe on construction.
	 */
	emitter?: IEventEmitter;
};

export class StorelyStats {
	private _hits = 0;
	private _misses = 0;
	private _sets = 0;
	private _deletes = 0;
	private _errors = 0;

	private _maxEntries: number = 1000;
	private _enabled: boolean = false;

	private readonly hitKeysMap = new Map<string, number>();
	private readonly missKeysMap = new Map<string, number>();
	private readonly setKeysMap = new Map<string, number>();
	private readonly deleteKeysMap = new Map<string, number>();
	private readonly errorKeysMap = new Map<string, number>();

	private _emitter?: IEventEmitter;
	private readonly _listeners = new Map<string, (event: StorelyTelemetryEvent) => void>();

	constructor(options?: StorelyStatsOptions) {
		if (options?.maxEntries !== undefined) {
			this._maxEntries = options.maxEntries;
		}

		if (options?.enabled !== undefined) {
			this._enabled = options.enabled;
		}

		this.reset();

		if (options?.emitter) {
			if (this._enabled === true) {
				this.subscribe(options.emitter);
			} else {
				this._emitter = options.emitter;
			}
		}
	}

	/**
	 * Total number of cache hits.
	 */
	public get hits(): number {
		return this._hits;
	}

	/**
	 * Total number of cache misses.
	 */
	public get misses(): number {
		return this._misses;
	}

	/**
	 * Total number of cache sets.
	 */
	public get sets(): number {
		return this._sets;
	}

	/**
	 * Total number of cache deletes.
	 */
	public get deletes(): number {
		return this._deletes;
	}

	/**
	 * Total number of cache errors.
	 */
	public get errors(): number {
		return this._errors;
	}

	/**
	 * Snapshot of the hit-keys map (allocation per call). Safe to mutate or
	 * iterate without affecting the LRU. For zero-allocation read access (e.g.
	 * a tight loop where you trust the consumer not to mutate), use `liveHitKeys`.
	 */
	public get hitKeys(): Map<string, number> {
		return new Map(this.hitKeysMap);
	}

	/**
	 * Live reference to the hit-keys Map. Treat as read-only; mutation corrupts
	 * the LRU invariant. Useful for zero-allocation hot paths.
	 */
	public get liveHitKeys(): Map<string, number> {
		return this.hitKeysMap;
	}

	/**
	 * Snapshot of the miss-keys map (allocation per call). Safe to mutate or
	 * iterate without affecting the LRU. For zero-allocation read access (e.g.
	 * a tight loop where you trust the consumer not to mutate), use `liveMissKeys`.
	 */
	public get missKeys(): Map<string, number> {
		return new Map(this.missKeysMap);
	}

	/**
	 * Live reference to the miss-keys Map. Treat as read-only; mutation corrupts
	 * the LRU invariant. Useful for zero-allocation hot paths.
	 */
	public get liveMissKeys(): Map<string, number> {
		return this.missKeysMap;
	}

	/**
	 * Snapshot of the set-keys map (allocation per call). Safe to mutate or
	 * iterate without affecting the LRU. For zero-allocation read access (e.g.
	 * a tight loop where you trust the consumer not to mutate), use `liveSetKeys`.
	 */
	public get setKeys(): Map<string, number> {
		return new Map(this.setKeysMap);
	}

	/**
	 * Live reference to the set-keys Map. Treat as read-only; mutation corrupts
	 * the LRU invariant. Useful for zero-allocation hot paths.
	 */
	public get liveSetKeys(): Map<string, number> {
		return this.setKeysMap;
	}

	/**
	 * Snapshot of the delete-keys map (allocation per call). Safe to mutate or
	 * iterate without affecting the LRU. For zero-allocation read access (e.g.
	 * a tight loop where you trust the consumer not to mutate), use `liveDeleteKeys`.
	 */
	public get deleteKeys(): Map<string, number> {
		return new Map(this.deleteKeysMap);
	}

	/**
	 * Live reference to the delete-keys Map. Treat as read-only; mutation corrupts
	 * the LRU invariant. Useful for zero-allocation hot paths.
	 */
	public get liveDeleteKeys(): Map<string, number> {
		return this.deleteKeysMap;
	}

	/**
	 * Snapshot of the error-keys map (allocation per call). Safe to mutate or
	 * iterate without affecting the LRU. For zero-allocation read access (e.g.
	 * a tight loop where you trust the consumer not to mutate), use `liveErrorKeys`.
	 */
	public get errorKeys(): Map<string, number> {
		return new Map(this.errorKeysMap);
	}

	/**
	 * Live reference to the error-keys Map. Treat as read-only; mutation corrupts
	 * the LRU invariant. Useful for zero-allocation hot paths.
	 */
	public get liveErrorKeys(): Map<string, number> {
		return this.errorKeysMap;
	}

	/**
	 * Returns a snapshot copy of the hit-keys map. Safe to mutate; does not
	 * affect internal LRU state. Prefer {@link hitKeys} in hot paths where
	 * allocation matters.
	 */
	public snapshotHitKeys(): Map<string, number> {
		return new Map(this.hitKeysMap);
	}

	/** Snapshot copy of the miss-keys map. See {@link snapshotHitKeys}. */
	public snapshotMissKeys(): Map<string, number> {
		return new Map(this.missKeysMap);
	}

	/** Snapshot copy of the set-keys map. See {@link snapshotHitKeys}. */
	public snapshotSetKeys(): Map<string, number> {
		return new Map(this.setKeysMap);
	}

	/** Snapshot copy of the delete-keys map. See {@link snapshotHitKeys}. */
	public snapshotDeleteKeys(): Map<string, number> {
		return new Map(this.deleteKeysMap);
	}

	/** Snapshot copy of the error-keys map. See {@link snapshotHitKeys}. */
	public snapshotErrorKeys(): Map<string, number> {
		return new Map(this.errorKeysMap);
	}

	/**
	 * Maximum number of entries per event-type LRU map.
	 * @default 1000
	 */
	public get maxEntries(): number {
		return this._maxEntries;
	}

	/**
	 * Set the maximum number of entries per event-type LRU map.
	 * @param {number} value the new maximum entries
	 */
	/* v8 ignore next 3 -- @preserve */
	public set maxEntries(value: number) {
		this._maxEntries = value;
	}

	/**
	 * Whether stats tracking is enabled.
	 * @default false
	 */
	public get enabled(): boolean {
		return this._enabled;
	}

	/**
	 * Enable or disable stats tracking. If false it will unsubscribe from the events
	 * @param {boolean} value true to enable, false to disable
	 */
	public set enabled(value: boolean) {
		this._enabled = value;

		if (this._enabled === false && this._listeners.size !== 0) {
			const emitter = this._emitter;
			this.unsubscribe();
			this._emitter = emitter;
		} else if (this._enabled === true && this._emitter && this._listeners.size === 0) {
			this.subscribe(this._emitter);
		}
	}

	/**
	 * Build a composite key from a telemetry event.
	 * Format: "namespace:key" if namespace is present, otherwise just "key".
	 */
	public buildKeyEventName(event: StorelyTelemetryEvent): string {
		if (event.namespace && event.key) {
			return `${event.namespace}:${event.key}`;
		}

		return event.key ?? "";
	}

	/**
	 * Increment the count for a key in an LRU-bounded map.
	 * Deletes and re-inserts to maintain LRU order, evicts the oldest entry when full.
	 */
	public incrementKeys(map: Map<string, number>, compositeKey: string): void {
		if (this.maxEntries <= 0 || !compositeKey) {
			return;
		}

		const current = map.get(compositeKey) ?? 0;
		map.delete(compositeKey);
		map.set(compositeKey, current + 1);
		if (map.size > this.maxEntries) {
			evictOldestEntry(map);
		}
	}

	/**
	 * Subscribe to telemetry events from an emitter (e.g. a Storely instance).
	 * Automatically increments the corresponding stat counters and LRU key maps on each event.
	 * @param {IEventEmitter} emitter the event emitter to subscribe to
	 */
	public subscribe(emitter: IEventEmitter): void {
		this.unsubscribe();

		this._emitter = emitter;

		const hitListener = (event: StorelyTelemetryEvent) => {
			this._hits++;
			this.incrementKeys(this.hitKeysMap, this.buildKeyEventName(event));
		};

		const missListener = (event: StorelyTelemetryEvent) => {
			this._misses++;
			this.incrementKeys(this.missKeysMap, this.buildKeyEventName(event));
		};

		const setListener = (event: StorelyTelemetryEvent) => {
			this._sets++;
			this.incrementKeys(this.setKeysMap, this.buildKeyEventName(event));
		};

		const deleteListener = (event: StorelyTelemetryEvent) => {
			this._deletes++;
			this.incrementKeys(this.deleteKeysMap, this.buildKeyEventName(event));
		};

		const errorListener = (event: StorelyTelemetryEvent) => {
			this._errors++;
			this.incrementKeys(this.errorKeysMap, this.buildKeyEventName(event));
		};

		this._listeners.set("stat:hit", hitListener);
		this._listeners.set("stat:miss", missListener);
		this._listeners.set("stat:set", setListener);
		this._listeners.set("stat:delete", deleteListener);
		this._listeners.set("stat:error", errorListener);

		emitter.on("stat:hit", hitListener);
		emitter.on("stat:miss", missListener);
		emitter.on("stat:set", setListener);
		emitter.on("stat:delete", deleteListener);
		emitter.on("stat:error", errorListener);
	}

	/**
	 * Unsubscribe from the currently subscribed emitter, removing all telemetry event listeners.
	 */
	public unsubscribe(): void {
		if (!this._emitter) {
			return;
		}

		for (const [eventName, listener] of this._listeners) {
			this._emitter.off(eventName, listener);
		}

		this._listeners.clear();
		this._emitter = undefined;
	}

	/**
	 * Reset all counters and LRU key maps to their initial state.
	 */
	public reset() {
		this._hits = 0;
		this._misses = 0;
		this._sets = 0;
		this._deletes = 0;
		this._errors = 0;
		this.hitKeysMap.clear();
		this.missKeysMap.clear();
		this.setKeysMap.clear();
		this.deleteKeysMap.clear();
		this.errorKeysMap.clear();
	}
}
