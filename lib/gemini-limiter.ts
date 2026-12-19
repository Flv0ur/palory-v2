export type GeminiModel =
  | "gemini-2.5-flash"
  | "gemini-2.5-flash-lite";

interface ModelLimits {
  rpm: number;
  rpd: number;
}

interface GeminiCallOptions {
  model: GeminiModel;
  cacheKey?: string;
  countQuota?: boolean;
}

interface GeminiHighDemandPayload {
  highDemand: true;
  retryAfterSeconds: number;
  reason: string;
}

interface QueuedCall {
  model: GeminiModel;
  countQuota: boolean;
  execute: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface UsageCounter {
  minuteStarts: number[];
  day: string;
  dailyCount: number;
}

interface CachedValue {
  value: unknown;
  expiresAt: number;
}

interface GeminiLimiterState {
  usage: Map<GeminiModel, UsageCounter>;
  queue: QueuedCall[];
  responseCache: Map<string, CachedValue>;
  inFlightCache: Map<string, Promise<unknown>>;
  activeRequests: number;
  lastRequestStartedAt: number;
  pacingTimer: ReturnType<typeof setTimeout> | null;
}

const MAX_ACTIVE_REQUESTS = 2;
const MIN_REQUEST_INTERVAL_MS = 1_200;
const MAX_QUEUE_WAIT_MS = 15_000;
const CACHE_TTL_MS = 10 * 60_000;
const MAX_CACHE_ENTRIES = 200;

function configuredLimit(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const MODEL_LIMITS: Record<GeminiModel, ModelLimits> = {
  "gemini-2.5-flash": {
    rpm: configuredLimit("GEMINI_FLASH_RPM_LIMIT", 8),
    rpd: configuredLimit("GEMINI_FLASH_RPD_LIMIT", 200),
  },
  "gemini-2.5-flash-lite": {
    rpm: configuredLimit("GEMINI_FLASH_LITE_RPM_LIMIT", 12),
    rpd: configuredLimit("GEMINI_FLASH_LITE_RPD_LIMIT", 800),
  },
};

const globalWithLimiter = globalThis as typeof globalThis & {
  __paloryGeminiLimiter?: GeminiLimiterState;
};
const state: GeminiLimiterState =
  globalWithLimiter.__paloryGeminiLimiter ??
  (globalWithLimiter.__paloryGeminiLimiter = {
    usage: new Map<GeminiModel, UsageCounter>(),
    queue: [],
    responseCache: new Map<string, CachedValue>(),
    inFlightCache: new Map<string, Promise<unknown>>(),
    activeRequests: 0,
    lastRequestStartedAt: 0,
    pacingTimer: null,
  });
const { usage, queue, responseCache, inFlightCache } = state;

export class GeminiHighDemandError extends Error {
  readonly highDemand = true;

  constructor(
    readonly status: 429 | 503,
    readonly retryAfterSeconds: number,
    readonly reason: string
  ) {
    super(reason);
    this.name = "GeminiHighDemandError";
  }

  toJSON(): GeminiHighDemandPayload {
    return {
      highDemand: true,
      retryAfterSeconds: this.retryAfterSeconds,
      reason: this.reason,
    };
  }
}

function isGeminiHighDemandError(
  error: unknown
): error is GeminiHighDemandError {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    name?: unknown;
    highDemand?: unknown;
    status?: unknown;
    retryAfterSeconds?: unknown;
    reason?: unknown;
  };
  return (
    candidate.name === "GeminiHighDemandError" &&
    candidate.highDemand === true &&
    (candidate.status === 429 || candidate.status === 503) &&
    typeof candidate.retryAfterSeconds === "number" &&
    typeof candidate.reason === "string"
  );
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function secondsUntilUtcReset(now: number): number {
  const nextDay = new Date(now);
  nextDay.setUTCHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((nextDay.getTime() - now) / 1_000));
}

function getCounter(model: GeminiModel, now: number): UsageCounter {
  let counter = usage.get(model);
  const day = utcDay(now);
  if (!counter || counter.day !== day) {
    counter = { minuteStarts: [], day, dailyCount: 0 };
    usage.set(model, counter);
  }
  counter.minuteStarts = counter.minuteStarts.filter(
    (startedAt) => startedAt > now - 60_000
  );
  return counter;
}

function getQuotaError(model: GeminiModel, now: number): GeminiHighDemandError | null {
  const counter = getCounter(model, now);
  const limits = MODEL_LIMITS[model];

  if (counter.dailyCount >= limits.rpd) {
    return new GeminiHighDemandError(
      429,
      secondsUntilUtcReset(now),
      "daily_limit"
    );
  }
  if (counter.minuteStarts.length >= limits.rpm) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((counter.minuteStarts[0] + 60_000 - now) / 1_000)
    );
    return new GeminiHighDemandError(429, retryAfterSeconds, "rpm_limit");
  }
  return null;
}

function getProviderLimitError(error: unknown): GeminiHighDemandError | null {
  if (isGeminiHighDemandError(error)) return error;
  if (!error || typeof error !== "object") return null;

  const details = error as {
    code?: unknown;
    status?: unknown;
    message?: unknown;
    response?: {
      status?: unknown;
      headers?: { get?: (name: string) => string | null };
    };
    retryAfter?: unknown;
  };
  const statusText = String(details.status ?? details.response?.status ?? "");
  const providerMessage = String(details.message ?? "").toUpperCase();
  const code = String(details.code ?? "").toUpperCase();
  const mentionsDailyQuota =
    /DAILY|PER[_ ]DAY|REQUESTS[_ ]PER[_ ]DAY|RPD/.test(
      `${providerMessage} ${code}`
    );
  const isRateLimited =
    statusText === "429" ||
    code.includes("RESOURCE_EXHAUSTED") ||
    code.includes("RATE_LIMIT") ||
    providerMessage.includes("RESOURCE_EXHAUSTED") ||
    providerMessage.includes("429");
  const isDailyLimit = isRateLimited && mentionsDailyQuota;
  const isOverloaded =
    statusText === "503" ||
    code.includes("UNAVAILABLE") ||
    providerMessage.includes("503");

  if (!isRateLimited && !isOverloaded) return null;

  let retryAfterSeconds = 5;
  const retryHeader = details.response?.headers?.get?.("retry-after");
  if (retryHeader) {
    const headerSeconds = Number.parseInt(retryHeader, 10);
    if (Number.isFinite(headerSeconds) && headerSeconds > 0) {
      retryAfterSeconds = headerSeconds;
    }
  } else if (
    typeof details.retryAfter === "number" &&
    Number.isFinite(details.retryAfter) &&
    details.retryAfter > 0
  ) {
    retryAfterSeconds = Math.ceil(details.retryAfter);
  }

  return new GeminiHighDemandError(
    isOverloaded && !isRateLimited ? 503 : 429,
    isDailyLimit ? secondsUntilUtcReset(Date.now()) : retryAfterSeconds,
    isDailyLimit ? "daily_limit" : "provider_rate_limit"
  );
}

function schedulePacingTimer(waitMs: number) {
  if (state.pacingTimer) return;
  state.pacingTimer = setTimeout(() => {
    state.pacingTimer = null;
    pumpQueue();
  }, waitMs);
}

function pumpQueue() {
  while (state.activeRequests < MAX_ACTIVE_REQUESTS && queue.length > 0) {
    const now = Date.now();
    const pacingWait =
      MIN_REQUEST_INTERVAL_MS - (now - state.lastRequestStartedAt);
    if (pacingWait > 0) {
      schedulePacingTimer(pacingWait);
      return;
    }

    const call = queue.shift();
    if (!call) return;
    clearTimeout(call.timeout);

    if (call.countQuota) {
      const quotaError = getQuotaError(call.model, now);
      if (quotaError) {
        call.reject(quotaError);
        continue;
      }

      const counter = getCounter(call.model, now);
      counter.minuteStarts.push(now);
      counter.dailyCount += 1;
    }
    state.activeRequests += 1;
    state.lastRequestStartedAt = now;

    void call
      .execute()
      .then(call.resolve)
      .catch((error: unknown) => {
        call.reject(getProviderLimitError(error) ?? error);
      })
      .finally(() => {
        state.activeRequests -= 1;
        pumpQueue();
      });
  }
}

function enqueueGeminiCall<T>(
  operation: () => Promise<T>,
  model: GeminiModel,
  countQuota: boolean
): Promise<T> {
  if (countQuota) {
    const immediateQuotaError = getQuotaError(model, Date.now());
    if (immediateQuotaError) return Promise.reject(immediateQuotaError);
  }

  return new Promise<T>((resolve, reject) => {
    const call: QueuedCall = {
      model,
      countQuota,
      execute: operation,
      resolve: (value) => resolve(value as T),
      reject,
      timeout: setTimeout(() => {
        const index = queue.indexOf(call);
        if (index === -1) return;
        queue.splice(index, 1);
        reject(
          new GeminiHighDemandError(
            503,
            5,
            "queue_timeout"
          )
        );
      }, MAX_QUEUE_WAIT_MS),
    };
    queue.push(call);
    pumpQueue();
  });
}

function readCachedValue<T>(key: string): T | undefined {
  const cached = responseCache.get(key);
  if (!cached) return undefined;
  if (cached.expiresAt <= Date.now()) {
    responseCache.delete(key);
    return undefined;
  }
  responseCache.delete(key);
  responseCache.set(key, cached);
  return cached.value as T;
}

function writeCachedValue(key: string, value: unknown) {
  responseCache.set(key, {
    value,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
  while (responseCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey === undefined) break;
    responseCache.delete(oldestKey);
  }
}

export function getCachedGeminiValue<T>(key: string): T | undefined {
  return readCachedValue<T>(key);
}

export async function callGeminiSafely<T>(
  operation: () => Promise<T>,
  { model, cacheKey, countQuota = true }: GeminiCallOptions
): Promise<T> {
  if (!cacheKey) return enqueueGeminiCall(operation, model, countQuota);

  const cached = readCachedValue<T>(cacheKey);
  if (cached !== undefined) return cached;

  const existing = inFlightCache.get(cacheKey);
  if (existing) return existing as Promise<T>;

  const call = enqueueGeminiCall(operation, model, countQuota)
    .then((value) => {
      writeCachedValue(cacheKey, value);
      return value;
    })
    .finally(() => {
      inFlightCache.delete(cacheKey);
    });
  inFlightCache.set(cacheKey, call);
  return call;
}

export function geminiHighDemandResponse(error: unknown): Response | null {
  if (!isGeminiHighDemandError(error)) return null;
  return Response.json(
    {
      highDemand: true,
      retryAfterSeconds: error.retryAfterSeconds,
      reason: error.reason,
    },
    {
      status: error.status,
      headers: {
        "Retry-After": String(error.retryAfterSeconds),
      },
    }
  );
}
