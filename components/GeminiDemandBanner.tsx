"use client";

import { Clock3, Sparkles } from "lucide-react";
import type { GeminiDemandNotice } from "@/lib/gemini-client";

export function GeminiDemandBanner({
  notice,
}: {
  notice: GeminiDemandNotice | null;
}) {
  if (!notice) return null;

  const message =
    notice.type === "slow"
      ? "Palory is under high demand right now — lots of people are uploading and generating study guides, so your request is in line and may take a little extra time."
      : notice.type === "retry"
        ? `Palory is experiencing heavy traffic right now. Automatically retrying in ${notice.seconds}s...`
        : notice.type === "daily"
          ? "Today's AI request limit has been reached. Please try again tomorrow."
          : "Palory is still experiencing heavy traffic. Please try again in a little while.";

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-start gap-3 rounded-2xl border border-amber-200/80 bg-amber-50/90 px-4 py-3 text-sm text-amber-900 shadow-xs dark:border-amber-900/70 dark:bg-amber-950/35 dark:text-amber-100"
    >
      {notice.type === "slow" ? (
        <Clock3 className="mt-0.5 h-4 w-4 shrink-0" />
      ) : (
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0" />
      )}
      <p>{message}</p>
    </div>
  );
}
