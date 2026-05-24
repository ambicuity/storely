/**
 * Performance benchmark comparing Storely against competitors.
 *
 * Run: pnpm tsx scripts/benchmark-competitors.ts
 *
 * Compares:
 * - Storely (in-memory, no serialization)
 * - Storely (in-memory, with JSON serialization)
 * - Native Map (baseline)
 * - lru-cache
 * - Keyv
 * - node-cache
 * - unstorage
 */

async function main() {
	const { default: Storely } = await import("@ambicuity/storely");
	const { createLRU } = await import("lru.min");
	const { default: Keyv } = await import("keyv");
	const NodeCache = (await import("node-cache")).default;
	const { createStorage } = await import("unstorage");

	const iterations = 10000;
	const keys = Array.from({ length: iterations }, (_, i) => `key:${i}`);
	const values = Array.from({ length: iterations }, (_, i) => ({
		id: i,
		name: `user-${i}`,
		email: `user${i}@example.com`,
		data: { nested: true, count: i },
	}));

	// Warmup
	for (let i = 0; i < 100; i++) {
		await new Storely({ serialization: false }).set(keys[i], values[i]);
	}

	console.log(`\nBenchmark: ${iterations} set + ${iterations} get operations\n`);
	console.log("─".repeat(70));

	// --- Native Map (baseline) ---
	const map = new Map();
	const mapStart = performance.now();
	for (let r = 0; r < 5; r++) {
		for (let i = 0; i < iterations; i++) {
			map.set(keys[i], values[i]);
		}
		for (let i = 0; i < iterations; i++) {
			map.get(keys[i]);
		}
	}
	const mapTime = (performance.now() - mapStart) / 5;

	// --- Storely in-memory (fast path - no serialization) ---
	const storely = new Storely({ serialization: false });
	const storelyFastStart = performance.now();
	for (let r = 0; r < 5; r++) {
		for (let i = 0; i < iterations; i++) {
			await storely.set(keys[i], values[i]);
		}
		for (let i = 0; i < iterations; i++) {
			await storely.get(keys[i]);
		}
	}
	const storelyFastTime = (performance.now() - storelyFastStart) / 5;

	// --- Storely with JSON serialization ---
	const storelyJson = new Storely();
	const storelyJsonStart = performance.now();
	for (let r = 0; r < 5; r++) {
		for (let i = 0; i < iterations; i++) {
			await storelyJson.set(keys[i], values[i]);
		}
		for (let i = 0; i < iterations; i++) {
			await storelyJson.get(keys[i]);
		}
	}
	const storelyJsonTime = (performance.now() - storelyJsonStart) / 5;

	// --- lru-cache ---
	const lru = createLRU({ max: iterations });
	const lruStart = performance.now();
	for (let r = 0; r < 5; r++) {
		for (let i = 0; i < iterations; i++) {
			lru.set(keys[i], values[i]);
		}
		for (let i = 0; i < iterations; i++) {
			lru.get(keys[i]);
		}
	}
	const lruTime = (performance.now() - lruStart) / 5;

	// --- Keyv ---
	const keyv = new Keyv();
	const keyvStart = performance.now();
	for (let r = 0; r < 5; r++) {
		for (let i = 0; i < iterations; i++) {
			await keyv.set(keys[i], values[i]);
		}
		for (let i = 0; i < iterations; i++) {
			await keyv.get(keys[i]);
		}
	}
	const keyvTime = (performance.now() - keyvStart) / 5;

	// --- node-cache ---
	const nodeCache = new NodeCache();
	const nodeCacheStart = performance.now();
	for (let r = 0; r < 5; r++) {
		for (let i = 0; i < iterations; i++) {
			nodeCache.set(keys[i], values[i]);
		}
		for (let i = 0; i < iterations; i++) {
			nodeCache.get(keys[i]);
		}
	}
	const nodeCacheTime = (performance.now() - nodeCacheStart) / 5;

	// --- unstorage ---
	const unstorage = createStorage();
	const unstorageStart = performance.now();
	for (let r = 0; r < 5; r++) {
		for (let i = 0; i < iterations; i++) {
			await unstorage.setItem(keys[i], values[i]);
		}
		for (let i = 0; i < iterations; i++) {
			await unstorage.getItem(keys[i]);
		}
	}
	const unstorageTime = (performance.now() - unstorageStart) / 5;

	// --- Batch operations ---
	const storelyBatch = new Storely({ serialization: false });
	const batchStart = performance.now();
	for (let r = 0; r < 5; r++) {
		const entries = keys.slice(0, 100).map((key, i) => ({ key, value: values[i] }));
		await storelyBatch.setMany(entries);
		await storelyBatch.getMany(keys.slice(0, 100));
	}
	const batchTime = (performance.now() - batchStart) / 5;

	// --- Storely sync API ---
	const storelySync = new Storely({ serialization: false });
	const storelySyncStart = performance.now();
	for (let r = 0; r < 5; r++) {
		for (let i = 0; i < iterations; i++) {
			storelySync.setSync(keys[i], values[i]);
		}
		for (let i = 0; i < iterations; i++) {
			storelySync.getSync(keys[i]);
		}
	}
	const storelySyncTime = (performance.now() - storelySyncStart) / 5;

	// Print results
	const results = [
		{ name: "Native Map (baseline)", time: mapTime },
		{ name: "lru-cache", time: lruTime },
		{ name: "Storely (memory, sync API)", time: storelySyncTime },
		{ name: "node-cache", time: nodeCacheTime },
		{ name: "Storely (memory, fast-path)", time: storelyFastTime },
		{ name: "Storely (memory, JSON)", time: storelyJsonTime },
		{ name: "Keyv", time: keyvTime },
		{ name: "unstorage", time: unstorageTime },
		{ name: "Storely setMany/getMany (100 keys)", time: batchTime },
	];

	// Sort by time
	results.sort((a, b) => a.time - b.time);

	for (const r of results) {
		const ops = Math.round((iterations * 2) / (r.time / 1000));
		console.log(`${r.name.padEnd(40)} ${r.time.toFixed(2).padStart(10)} ms avg  ${ops.toLocaleString().padStart(10)} ops/s`);
	}

	console.log("─".repeat(70));

	// Calculate relative performance
	console.log("\nRelative to Native Map:");
	for (const r of results) {
		const ratio = r.time / mapTime;
		console.log(`${r.name.padEnd(40)} ${ratio.toFixed(2)}x`);
	}

	// Key insights
	console.log("\n📊 Key Insights:");
	console.log(`• Storely fast-path overhead: ${((storelyFastTime / mapTime - 1) * 100).toFixed(1)}% vs Native Map`);
	console.log(`• Storely JSON overhead: ${((storelyJsonTime / mapTime - 1) * 100).toFixed(1)}% vs Native Map`);
	console.log(`• Storely vs lru-cache: ${(storelyFastTime / lruTime).toFixed(1)}x slower`);
	console.log(`• Storely vs Keyv: ${(storelyFastTime / keyvTime).toFixed(1)}x ${storelyFastTime < keyvTime ? 'faster' : 'slower'}`);
	console.log(`• Storely vs node-cache: ${(storelyFastTime / nodeCacheTime).toFixed(1)}x ${storelyFastTime < nodeCacheTime ? 'faster' : 'slower'}`);
	console.log(`• Storely vs unstorage: ${(storelyFastTime / unstorageTime).toFixed(1)}x ${storelyFastTime < unstorageTime ? 'faster' : 'slower'}`);
	console.log(`• Batch operations (100 keys): ${batchTime.toFixed(2)} ms`);
}

main().catch(console.error);
