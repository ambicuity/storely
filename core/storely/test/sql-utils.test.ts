import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ClearExpiredTimer,
	escapeIdentifier,
	getExpiresFromValue,
	toTableString,
} from "../src/sql-utils.js";

describe("getExpiresFromValue", () => {
	it("returns expires from JSON string", () => {
		expect(getExpiresFromValue('{"value":"bar","expires":1234567890}')).toBe(1234567890);
	});

	it("returns expires from object", () => {
		expect(getExpiresFromValue({ value: "bar", expires: 1234567890 })).toBe(1234567890);
	});

	it("returns null when expires is missing from JSON", () => {
		expect(getExpiresFromValue('{"value":"bar"}')).toBeNull();
	});

	it("returns null when expires is missing from object", () => {
		expect(getExpiresFromValue({ value: "bar" })).toBeNull();
	});

	it("returns null for invalid JSON string", () => {
		expect(getExpiresFromValue("not json")).toBeNull();
	});

	it("returns null for null input", () => {
		expect(getExpiresFromValue(null)).toBeNull();
	});

	it("returns null for undefined input", () => {
		expect(getExpiresFromValue(undefined)).toBeNull();
	});

	it("returns null for number input", () => {
		expect(getExpiresFromValue(42)).toBeNull();
	});

	it("returns null when expires is not a number", () => {
		expect(getExpiresFromValue({ value: "bar", expires: "not a number" })).toBeNull();
	});

	it("handles nested objects", () => {
		expect(getExpiresFromValue({ value: { nested: true }, expires: 999 })).toBe(999);
	});
});

describe("escapeIdentifier", () => {
	it("wraps identifier in double quotes", () => {
		expect(escapeIdentifier("users")).toBe('"users"');
	});

	it("escapes double quotes by doubling them", () => {
		expect(escapeIdentifier('my"table')).toBe('"my""table"');
	});

	it("handles identifier with multiple double quotes", () => {
		expect(escapeIdentifier('a"b"c')).toBe('"a""b""c"');
	});

	it("handles empty string", () => {
		expect(escapeIdentifier("")).toBe('""');
	});

	it("handles identifier with special characters", () => {
		expect(escapeIdentifier("my-table_123")).toBe('"my-table_123"');
	});
});

describe("toTableString", () => {
	it("passes through valid table name", () => {
		expect(toTableString("users")).toBe("users");
	});

	it("strips non-alphanumeric characters except underscores", () => {
		expect(toTableString("my-table!@#")).toBe("mytable");
	});

	it("prepends underscore if starts with digit", () => {
		expect(toTableString("123table")).toBe("_123table");
	});

	it("preserves underscores", () => {
		expect(toTableString("my_table")).toBe("my_table");
	});

	it("throws for empty result after sanitization", () => {
		expect(() => toTableString("!!!")).toThrow(
			"Invalid table name: must contain alphanumeric characters",
		);
	});

	it("throws for empty string", () => {
		expect(() => toTableString("")).toThrow(
			"Invalid table name: must contain alphanumeric characters",
		);
	});

	it("handles mixed case", () => {
		expect(toTableString("MyTable")).toBe("MyTable");
	});
});

describe("ClearExpiredTimer", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("calls onTick at the specified interval", async () => {
		const onTick = vi.fn().mockResolvedValue(undefined);
		const onError = vi.fn();

		const timer = new ClearExpiredTimer({
			interval: 1000,
			onTick,
			onError,
		});

		expect(onTick).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1000);
		await vi.waitFor(() => expect(onTick).toHaveBeenCalledTimes(1));

		vi.advanceTimersByTime(1000);
		await vi.waitFor(() => expect(onTick).toHaveBeenCalledTimes(2));

		timer.stop();
	});

	it("does not call onTick when interval is 0", () => {
		const onTick = vi.fn().mockResolvedValue(undefined);
		const onError = vi.fn();

		const timer = new ClearExpiredTimer({
			interval: 0,
			onTick,
			onError,
		});

		vi.advanceTimersByTime(10000);
		expect(onTick).not.toHaveBeenCalled();

		timer.stop();
	});

	it("calls onError when onTick throws", async () => {
		const error = new Error("test error");
		const onTick = vi.fn().mockRejectedValue(error);
		const onError = vi.fn();

		const timer = new ClearExpiredTimer({
			interval: 1000,
			onTick,
			onError,
		});

		vi.advanceTimersByTime(1000);
		await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(error));

		timer.stop();
	});

	it("stops calling onTick after stop()", () => {
		const onTick = vi.fn().mockResolvedValue(undefined);
		const onError = vi.fn();

		const timer = new ClearExpiredTimer({
			interval: 1000,
			onTick,
			onError,
		});

		vi.advanceTimersByTime(1000);
		expect(onTick).toHaveBeenCalledTimes(1);

		timer.stop();

		vi.advanceTimersByTime(1000);
		expect(onTick).toHaveBeenCalledTimes(1);
	});

	it("restarts timer when interval is changed", () => {
		const onTick = vi.fn().mockResolvedValue(undefined);
		const onError = vi.fn();

		const timer = new ClearExpiredTimer({
			interval: 1000,
			onTick,
			onError,
		});

		timer.interval = 500;

		vi.advanceTimersByTime(500);
		expect(onTick).toHaveBeenCalledTimes(1);

		timer.stop();
	});

	it("stops timer when interval is set to 0", () => {
		const onTick = vi.fn().mockResolvedValue(undefined);
		const onError = vi.fn();

		const timer = new ClearExpiredTimer({
			interval: 1000,
			onTick,
			onError,
		});

		timer.interval = 0;

		vi.advanceTimersByTime(10000);
		expect(onTick).not.toHaveBeenCalled();

		timer.stop();
	});

	it("returns current interval via getter", () => {
		const timer = new ClearExpiredTimer({
			interval: 1000,
			onTick: vi.fn().mockResolvedValue(undefined),
			onError: vi.fn(),
		});

		expect(timer.interval).toBe(1000);

		timer.interval = 500;
		expect(timer.interval).toBe(500);

		timer.stop();
	});

	it("start() restarts the timer", () => {
		const onTick = vi.fn().mockResolvedValue(undefined);
		const onError = vi.fn();

		const timer = new ClearExpiredTimer({
			interval: 1000,
			onTick,
			onError,
		});

		vi.advanceTimersByTime(500);
		expect(onTick).not.toHaveBeenCalled();

		timer.start();

		vi.advanceTimersByTime(500);
		expect(onTick).not.toHaveBeenCalled();

		vi.advanceTimersByTime(500);
		expect(onTick).toHaveBeenCalledTimes(1);

		timer.stop();
	});
});
