import type { ConnectionOptions } from "mysql2";

export type StorelyMysqlOptions = {
	uri?: string;
	table?: string;
	keyLength?: number;
	namespaceLength?: number;
	/**
	 * Interval in seconds between automatic expired-key cleanups via the
	 * MySQL EVENT scheduler. Note: this is the only Storely adapter option
	 * measured in seconds; all other adapter intervals (Storely core's
	 * `clearExpiredInterval`, Postgres's `clearExpiredInterval`, etc.) are
	 * in milliseconds. The unit difference reflects MySQL's native EVENT
	 * scheduler grammar (`EVERY n SECOND`).
	 *
	 * @default undefined (no automatic cleanup)
	 */
	intervalExpirationSeconds?: number;

	/**
	 * @deprecated Use `intervalExpirationSeconds`. The old name is accepted
	 * for backwards compatibility but emits a DeprecationWarning. Will be
	 * removed in the next minor release.
	 */
	intervalExpiration?: number;
	iterationLimit?: number;
} & ConnectionOptions;
