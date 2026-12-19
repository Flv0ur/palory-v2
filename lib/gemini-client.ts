export type GeminiDemandNotice =
  | { type: "slow" }
  | { type: "retry"; seconds: number }
  | { type: "daily" }
  | { type: "exhausted" };

interface HighDemandResponse {
  highDemand?: boolean;
  retryAfterSeconds?: number;
  reason?: string;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function parseRetryAfter(response: Response, body: HighDemandResponse): number {
  const bodySeconds = body.retryAfterSeconds;
  if (typeof bodySeconds === "number" && Number.isFinite(bodySeconds)) {
    return Math.max(1, Math.min(90, Math.ceil(bodySeconds)));
  }

  const headerSeconds = Number.parseInt(
    response.headers.get("Retry-After") ?? "",
    10
  );
  return Number.isFinite(headerSeconds)
    ? Math.max(1, Math.min(90, headerSeconds))
    : 5;
}

export async function fetchWithGeminiRetry(
  request: () => Promise<Response>,
  onNotice: (notice: GeminiDemandNotice | null) => void
): Promise<Response> {
  let retries = 0;

  while (true) {
    onNotice(null);
    const slowTimer = window.setTimeout(
      () => onNotice({ type: "slow" }),
      4_000
    );

    let response: Response;
    try {
      response = await request();
    } catch (error) {
      onNotice(null);
      throw error;
    } finally {
      window.clearTimeout(slowTimer);
    }

    if (response.status !== 429 && response.status !== 503) {
      onNotice(null);
      return response;
    }

    const body = (await response.clone().json().catch(() => null)) as
      | HighDemandResponse
      | null;
    if (body?.reason === "daily_limit") {
      onNotice({ type: "daily" });
      return response;
    }

    if (retries >= 2) {
      onNotice({ type: "exhausted" });
      return response;
    }

    const retryAfterSeconds = parseRetryAfter(response, body ?? {});
    for (let seconds = retryAfterSeconds; seconds > 0; seconds -= 1) {
      onNotice({ type: "retry", seconds });
      await wait(1_000);
    }
    retries += 1;
  }
}

export async function getAiErrorMessage(
  response: Response,
  fallback: string
): Promise<string> {
  if (response.status === 429 || response.status === 503) {
    return "Palory is experiencing heavy traffic. Please try again shortly.";
  }
  if (response.status >= 500) return fallback;

  const payload = (await response.clone().json().catch(() => null)) as
    | { error?: unknown }
    | null;
  if (typeof payload?.error !== "string") return fallback;

  const message = payload.error.trim();
  if (
    !message ||
    /api.?key|gemini|stack|exception|resource_exhausted|quota/i.test(message)
  ) {
    return fallback;
  }
  return message;
}
