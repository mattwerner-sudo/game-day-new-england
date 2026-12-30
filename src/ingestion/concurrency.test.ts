import { describe, expect, it } from "vitest";
import { keyedLock, runPool } from "./concurrency";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("keyedLock", () => {
  it("serializes the same key and not different keys", async () => {
    const lock = keyedLock();
    const log: string[] = [];
    const job = (name: string, ms: number) => async () => {
      log.push(`start ${name}`);
      await pause(ms);
      log.push(`end ${name}`);
    };
    await Promise.all([lock("x", job("a", 20)), lock("x", job("b", 1)), lock("y", job("c", 1))]);
    expect(log.indexOf("start b")).toBeGreaterThan(log.indexOf("end a"));
    expect(log.indexOf("start c")).toBeLessThan(log.indexOf("end a"));
  });

  it("keeps going after a failed task", async () => {
    const lock = keyedLock();
    await expect(lock("x", async () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    await expect(lock("x", async () => 1)).resolves.toBe(1);
  });
});

describe("runPool", () => {
  it("stops starting work once told to", async () => {
    let started = 0;
    const done = await runPool([1, 2, 3, 4, 5], 2, () => started < 2, async (n) => {
      started++;
      await pause(1);
      return n;
    });
    expect(done.sort()).toEqual([1, 2]);
  });
});
