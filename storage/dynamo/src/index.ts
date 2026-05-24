import {
	Storely,
	type StorelyEntry,
	type StorelyStorageAdapter,
	type StorelyStorageGetResult,
} from "@ambicuity/storely";
import {
	CreateTableCommand,
	DescribeTableCommand,
	DynamoDB,
	type DynamoDBClientConfig,
	ResourceInUseException,
	ResourceNotFoundException,
	UpdateTimeToLiveCommand,
	waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";
import {
	type BatchGetCommandInput,
	type DeleteCommandInput,
	DynamoDBDocument,
	type GetCommandInput,
	type PutCommandInput,
	type ScanCommandInput,
	type ScanCommandOutput,
} from "@aws-sdk/lib-dynamodb";
import { Hookified } from "hookified";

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

export class StorelyDynamo extends Hookified implements StorelyStorageAdapter {
	/**
	 * Optional default TTL (milliseconds) applied when a `set` is called
	 * without an explicit `ttl`. `undefined` means no expiry — the previous
	 * silent 6-hour fallback was removed because it diverged from every
	 * other adapter and contradicted "permanent storage" expectations.
	 */
	private _defaultTtl: number | undefined;
	private _namespace?: string;
	private _tableName = "storely";
	private _endpoint?: string;
	private _client: DynamoDBDocument;
	private readonly _tableReady: Promise<void>;
	private _keyPrefixSeparator = ":";

	constructor(options: StorelyDynamoOptions | string) {
		super({ throwOnEmptyListeners: false });
		warnExperimentalOnce("@ambicuity/dynamo");
		options ??= {};
		if (typeof options === "string") {
			options = { endpoint: options };
		}

		const { tableName = "storely", namespace, defaultTtl, ...clientConfig } = options;

		this._tableName = tableName;
		this._endpoint = clientConfig.endpoint as string | undefined;
		this._defaultTtl = defaultTtl;

		if (namespace) {
			this._namespace = namespace;
		}

		this._client = DynamoDBDocument.from(new DynamoDB(clientConfig));

		this._tableReady = this.ensureTable(this._tableName).catch((error: unknown) => {
			this.emit("error", error);
		});
	}

	/**
	 * Gets the explicit default TTL (ms), or `undefined` if no default is set.
	 */
	public get defaultTtl(): number | undefined {
		return this._defaultTtl;
	}

	/**
	 * Sets the default TTL (ms). Pass `undefined` to write keys without expiry.
	 */
	public set defaultTtl(value: number | undefined) {
		this._defaultTtl = value;
	}

	/**
	 * Gets the namespace used to prefix keys.
	 */
	public get namespace(): string | undefined {
		return this._namespace;
	}

	/**
	 * Sets the namespace used to prefix keys.
	 */
	public set namespace(value: string | undefined) {
		this._namespace = value;
	}

	/**
	 * Gets the underlying DynamoDB Document client instance.
	 */
	public get client(): DynamoDBDocument {
		return this._client;
	}

	/**
	 * Sets the underlying DynamoDB Document client instance.
	 */
	public set client(value: DynamoDBDocument) {
		this._client = value;
	}

	/**
	 * Gets the DynamoDB table name.
	 */
	public get tableName(): string {
		return this._tableName;
	}

	/**
	 * Sets the DynamoDB table name.
	 */
	public set tableName(value: string) {
		this._tableName = value;
	}

	/**
	 * Gets the DynamoDB endpoint URL, if configured.
	 */
	public get endpoint(): string | undefined {
		return this._endpoint;
	}

	/**
	 * Sets the DynamoDB endpoint URL.
	 */
	public set endpoint(value: string | undefined) {
		this._endpoint = value;
	}

	/**
	 * Gets the separator between the namespace and key.
	 * @default ':'
	 */
	public get keyPrefixSeparator(): string {
		return this._keyPrefixSeparator;
	}

	/**
	 * Sets the separator between the namespace and key.
	 */
	public set keyPrefixSeparator(value: string) {
		this._keyPrefixSeparator = value;
	}

	/**
	 * Creates a prefixed key by prepending the namespace and separator.
	 * @param key - The key to prefix
	 * @param namespace - The namespace to prepend. If not provided, the key is returned as-is.
	 * @returns The prefixed key (e.g., `'namespace:key'`), or the original key if no namespace is given.
	 */
	public createKeyPrefix(key: string, namespace?: string): string {
		if (namespace) {
			return `${namespace}${this._keyPrefixSeparator}${key}`;
		}

		return key;
	}

	/**
	 * Removes the namespace prefix from a key.
	 * @param key - The key to strip the prefix from
	 * @param namespace - The namespace prefix to remove. If not provided, the key is returned as-is.
	 * @returns The key without the namespace prefix.
	 */
	public removeKeyPrefix(key: string, namespace?: string): string {
		if (namespace) {
			return key.replace(`${namespace}${this._keyPrefixSeparator}`, "");
		}

		return key;
	}

	/**
	 * Formats a key by prepending the namespace if one is set. Avoids double-prefixing
	 * by checking if the key already starts with the namespace prefix.
	 * @param key - The key to format
	 * @returns The formatted key with namespace prefix, or the original key if no namespace is set.
	 */
	public formatKey(key: string): string {
		if (!this._namespace) {
			return key;
		}

		const prefix = `${this._namespace}${this._keyPrefixSeparator}`;
		if (key.startsWith(prefix)) {
			return key;
		}

		return `${prefix}${key}`;
	}

	/**
	 * Stores a value in DynamoDB. Uses a 6-hour default TTL if no TTL is specified.
	 * @param key - The key to store
	 * @param value - The value to store
	 * @param ttl - Optional TTL in milliseconds
	 */
	public async set(key: string, value: unknown, ttl?: number): Promise<boolean> {
		try {
			await this._tableReady;

			const effectiveTtl = typeof ttl === "number" ? ttl : this._defaultTtl;
			const expiresAt =
				typeof effectiveTtl === "number"
					? Math.floor((Date.now() + (effectiveTtl + 1000)) / 1000)
					: undefined;

			const item: Record<string, unknown> = {
				id: this.formatKey(key),
				value,
			};
			if (expiresAt !== undefined) item.expiresAt = expiresAt;

			const putInput: PutCommandInput = {
				TableName: this._tableName,
				Item: item,
			};

			await this._client.put(putInput);
			return true;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Stores multiple values in DynamoDB.
	 * @param entries - An array of objects containing key, value, and optional ttl
	 */
	public async setMany<Value>(entries: StorelyEntry<Value>[]): Promise<boolean[] | undefined> {
		try {
			await this._tableReady;

			if (entries.length === 0) {
				return entries.map(() => true);
			}

			const putRequests = entries.map(({ key, value, ttl }) => {
				const effectiveTtl = typeof ttl === "number" ? ttl : this._defaultTtl;
				const expiresAt =
					typeof effectiveTtl === "number"
						? Math.floor((Date.now() + (effectiveTtl + 1000)) / 1000)
						: undefined;

				const item: Record<string, unknown> = {
					id: this.formatKey(key),
					value,
				};
				if (expiresAt !== undefined) item.expiresAt = expiresAt;

				return { PutRequest: { Item: item } };
			});

			const results = new Array<boolean>(entries.length).fill(true);

			// Build a map from formatted key to original index for unprocessed item lookup
			const keyToIndex = new Map<string, number>();
			for (let idx = 0; idx < putRequests.length; idx++) {
				const id = putRequests[idx].PutRequest.Item.id as string;
				keyToIndex.set(id, idx);
			}

			// BatchWrite supports max 25 items per request
			const chunkSize = 25;
			for (let i = 0; i < putRequests.length; i += chunkSize) {
				const chunk = putRequests.slice(i, i + chunkSize);
				const failed = await this.batchWriteWithBackoff(
					chunk as Array<Record<string, unknown>>,
					(req) => {
						const id = (req as { PutRequest?: { Item?: { id?: string } } }).PutRequest?.Item?.id;
						return id ? keyToIndex.get(id) : undefined;
					},
				);
				for (const idx of failed) {
					results[idx] = false;
				}
			}

			return results;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return entries.map(() => false);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Send a BatchWrite request and retry UnprocessedItems with exponential
	 * backoff. Returns the indices (relative to the caller's input array)
	 * that ultimately failed after all retries.
	 *
	 * Caller provides:
	 *  - `requests`: a chunk of at most 25 PutRequest/DeleteRequest items.
	 *  - `indexOf`: maps a request back to its index in the caller's input
	 *    array (used to mark per-key failure on the caller's result vector).
	 */
	private async batchWriteWithBackoff(
		requests: Array<Record<string, unknown>>,
		indexOf: (req: Record<string, unknown>) => number | undefined,
	): Promise<number[]> {
		const MAX_ATTEMPTS = 4;
		const BACKOFF_MS = [100, 200, 400, 800];

		let pending = requests;
		const failedIndices: number[] = [];

		for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
			const response = await this._client.batchWrite({
				RequestItems: { [this._tableName]: pending },
			});

			const unprocessed = response.UnprocessedItems?.[this._tableName];
			if (!unprocessed || unprocessed.length === 0) {
				return failedIndices;
			}

			if (attempt === MAX_ATTEMPTS - 1) {
				for (const req of unprocessed) {
					const idx = indexOf(req as Record<string, unknown>);
					if (idx !== undefined) failedIndices.push(idx);
				}
				return failedIndices;
			}

			await new Promise((resolve) => setTimeout(resolve, BACKOFF_MS[attempt]));
			pending = unprocessed as Array<Record<string, unknown>>;
		}

		return failedIndices;
	}

	/**
	 * Retrieves a value from DynamoDB.
	 * @param key - The key to retrieve
	 * @returns The stored value, or `undefined` if the key does not exist.
	 */
	public async get<Value>(key: string): Promise<StorelyStorageGetResult<Value>> {
		try {
			await this._tableReady;

			const getInput: GetCommandInput = {
				TableName: this._tableName,
				Key: {
					id: this.formatKey(key),
				},
			};
			const { Item } = await this._client.get(getInput);
			if (!Item) {
				return undefined as StorelyStorageGetResult<Value>;
			}

			// expiresAt includes a +1s buffer for DynamoDB's native TTL, so subtract 1 for accurate check
			const nowInSeconds = Math.floor(Date.now() / 1000);
			if (typeof Item.expiresAt === "number" && Item.expiresAt - 1 <= nowInSeconds) {
				await this.delete(key);
				return undefined as StorelyStorageGetResult<Value>;
			}

			return Item.value as StorelyStorageGetResult<Value>;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return undefined as StorelyStorageGetResult<Value>;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Retrieves multiple values from DynamoDB.
	 * @param keys - An array of keys to retrieve
	 * @returns An array of stored data corresponding to each key.
	 */
	public async getMany<Value>(
		keys: string[],
	): Promise<Array<StorelyStorageGetResult<Value | undefined>>> {
		try {
			await this._tableReady;

			const formattedKeys = keys.map((key) => this.formatKey(key));
			const allItems: Record<string, unknown>[] = [];

			// BatchGetItem supports max 100 keys per request
			const chunkSize = 100;
			for (let i = 0; i < formattedKeys.length; i += chunkSize) {
				const chunk = formattedKeys.slice(i, i + chunkSize);
				let unprocessedKeys: BatchGetCommandInput["RequestItems"] | undefined = {
					[this._tableName]: {
						Keys: chunk.map((key) => ({ id: key })),
					},
				};

				while (unprocessedKeys && Object.keys(unprocessedKeys).length > 0) {
					const batchGetInput: BatchGetCommandInput = {
						RequestItems: unprocessedKeys,
					};
					const result = await this._client.batchGet(batchGetInput);
					const items = result.Responses?.[this._tableName] ?? [];
					allItems.push(...items);
					unprocessedKeys =
						result.UnprocessedKeys && Object.keys(result.UnprocessedKeys).length > 0
							? result.UnprocessedKeys
							: undefined;
				}
			}

			const nowInSeconds = Math.floor(Date.now() / 1000);
			const itemMap = new Map(allItems.map((item) => [item?.id, item]));
			const expiredKeys: string[] = [];
			const results = formattedKeys.map((key) => {
				const item = itemMap.get(key);
				if (!item) {
					return undefined as StorelyStorageGetResult<Value>;
				}

				if (typeof item.expiresAt === "number" && item.expiresAt - 1 <= nowInSeconds) {
					expiredKeys.push(key);
					return undefined as StorelyStorageGetResult<Value>;
				}

				return item.value as StorelyStorageGetResult<Value>;
			});

			// Delete expired entries
			if (expiredKeys.length > 0) {
				await this.deleteMany(expiredKeys);
			}

			return results;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return keys.map(() => undefined as StorelyStorageGetResult<Value>);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Deletes a key from DynamoDB.
	 * @param key - The key to delete
	 * @returns `true` if the key was deleted, `false` otherwise.
	 */
	public async delete(key: string) {
		try {
			await this._tableReady;

			const deleteInput: DeleteCommandInput = {
				TableName: this._tableName,
				Key: {
					id: this.formatKey(key),
				},
				ReturnValues: "ALL_OLD",
			};

			const { Attributes } = await this._client.delete(deleteInput);
			return Boolean(Attributes);
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Deletes multiple keys from DynamoDB.
	 * @param keys - An array of keys to delete
	 * @returns An array of booleans indicating whether each key was successfully deleted.
	 */
	public async deleteMany(keys: string[]): Promise<boolean[]> {
		try {
			await this._tableReady;

			if (keys.length === 0) return [];

			const existingKeys = await this.hasMany(keys);

			const deleteRequests: Array<Record<string, unknown>> = [];
			const deleteIndices: number[] = [];

			for (let i = 0; i < keys.length; i++) {
				if (existingKeys[i]) {
					deleteRequests.push({
						DeleteRequest: {
							Key: { id: this.formatKey(keys[i]) },
						},
					});
					deleteIndices.push(i);
				}
			}

			const results = new Array<boolean>(keys.length).fill(false);

			if (deleteRequests.length === 0) return results;

			const keyToIndex = new Map<string, number>();
			for (let idx = 0; idx < deleteRequests.length; idx++) {
				const id = (deleteRequests[idx] as { DeleteRequest?: { Key?: { id?: string } } }).DeleteRequest?.Key?.id as string;
				keyToIndex.set(id, idx);
			}

			const failedIndices = new Set<number>();
			const chunkSize = 25;
			for (let i = 0; i < deleteRequests.length; i += chunkSize) {
				const chunk = deleteRequests.slice(i, i + chunkSize);
				const failed = await this.batchWriteWithBackoff(
					chunk,
					(req) => {
						const id = (req as { DeleteRequest?: { Key?: { id?: string } } }).DeleteRequest?.Key?.id;
						return id ? keyToIndex.get(id) : undefined;
					},
				);
				for (const idx of failed) {
					failedIndices.add(idx);
				}
			}

			for (let i = 0; i < deleteIndices.length; i++) {
				if (!failedIndices.has(i)) {
					results[deleteIndices[i]] = true;
				}
			}

			return results;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return keys.map(() => false);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Clears data from DynamoDB. If a namespace is set, only keys with
	 * the namespace prefix are deleted. Otherwise, all keys are deleted.
	 */
	public async clear() {
		try {
			await this._tableReady;

			// DynamoDB Scan returns at most 1 MB per page. Loop until
			// LastEvaluatedKey is undefined so tables larger than one page
			// are fully cleared. Previous implementation processed only
			// the first page, silently leaving the rest of the table intact.
			let exclusiveStartKey: Record<string, unknown> | undefined;
			do {
				const scanResult = await this._client.scan({
					TableName: this._tableName,
					ExclusiveStartKey: exclusiveStartKey,
				});

				const keys = this.extractKey(scanResult);
				if (keys.length > 0) {
					await this.deleteMany(keys);
				}

				exclusiveStartKey = scanResult.LastEvaluatedKey as Record<string, unknown> | undefined;
			} while (exclusiveStartKey);
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Checks whether a key exists in DynamoDB.
	 * @param key - The key to check
	 * @returns `true` if the key exists, `false` otherwise.
	 */
	public async has(key: string): Promise<boolean> {
		try {
			await this._tableReady;

			const getInput: GetCommandInput = {
				TableName: this._tableName,
				Key: {
					id: this.formatKey(key),
				},
			};
			const { Item } = await this._client.get(getInput);
			if (!Item) {
				return false;
			}

			// expiresAt includes a +1s buffer for DynamoDB's native TTL, so subtract 1 for accurate check
			const nowInSeconds = Math.floor(Date.now() / 1000);
			if (typeof Item.expiresAt === "number" && Item.expiresAt - 1 <= nowInSeconds) {
				await this.delete(key);
				return false;
			}

			return Item.value !== undefined;
			/* v8 ignore start -- @preserve */
		} catch {
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Checks whether multiple keys exist in DynamoDB.
	 * @param keys - An array of keys to check
	 * @returns An array of booleans indicating whether each key exists.
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		try {
			await this._tableReady;

			const formattedKeys = keys.map((key) => this.formatKey(key));
			const allItems: Record<string, unknown>[] = [];

			// BatchGetItem supports max 100 keys per request
			const chunkSize = 100;
			for (let i = 0; i < formattedKeys.length; i += chunkSize) {
				const chunk = formattedKeys.slice(i, i + chunkSize);
				let unprocessedKeys: BatchGetCommandInput["RequestItems"] | undefined = {
					[this._tableName]: {
						Keys: chunk.map((key) => ({ id: key })),
					},
				};

				while (unprocessedKeys && Object.keys(unprocessedKeys).length > 0) {
					const batchGetInput: BatchGetCommandInput = {
						RequestItems: unprocessedKeys,
					};
					const result = await this._client.batchGet(batchGetInput);
					const items = result.Responses?.[this._tableName] ?? [];
					allItems.push(...items);
					unprocessedKeys =
						result.UnprocessedKeys && Object.keys(result.UnprocessedKeys).length > 0
							? result.UnprocessedKeys
							: undefined;
				}
			}

			const nowInSeconds = Math.floor(Date.now() / 1000);
			const itemMap = new Map(allItems.map((item) => [item?.id, item]));
			const expiredKeys: string[] = [];
			const results = formattedKeys.map((key) => {
				const item = itemMap.get(key);
				if (!item || item.value === undefined) {
					return false;
				}

				if (typeof item.expiresAt === "number" && item.expiresAt - 1 <= nowInSeconds) {
					expiredKeys.push(key);
					return false;
				}

				return true;
			});

			if (expiredKeys.length > 0) {
				await this.deleteMany(expiredKeys);
			}

			return results;
			/* v8 ignore start -- @preserve */
		} catch {
			return keys.map(() => false);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Disconnects from the DynamoDB client. This is a no-op for DynamoDB
	 * since it uses HTTP requests and does not maintain a persistent connection.
	 */
	public async disconnect(): Promise<void> {
		// DynamoDB uses HTTP requests, no persistent connection to close.
	}

	/**
	 * Iterates over all key-value pairs in the store matching the configured namespace.
	 * @yields `[key, value]` pairs as an async generator.
	 */
	public async *iterator<Value>(): AsyncGenerator<
		Array<string | Awaited<Value> | undefined>,
		void
	> {
		await this._tableReady;

		const prefix = this._namespace ? `${this._namespace}${this._keyPrefixSeparator}` : "";
		let lastEvaluatedKey: Record<string, unknown> | undefined;

		do {
			const scanParams: ScanCommandInput = {
				TableName: this._tableName,
				ExclusiveStartKey: lastEvaluatedKey,
			};

			if (prefix) {
				scanParams.FilterExpression = "begins_with(id, :prefix)";
				scanParams.ExpressionAttributeValues = { ":prefix": prefix };
			}

			const scanResult = await this._client.scan(scanParams);

			lastEvaluatedKey = scanResult.LastEvaluatedKey as Record<string, unknown> | undefined;

			const nowInSeconds = Math.floor(Date.now() / 1000);
			for (const item of scanResult.Items ?? []) {
				/* v8 ignore next 3 -- @preserve */
				if (typeof item.expiresAt === "number" && item.expiresAt - 1 <= nowInSeconds) {
					await this.delete(item.id as string);
					continue;
				}

				yield [item.id as string, item.value as Awaited<Value>];
			}
		} while (lastEvaluatedKey);
	}

	/**
	 * Extracts keys from a DynamoDB scan result, filtering by namespace.
	 * @param output - The scan command output
	 * @param keyProperty - The property name for the key field (default: 'id')
	 * @returns An array of matching keys.
	 */
	public extractKey(output: ScanCommandOutput, keyProperty = "id"): string[] {
		const prefix = this._namespace ? `${this._namespace}${this._keyPrefixSeparator}` : "";
		return (output.Items ?? [])
			.map((item) => item[keyProperty])
			.filter((key) => key.startsWith(prefix));
	}

	/**
	 * Ensures the DynamoDB table exists and is active.
	 * @param tableName - The table name to check or create
	 */
	public async ensureTable(tableName: string): Promise<void> {
		try {
			const response = await this._client.send(new DescribeTableCommand({ TableName: tableName }));
			// Table exists but may be in CREATING status - wait if needed
			if (response.Table?.TableStatus !== "ACTIVE") {
				await waitUntilTableExists(
					{ client: this._client, maxWaitTime: 60 },
					{ TableName: tableName },
				);
			}
		} catch (error) {
			if (
				error instanceof ResourceNotFoundException ||
				(error as Error).name === "ResourceNotFoundException"
			) {
				await this.createTable(tableName);
			} else {
				throw error;
			}
		}
	}

	/**
	 * Creates a new DynamoDB table with TTL support.
	 * @param tableName - The table name to create
	 */
	public async createTable(tableName: string): Promise<void> {
		try {
			// Check if the table already exists before attempting to create it
			const response = await this._client.send(new DescribeTableCommand({ TableName: tableName }));

			/* v8 ignore start -- @preserve */
			// Table already exists - wait for it to become active if needed
			if (response.Table?.TableStatus !== "ACTIVE") {
				await waitUntilTableExists(
					{ client: this._client, maxWaitTime: 60 },
					{ TableName: tableName },
				);
			}

			return;
		} catch (error) {
			// Table does not exist, proceed to create it
			if (
				!(error instanceof ResourceNotFoundException) &&
				(error as Error).name !== "ResourceNotFoundException"
			) {
				throw error;
			}
			/* v8 ignore stop */
		}

		try {
			await this._client.send(
				new CreateTableCommand({
					TableName: tableName,
					KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
					AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }],
					BillingMode: "PAY_PER_REQUEST",
				}),
			);

			await waitUntilTableExists(
				{ client: this._client, maxWaitTime: 60 },
				{ TableName: tableName },
			);

			try {
				await this._client.send(
					new UpdateTimeToLiveCommand({
						TableName: tableName,
						TimeToLiveSpecification: {
							AttributeName: "expiresAt",
							Enabled: true,
						},
					}),
				);
			} catch {
				// TTL may already be enabled by a concurrent creator - safe to ignore
			}
		} catch (error) {
			/* v8 ignore next -- @preserve */
			if (
				error instanceof ResourceInUseException ||
				(error as Error).name === "ResourceInUseException"
			) {
				await waitUntilTableExists(
					{ client: this._client, maxWaitTime: 60 },
					{ TableName: tableName },
				);

				// Ensure TTL is enabled even when we lost the table creation race
				try {
					await this._client.send(
						new UpdateTimeToLiveCommand({
							TableName: tableName,
							TimeToLiveSpecification: {
								AttributeName: "expiresAt",
								Enabled: true,
							},
						}),
					);
				} catch {
					// TTL may already be enabled - safe to ignore
				}
			} else {
				throw error;
			}
		}
	}
}

export default StorelyDynamo;
export type StorelyDynamoOptions = {
	namespace?: string;
	tableName?: string;
	/**
	 * Default TTL (milliseconds) applied to keys written without an explicit
	 * `ttl` argument. Omit (or set to `undefined`) for permanent storage —
	 * the adapter no longer applies a hidden 6-hour fallback.
	 *
	 * Note: DynamoDB TTL is best-effort and may take up to 48 hours to
	 * actually delete expired items. Lazy expiry checks compensate on read.
	 */
	defaultTtl?: number;
} & DynamoDBClientConfig;

/**
 * Creates a Storely instance with the DynamoDB adapter.
 * @param options - Options for the adapter including DynamoDB client configuration and table settings.
 * @returns A Storely instance with the DynamoDB adapter
 */
export function createStorely(options?: StorelyDynamoOptions | string): Storely {
	const adapter = new StorelyDynamo(options ?? {});

	if (typeof options === "object" && options?.namespace) {
		adapter.namespace = options.namespace;
		const storely = new Storely(adapter, {
			namespace: options.namespace,
		});

		return storely;
	}

	const storely = new Storely(adapter);
	storely.namespace = undefined; // Ensure no namespace is set
	return storely;
}

export { Storely } from "@ambicuity/storely";
