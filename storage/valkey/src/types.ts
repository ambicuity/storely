import type { Cluster, Redis as RedisInstance, RedisOptions } from "iovalkey";

export type StorelyValkeyOptions = RedisOptions & {
	uri?: string;
	useSets?: boolean;
	/**
	 * When `true`, `iterator()` and `clear()` are allowed to run against a
	 * cluster client and silently return only one shard's keys. Default is
	 * `false`: the adapter throws `StorelyClusterIteratorError` rather than
	 * losing data silently.
	 */
	allowPartialClusterScan?: boolean;
};

export type StorelyUriOptions = string | StorelyValkeyOptions | RedisInstance | Cluster;
