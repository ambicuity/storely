
> Valkey storage adapter for Storely

[![npm](https://img.shields.io/npm/v/@ambicuity/valkey.svg)](https://www.npmjs.com/package/@ambicuity/valkey)
[![npm](https://img.shields.io/npm/dm/@ambicuity/valkey)](https://npmjs.com/package/@ambicuity/valkey)

[Valkey](https://valkey.io) storage adapter for Storely.

Valkey is the open source replacement to Redis which decided to do a [dual license](https://redis.com/blog/redis-adopts-dual-source-available-licensing/) approach moving forward. Valkey is a drop-in replacement for Redis and is fully compatible with the Redis protocol.

We are using the [iovalkey](https://www.npmjs.com/package/iovalkey) which is a Node.js client for Valkey based on the `ioredis` client.

> **Driver note:** this adapter depends on `iovalkey` at `^0.3.x`. `iovalkey` is pre-1.0; its public API may change before its 1.0 release. If your application requires strict API stability, pin a specific minor version via your `package.json` overrides until `iovalkey` reaches 1.0.

## Table of Contents

- [Install](#install)
- [Usage](#usage)
- [Migrating to v6](#migrating-to-v6)
- [Constructor Options](#constructor-options)
- [Properties](#properties)
  - [namespace](#namespace)
  - [useSets](#usesets)
  - [useRedisSets (deprecated)](#useredisSets-deprecated)
  - [client](#client)
- [Methods](#methods)
  - [.get(key)](#getkey)
  - [.getMany(keys)](#getmanykeys)
  - [.set(key, value, ttl?)](#setkey-value-ttl)
  - [.setMany(entries)](#setmanyentries)
  - [.delete(key)](#deletekey)
  - [.deleteMany(keys)](#deletemanykeys)
  - [.has(key)](#haskey)
  - [.hasMany(keys)](#hasmanykeys)
  - [.clear()](#clear)
  - [.iterator()](#iterator)
  - [.disconnect()](#disconnect)
- [Clustering](#clustering)
- [License](#license)

# Install

```shell
npm install --save storely @ambicuity/valkey
```

# Usage

This is using the helper `createStorely` function to create a Storely instance with the Valkey storage adapter:

```js
import {createStorely} from '@ambicuity/valkey';

const storely = createStorely('redis://localhost:6379');
storely.on('error', handleConnectionError);
await storely.set('foo', 'bar');
console.log(await storely.get('foo')); // 'bar'
```

If you want to specify the `StorelyValkey` class directly, you can do so:

```js
import Storely from '@ambicuity/ambicore';
import StorelyValkey from '@ambicuity/valkey';

const storely = new Storely(new StorelyValkey('redis://user:pass@localhost:6379', { disable_resubscribing: true }));
```

Or you can manually create a storage adapter instance and pass it to Storely:

```js
import Storely from '@ambicuity/ambicore';
import StorelyValkey from '@ambicuity/valkey';

const StorelyValkey = new StorelyValkey('redis://user:pass@localhost:6379');
const storely = new Storely({ store: StorelyValkey });
```

Or reuse a previous Redis instance:

```js
import Storely from '@ambicuity/ambicore';
import Redis from 'iovalkey';
import StorelyValkey from '@ambicuity/valkey';

const redis = new Redis('redis://user:pass@localhost:6379');
const StorelyValkey = new StorelyValkey(redis);
const storely = new Storely({ store: StorelyValkey });
```

Or reuse a previous Redis cluster:

```js
import Storely from '@ambicuity/ambicore';
import Redis from 'iovalkey';
import StorelyValkey from '@ambicuity/valkey';

const redis = new Redis.Cluster('redis://user:pass@localhost:6379');
const StorelyValkey = new StorelyValkey(redis);
const storely = new Storely({ store: StorelyValkey });
```
## Migrating to v6

### Breaking changes

#### Properties instead of opts

In v6, all configuration options are exposed as top-level properties with getters and setters:

```js
// v6
store.useSets; // true
store.useSets = false;
```

The `opts` getter still exists for backward compatibility but should not be used for new code.

#### `useRedisSets` renamed to `useSets`

The `useRedisSets` option has been renamed to `useSets`. The `useRedisSets` property is still available as a deprecated getter/setter on the class but will be removed in a future version.

#### `redis` property renamed to `client`

The `redis` property has been renamed to `client` and is now properly typed as `Redis | Cluster` instead of `any`. Update any code that accesses the underlying iovalkey instance:

```js
// v5
store.redis;

// v6
store.client;
```

#### `useSets` default changed from `true` to `false`

The default value of `useSets` has changed from `true` to `false` for performance reasons. When enabled, a set is maintained for each namespace to track keys, which can lead to memory leaks in high-throughput scenarios. If you depend on the previous behavior, explicitly set `useSets: true` in your options:

```js
const store = new StorelyValkey('redis://localhost:6379', { useSets: true });
```

#### `useSets` key prefix changed from `namespace:` to `sets:`

When `useSets` is enabled, all keys (both data keys and the SET tracking key) now use a `sets:` prefix instead of `namespace:`. This prevents `WRONGTYPE` collisions between the SET tracking key and regular string data keys that could share the same name.

- **Data keys**: `sets:<namespace>:<key>` (was `namespace:<namespace>:<key>`)
- **SET tracking key**: `sets:<namespace>` (was `namespace:<namespace>`)

The `clear()` method automatically detects and cleans up legacy `namespace:`-prefixed SET keys, so no manual migration is needed.

## Constructor Options

`StorelyValkey` accepts a connection URI string, an options object, or an existing iovalkey `Redis`/`Cluster` instance. The options object accepts the following properties along with any [`RedisOptions`](https://github.com/valkey-io/iovalkey#connect-to-valkey) from the `iovalkey` library:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `uri` | `string` | `undefined` | Valkey connection URI |
| `useSets` | `boolean` | `false` | Whether to use sets for namespace key management |

## Properties

All configuration options are exposed as properties with getters and setters on the `StorelyValkey` instance. You can read or update them after construction.

### namespace

Get or set the namespace for the adapter. Used for key prefixing and scoping operations like `clear()`.

- Type: `string | undefined`
- Default: `undefined`

```js
const store = new StorelyValkey('redis://localhost:6379');
store.namespace = 'my-namespace';
console.log(store.namespace); // 'my-namespace'
```

### useSets

Get or set whether to use sets for key management. When `true`, a set is maintained for each namespace to track keys. When `false`, keys are prefixed with the namespace and pattern matching is used instead.

- Type: `boolean`
- Default: `false`

```js
const store = new StorelyValkey('redis://localhost:6379', { useSets: true });
console.log(store.useSets); // true
```

**Note**: When `useSets` is `true`, a set is maintained for each namespace which can lead to memory leaks in high-performance scenarios. This is why the default is `false`.

When `useSets` is enabled, all keys use the `sets:` prefix (e.g., `sets:myns:mykey`) to isolate them from non-useSets keys. The SET tracking key is stored at `sets:<namespace>`.

When `useSets` is `false`, the `clear()` function uses pattern matching (`KEYS` command) to find and delete keys, which may be slower on very large databases.

### useRedisSets (deprecated)

Deprecated alias for `useSets`. Use `useSets` instead.

### client

Get or set the underlying iovalkey `Redis` or `Cluster` client instance.

- Type: `Redis | Cluster`

```js
import Redis from 'iovalkey';

const store = new StorelyValkey('redis://localhost:6379');
console.log(store.client); // Redis instance

// Replace with a new instance
store.client = new Redis('redis://localhost:6380');
```

## Methods

### .get(key)

Returns the value for the given key. Returns `undefined` if the key does not exist.

```js
const value = await store.get('foo');
```

### .getMany(keys)

Returns an array of values for the given keys. Returns `undefined` for any key that does not exist.

```js
const values = await store.getMany(['foo', 'bar']);
```

### .set(key, value, ttl?)

Sets a value for the given key with an optional TTL in milliseconds.

```js
await store.set('foo', 'bar');
await store.set('foo', 'bar', 5000); // expires in 5 seconds
```

### .setMany(entries)

Sets multiple key-value pairs in a single batch operation using `MULTI/EXEC` transactions. Each entry is a `StorelyEntry<Value>` object (`{ key: string, value: Value, ttl?: number }`), where `Value` is inferred from the entries provided. Entries with `undefined` values are skipped. Returns a `boolean[]` with per-entry success tracking by inspecting each command's result. In cluster mode, entries are grouped by hash slot with results mapped back to the original order.

```js
const results = await store.setMany([
  { key: 'foo', value: 'bar' },
  { key: 'baz', value: 'qux', ttl: 5000 },
]); // [true, true]
```

### .delete(key)

Deletes a key-value pair from the store. Returns `true` if the key existed and was deleted, `false` otherwise.

```js
const deleted = await store.delete('foo');
```

### .deleteMany(keys)

Deletes multiple key-value pairs from the store in a single batch operation. Returns a `boolean[]` indicating whether each key was deleted.

```js
const results = await store.deleteMany(['foo', 'bar']); // [true, true]
```

### .has(key)

Returns `true` if the key exists in the store, `false` otherwise.

```js
const exists = await store.has('foo');
```

### .hasMany(keys)

Checks if multiple keys exist in the store in a single batch operation. Returns an array of booleans.

```js
const results = await store.hasMany(['foo', 'bar', 'baz']);
// [true, true, false]
```

### .clear()

Clears all entries from the store. If a namespace is set, only entries within that namespace are cleared.

```js
await store.clear();
```

### .iterator()

Returns an async iterator for iterating over all key-value pairs in the store. The iterator uses the namespace configured on the instance.

```js
for await (const [key, value] of store.iterator()) {
  console.log(key, value);
}
```

### .disconnect()

Disconnects from the Valkey server.

```js
await store.disconnect();
```

## Clustering

The adapter supports Valkey and Redis clusters via iovalkey's `Cluster` class. Pass a `Redis.Cluster` instance directly to the constructor:

```js
import StorelyValkey from '@ambicuity/valkey';
import Redis from 'iovalkey';

const cluster = new Redis.Cluster([
  { host: '127.0.0.1', port: 7001 },
  { host: '127.0.0.1', port: 7002 },
  { host: '127.0.0.1', port: 7003 },
]);
const store = new StorelyValkey(cluster);
```

Batch methods (`getMany`, `setMany`, `deleteMany`, `hasMany`) automatically group keys by hash slot and run separate transactions per slot group. This avoids `CROSSSLOT` errors without any extra configuration.

Single-key methods (`get`, `set`, `delete`, `has`) work automatically in cluster mode — iovalkey routes each command to the correct node.

### Cluster gotchas

- **`clear()` with `useSets: false` (the default)** uses the `KEYS` command, which only scans the node that receives the command. In cluster mode this may miss keys on other nodes. Set `useSets: true` if you need reliable `clear()` across all cluster nodes.
- **`iterator()` in cluster mode** uses `SCAN`, which only iterates keys on the node the command is routed to. It may not return all keys across the cluster.

## License

[MIT © Ritesh Rana](LICENSE)
