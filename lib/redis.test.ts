import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Reproduces production: Upstash configured but its host no longer resolves.
describe("redisClient when Redis is unreachable", () => {
  let redisClient: typeof import("./redis").redisClient;

  beforeAll(async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://gone.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
    vi.resetModules();
    ({ redisClient } = await import("./redis"));
  });

  afterAll(() => vi.unstubAllEnvs());

  it("never fails a request over a cache operation, and gives up quickly", async () => {
    const started = Date.now();
    await expect(redisClient.del("k")).resolves.toBe(0);
    await expect(redisClient.get("k")).resolves.toBeNull();
    await expect(redisClient.set("k", { a: 1 }, 10)).resolves.toBeUndefined();
    await expect(redisClient.expire("k", 10)).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("still throws for incr and ping so callers can fall back or report it", async () => {
    const started = Date.now();
    await expect(redisClient.incr("k")).rejects.toThrow();
    await expect(redisClient.ping()).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(100); // circuit is already open
  });
});
