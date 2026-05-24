/**
 * Shared utilities for SQL-based storage adapters.
 *
 * - `getExpiresFromValue` - TTL extraction from serialized values (all SQL adapters)
 * - `toTableString` - Table name sanitization (all SQL adapters)
 * - `ClearExpiredTimer` - Cleanup timer management (SQLite, PostgreSQL, RocksDB)
 * - `escapeIdentifier` - SQL injection prevention (SQLite, PostgreSQL only — MySQL uses backticks)
 *
 * @module sql-utils
 */

/**
 * Extracts the `expires` timestamp from a serialized Storely value.
 *
 * The Storely core serializes data as JSON like `{"value":"...","expires":1234567890}`
 * or as a `StorelyValue` object directly. This function handles both cases.
 *
 * @param value - The serialized value string or object to inspect.
 * @returns The expires timestamp as a number, or `null` if not present or not parseable.
 *
 * @example
 * ```ts
 * // From JSON string
 * getExpiresFromValue('{"value":"bar","expires":1234567890}') // 1234567890
 *
 * // From object
 * getExpiresFromValue({ value: "bar", expires: 1234567890 }) // 1234567890
 *
 * // Missing expires
 * getExpiresFromValue('{"value":"bar"}') // null
 * getExpiresFromValue({ value: "bar" }) // null
 *
 * // Invalid input
 * getExpiresFromValue('not json') // null
 * ```
 */
// biome-ignore lint/suspicious/noExplicitAny: value can be any type from storage
export function getExpiresFromValue(value: any): number | null {
	// biome-ignore lint/suspicious/noExplicitAny: parsed data can be any type
	let data: any;
	if (typeof value === "string") {
		try {
			data = JSON.parse(value);
		} catch {
			return null;
		}
	} else {
		data = value;
	}

	if (data && typeof data === "object" && typeof data.expires === "number") {
		return data.expires;
	}

	return null;
}

/**
 * Escapes a SQL identifier (table, schema, or column name) to prevent SQL injection.
 * Uses double-quote escaping as per the SQL standard (supported by SQLite and PostgreSQL).
 *
 * **Note:** MySQL uses backtick escaping, not double-quote escaping.
 * MySQL adapters should implement their own `escapeIdentifier()` using backticks.
 *
 * @param identifier - The raw identifier to escape.
 * @returns The escaped identifier wrapped in double quotes.
 *
 * @example
 * ```ts
 * escapeIdentifier('users') // '"users"'
 * escapeIdentifier('my"table') // '"my""table"'  (double quotes escaped)
 * escapeIdentifier('storely') // '"storely"'
 * ```
 */
export function escapeIdentifier(identifier: string): string {
	return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * Sanitizes a table name for safe use in SQL statements.
 * Strips all non-alphanumeric characters (except underscores) and ensures
 * the name starts with a letter (prepends `_` if it starts with a digit).
 *
 * @param input - The raw table name to sanitize.
 * @returns The sanitized table name.
 * @throws {Error} If the sanitized result is empty (input contained only special characters).
 *
 * @example
 * ```ts
 * toTableString('users') // 'users'
 * toTableString('my-table!') // 'mytable'
 * toTableString('123table') // '_123table'
 * toTableString('!!!') // Error: Invalid table name
 * ```
 */
export function toTableString(input: string): string {
	const sanitized = String(input).replace(/[^a-zA-Z0-9_]/g, "");
	if (sanitized.length === 0) {
		throw new Error("Invalid table name: must contain alphanumeric characters");
	}
	return /^[a-zA-Z]/.test(sanitized) ? sanitized : `_${sanitized}`;
}

/**
 * Configuration for the expired-entry cleanup timer.
 */
export type ClearExpiredTimerConfig = {
	/** The interval in milliseconds between cleanup runs. 0 disables the timer. */
	interval: number;
	/** The function to call on each interval tick. */
	onTick: () => Promise<void>;
	/** The function to call on error (typically `this.emit("error", error)`). */
	onError: (error: unknown) => void;
};

/**
 * Manages an automatic expired-entry cleanup timer with `unref()` support.
 *
 * The timer uses `unref()` so it won't keep the Node.js process alive.
 * It's designed to be composed into SQL adapter classes.
 *
 * @example
 * ```ts
 * class MyAdapter {
 *   private _timer = new ClearExpiredTimer({
 *     interval: 60_000,
 *     onTick: () => this.clearExpired(),
 *     onError: (err) => this.emit("error", err),
 *   });
 *
 *   set clearExpiredInterval(ms: number) {
 *     this._timer.interval = ms;
 *   }
 *
 *   async disconnect() {
 *     this._timer.stop();
 *   }
 * }
 * ```
 */
export class ClearExpiredTimer {
	private _timer?: ReturnType<typeof setInterval>;
	private _config: ClearExpiredTimerConfig;

	constructor(config: ClearExpiredTimerConfig) {
		this._config = config;
		this.start();
	}

	/**
	 * Get the current interval in milliseconds.
	 */
	get interval(): number {
		return this._config.interval;
	}

	/**
	 * Set the interval in milliseconds. Restarts the timer if the value changes.
	 * Setting to 0 disables the timer.
	 */
	set interval(ms: number) {
		this._config.interval = ms;
		this.start();
	}

	/**
	 * Start or restart the timer. If the interval is 0 or negative, the timer is stopped.
	 */
	start(): void {
		this.stop();
		if (this._config.interval > 0) {
			this._timer = setInterval(async () => {
				try {
					await this._config.onTick();
				} catch (error) {
					/* v8 ignore next -- @preserve */
					this._config.onError(error);
				}
			}, this._config.interval);
			this._timer.unref();
		}
	}

	/**
	 * Stop the timer and clear the reference.
	 */
	stop(): void {
		if (this._timer) {
			clearInterval(this._timer);
			this._timer = undefined;
		}
	}
}
