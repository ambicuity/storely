/**
 * Optional transaction interface for storage adapters that support ACID operations.
 *
 * Not all adapters implement this interface. Adapters that do support transactions
 * (e.g., PostgreSQL, MySQL, MongoDB) can provide atomic multi-operation semantics.
 * Adapters that don't support transactions will throw an error if you try to use them.
 *
 * @example
 * ```ts
 * const storely = new Storely({ store: new StorelyPostgres(uri) });
 *
 * // Check if transactions are supported
 * if (storely.supportsTransactions) {
 *   await storely.transaction(async (tx) => {
 *     await tx.set('key1', 'value1');
 *     await tx.set('key2', 'value2');
 *     // Both operations succeed or both fail
 *   });
 * }
 * ```
 *
 * @module transaction
 */

import type { StorelyStorageAdapter } from "./types/adapters.js";

/**
 * Interface for a transactional storage adapter.
 * Adapters that support ACID transactions should implement this interface.
 */
export interface StorelyTransactionAdapter extends StorelyStorageAdapter {
	/**
	 * Begin a new transaction. Returns a transaction context.
	 * The transaction context provides the same operations as the storage adapter,
	 * but all operations are executed within the transaction scope.
	 */
	begin(): Promise<StorelyTransactionContext>;

	/**
	 * Commit the current transaction. All operations within the transaction
	 * are persisted atomically.
	 */
	commit(): Promise<void>;

	/**
	 * Rollback the current transaction. All operations within the transaction
	 * are discarded.
	 */
	rollback(): Promise<void>;
}

/**
 * Context for a transaction. Provides the same operations as a storage adapter,
 * but all operations are executed within the transaction scope.
 */
export interface StorelyTransactionContext {
	/**
	 * Get a value by key within the transaction.
	 */
	get<T>(key: string): Promise<T | undefined>;

	/**
	 * Set a value by key within the transaction.
	 */
	set(key: string, value: unknown, ttl?: number): Promise<boolean>;

	/**
	 * Delete a key within the transaction.
	 */
	delete(key: string): Promise<boolean>;

	/**
	 * Check if a key exists within the transaction.
	 */
	has(key: string): Promise<boolean>;
}

/**
 * Options for transaction execution.
 */
export interface StorelyTransactionOptions {
	/**
	 * Isolation level for the transaction.
	 * Default is adapter-specific.
	 */
	isolationLevel?: "read-uncommitted" | "read-committed" | "repeatable-read" | "serializable";

	/**
	 * Timeout in milliseconds for the transaction.
	 * If the transaction doesn't complete within this time, it will be rolled back.
	 * Default is adapter-specific.
	 */
	timeout?: number;

	/**
	 * Maximum number of retry attempts for transient failures.
	 * Default is 0 (no retries).
	 */
	maxRetries?: number;
}

/**
 * Type guard to check if an adapter supports transactions.
 */
export function isTransactionAdapter(
	adapter: StorelyStorageAdapter,
): adapter is StorelyTransactionAdapter {
	return (
		typeof (adapter as StorelyTransactionAdapter).begin === "function" &&
		typeof (adapter as StorelyTransactionAdapter).commit === "function" &&
		typeof (adapter as StorelyTransactionAdapter).rollback === "function"
	);
}
