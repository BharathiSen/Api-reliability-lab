import { Redis as UpstashRedis } from "@upstash/redis";
import IORedis from "ioredis";

export type RedisProvider = "upstash" | "ioredis" | "none";

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface UnifiedRedisClient {
  provider: RedisProvider;
  isAvailable: boolean;
  get<T>(key: string): Promise<T | null>;
  set(
    key: string,
    value: JsonValue | Record<string, unknown>,
    ttlSeconds?: number,
  ): Promise<void>;
  del(key: string): Promise<number>;
  incr(key: string): Promise<number>;
  expire(key: string, ttlSeconds: number): Promise<void>;
  /** Throws when Redis cannot be reached. */
  ping(): Promise<void>;
}

const upstashConfigured = Boolean(
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN,
);
const redisUrl = process.env.REDIS_URL;

// No client-side retries: a dead host would otherwise cost ~5s per call.
const upstash = upstashConfigured
  ? new UpstashRedis({
      url: process.env.UPSTASH_REDIS_REST_URL!,
      token: process.env.UPSTASH_REDIS_REST_TOKEN!,
      retry: false,
    })
  : null;
const ioredis =
  !upstashConfigured && redisUrl
    ? new IORedis(redisUrl, {
        maxRetriesPerRequest: 1,
        enableReadyCheck: false,
        lazyConnect: true,
      })
    : null;

if (!upstashConfigured && !redisUrl) {
  console.warn(
    "Redis not configured: set UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN or REDIS_URL",
  );
}

if (ioredis) {
  ioredis.on("error", (error) => {
    console.error("ioredis error:", error);
  });
}

function tryParse<T>(value: unknown): T | null {
  if (value == null) return null;
  if (typeof value !== "string") return value as T;

  try {
    return JSON.parse(value) as T;
  } catch {
    return value as T;
  }
}

const raw = {
  async get<T>(key: string): Promise<T | null> {
    if (upstash) {
      const value = await upstash.get(key);
      return tryParse<T>(value);
    }

    if (ioredis) {
      if (ioredis.status === "wait") {
        await ioredis.connect();
      }
      const value = await ioredis.get(key);
      return tryParse<T>(value);
    }

    return null;
  },

  async set(
    key: string,
    value: JsonValue | Record<string, unknown>,
    ttlSeconds?: number,
  ): Promise<void> {
    const payload = JSON.stringify(value);

    if (upstash) {
      if (ttlSeconds && ttlSeconds > 0) {
        await upstash.set(key, payload, { ex: ttlSeconds });
      } else {
        await upstash.set(key, payload);
      }
      return;
    }

    if (ioredis) {
      if (ioredis.status === "wait") {
        await ioredis.connect();
      }
      if (ttlSeconds && ttlSeconds > 0) {
        await ioredis.set(key, payload, "EX", ttlSeconds);
      } else {
        await ioredis.set(key, payload);
      }
    }
  },

  async del(key: string): Promise<number> {
    if (upstash) {
      return await upstash.del(key);
    }

    if (ioredis) {
      if (ioredis.status === "wait") {
        await ioredis.connect();
      }
      return await ioredis.del(key);
    }

    return 0;
  },

  async incr(key: string): Promise<number> {
    if (upstash) {
      return await upstash.incr(key);
    }

    if (ioredis) {
      if (ioredis.status === "wait") {
        await ioredis.connect();
      }
      return await ioredis.incr(key);
    }

    throw new Error("Redis unavailable");
  },

  async expire(key: string, ttlSeconds: number): Promise<void> {
    if (upstash) {
      await upstash.expire(key, ttlSeconds);
      return;
    }

    if (ioredis) {
      if (ioredis.status === "wait") {
        await ioredis.connect();
      }
      await ioredis.expire(key, ttlSeconds);
    }
  },
};

const TIMEOUT_MS = 800;
const COOL_DOWN_MS = 30_000;
let skipUntil = 0;

/**
 * Redis is optional. Each call gets a short timeout, and after a failure we stop
 * calling for a while so an outage costs one slow request, not every request.
 */
async function guarded<T>(operation: () => Promise<T>): Promise<T> {
  if (Date.now() < skipUntil) throw new Error("Redis skipped after a recent failure");

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Redis timed out")), TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    skipUntil = Date.now() + COOL_DOWN_MS;
    console.warn("Redis unavailable:", error instanceof Error ? error.message : error);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Cache operations must never fail the request they are speeding up. */
function optional<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
  return guarded(operation).catch(() => fallback);
}

export const redisClient: UnifiedRedisClient = {
  provider: upstash ? "upstash" : ioredis ? "ioredis" : "none",
  isAvailable: Boolean(upstash || ioredis),

  get: <T>(key: string) => optional<T | null>(() => raw.get<T>(key), null),
  set: (key, value, ttlSeconds) => optional(() => raw.set(key, value, ttlSeconds), undefined),
  del: (key) => optional(() => raw.del(key), 0),
  expire: (key, ttlSeconds) => optional(() => raw.expire(key, ttlSeconds), undefined),
  // These two throw: the rate limiter falls back to memory, health reports it.
  incr: (key) => guarded(() => raw.incr(key)),
  ping: () => guarded(async () => void (await raw.get("__redis_health_probe__"))),
};
