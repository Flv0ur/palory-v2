"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  CalendarCheck2,
  Loader2,
  RotateCcw,
  SendHorizontal,
  Sparkles,
} from "lucide-react";
import { GeminiDemandBanner } from "@/components/GeminiDemandBanner";
import { useToast } from "@/components/ToastProvider";
import { toLocalDateKey } from "@/lib/classUtils";
import { formatTime } from "@/lib/dateTime";
import { triggerHaptic } from "@/lib/haptics";
import { getAuthenticatedApiHeaders } from "@/lib/authenticatedApi";
import { useSettingsPreferences } from "@/lib/settingsPreferences";
import {
  fetchWithGeminiRetry,
  getAiErrorMessage,
  type GeminiDemandNotice,
} from "@/lib/gemini-client";

interface AddedEventItem {
  id: string;
  title: string;
  start_time: string;
  end_time: string;
  class_id: string | null;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  addedEvents?: AddedEventItem[];
  searchedClasses?: string[];
}

const STARTER_PROMPTS = [
  "Add soccer practice every Tuesday until May 15 from 4pm to 5:30pm",
  "Search my uploaded class notes and summarize key vocabulary",
  "Schedule a 1-hour study session tomorrow at 6pm",
] as const;

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
  });
}

export default function ChatPage() {
  const { showToast } = useToast();
  const { preferences } = useSettingsPreferences();
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const msgCounterRef = useRef(0);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [aiDemandNotice, setAiDemandNotice] =
    useState<GeminiDemandNotice | null>(null);

  useEffect(() => {
    bottomAnchorRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  const sendMessage = async (textToSend?: string) => {
    const trimmed = (textToSend ?? input).trim();
    if (!trimmed || sending) return;

    triggerHaptic("pop");

    msgCounterRef.current += 1;
    const userMsg: ChatMessage = {
      id: `user-${msgCounterRef.current}`,
      role: "user",
      content: trimmed,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!textToSend) setInput("");
    setSending(true);

    try {
      const now = new Date();
      const requestBody = JSON.stringify({
        messages: nextHistory.map((m) => ({
          role: m.role,
          content: m.content,
        })),
        timezoneOffsetMinutes: now.getTimezoneOffset(),
        localDate: toLocalDateKey(now),
      });
      const res = await fetchWithGeminiRetry(
        async () =>
          fetch("/api/chat", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(await getAuthenticatedApiHeaders()),
            },
            body: requestBody,
          }),
        setAiDemandNotice
      );

      if (!res.ok) {
        setSending(false);
        showToast(
          await getAiErrorMessage(
            res,
            "Could not get a response from Palory. Please try again."
          ),
          "error"
        );
        return;
      }

      const payload = (await res.json().catch(() => null)) as {
        reply?: string;
        addedEvents?: AddedEventItem[];
        searchedClasses?: string[];
      } | null;

      if (!payload?.reply) {
        setSending(false);
        showToast(
          "Could not get a response from Palory. Please try again.",
          "error"
        );
        return;
      }

      const addedEvents = payload.addedEvents ?? [];
      const searchedClasses = payload.searchedClasses ?? [];

      msgCounterRef.current += 1;
      const assistantMsg: ChatMessage = {
        id: `assistant-${msgCounterRef.current}`,
        role: "assistant",
        content: payload.reply,
        addedEvents,
        searchedClasses,
      };

      setMessages((prev) => [...prev, assistantMsg]);
      setSending(false);

      if (addedEvents.length > 0) {
        triggerHaptic("upload");
        showToast(
          `Added ${addedEvents.length} event${addedEvents.length === 1 ? "" : "s"} to Calendar!`,
          "success"
        );
      } else {
        triggerHaptic("light");
      }
    } catch {
      setSending(false);
      setAiDemandNotice(null);
      showToast("Could not connect to Palory. Please try again.", "error");
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    sendMessage();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleClear = () => {
    triggerHaptic("heavy");
    setMessages([]);
    showToast("Chat cleared", "info");
  };

  return (
    <div className="space-y-6 pb-28">
      <GeminiDemandBanner notice={aiDemandNotice} />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Chat
          </h1>
          <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
            Schedule events &amp; ask questions across your uploaded class notes.
          </p>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            onClick={handleClear}
            className="tactile-press inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>New Chat</span>
          </button>
        )}
      </div>

      {/* Empty State with Starter Prompts */}
      {messages.length === 0 ? (
        <div className="animate-pop-in space-y-5 rounded-3xl border border-zinc-200/80 bg-white/80 p-6 shadow-xs sm:p-8 dark:border-zinc-800 dark:bg-zinc-900/60">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[var(--accent-primary)] to-[var(--accent-hover)] text-white shadow-sm accent-shadow">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                Your Palory Assistant
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-zinc-500 dark:text-zinc-400">
                Ask me to add one-time or recurring events directly to your
                calendar, or pull saved study summaries from any class.
              </p>
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <p className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase dark:text-zinc-500">
              Try asking
            </p>
            <div className="flex flex-wrap gap-2">
              {STARTER_PROMPTS.map((prompt, idx) => (
                <button
                  key={prompt}
                  type="button"
                  style={{ animationDelay: `${idx * 55}ms` }}
                  onClick={() => sendMessage(prompt)}
                  className="animate-pop-in tactile-press rounded-2xl border border-zinc-200/90 bg-zinc-50/80 px-3.5 py-2.5 text-left text-xs font-medium text-zinc-700 hover:accent-border hover:accent-soft-bg hover:accent-text dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300 hover:accent-strong-border hover:accent-soft-bg hover:accent-text"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Conversation Stream */
        <div className="space-y-4">
          {messages.map((msg) => {
            const isUser = msg.role === "user";
            const addedCount = msg.addedEvents?.length ?? 0;
            const firstEvent = msg.addedEvents?.[0];
            const lastEvent =
              msg.addedEvents?.[addedCount > 0 ? addedCount - 1 : 0];
            const uniqueTitles = Array.from(
              new Set((msg.addedEvents ?? []).map((e) => e.title))
            );

            return (
              <div
                key={msg.id}
                className={`animate-pop-in flex ${
                  isUser ? "justify-end" : "justify-start"
                }`}
              >
                <div
                  className={`max-w-[88%] space-y-2.5 sm:max-w-[78%] ${
                    isUser ? "items-end" : "items-start"
                  }`}
                >
                  {/* Tool Source Pill */}
                  {!isUser &&
                    msg.searchedClasses &&
                    msg.searchedClasses.length > 0 && (
                      <div className="inline-flex items-center gap-1.5 rounded-full border accent-border accent-soft-bg px-3 py-1 text-[11px] font-medium accent-text accent-border accent-soft-bg accent-text">
                        <BookOpen className="h-3 w-3" />
                        <span>
                          Searched sources: {msg.searchedClasses.join(", ")}
                        </span>
                      </div>
                    )}

                  {/* Message Bubble */}
                  <div
                    className={`rounded-3xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap shadow-2xs ${
                      isUser
                        ? "rounded-br-lg bg-gradient-to-br from-[var(--accent-primary)] to-[var(--accent-hover)] text-white accent-shadow"
                        : "rounded-bl-lg border border-zinc-200/85 bg-white text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/85 dark:text-zinc-100"
                    }`}
                  >
                    {msg.content}
                  </div>

                  {/* Calendar Confirmation Badge */}
                  {!isUser && addedCount > 0 && (
                    <div className="animate-pop-in tactile-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/25 bg-emerald-50/90 px-3.5 py-2.5 text-emerald-950 shadow-xs dark:border-emerald-500/30 dark:bg-emerald-950/55 dark:text-emerald-100">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-xs">
                          <CalendarCheck2 className="animate-check-pop h-4 w-4" />
                        </div>
                        <div>
                          <p className="text-xs font-semibold">
                            Added {addedCount} event
                            {addedCount === 1 ? "" : "s"} to Calendar
                          </p>
                          <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                            {uniqueTitles.join(", ")}
                            {firstEvent
                              ? addedCount === 1
                                ? ` · ${formatShortDate(firstEvent.start_time)} at ${formatTime(firstEvent.start_time, preferences.timeFormat)}`
                                : ` · ${formatShortDate(firstEvent.start_time)} – ${formatShortDate(lastEvent?.start_time ?? firstEvent.start_time)}`
                              : ""}
                          </p>
                        </div>
                      </div>

                      <Link
                        href="/calendar"
                        onClick={() => triggerHaptic("pop")}
                        className="tactile-press inline-flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white shadow-xs hover:bg-emerald-500"
                      >
                        <span>Calendar</span>
                        <ArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {sending && (
            <div className="animate-pop-in flex justify-start">
              <div className="relative overflow-hidden rounded-3xl rounded-bl-lg border border-zinc-200/80 bg-white px-4 py-3 text-xs font-medium text-zinc-500 shadow-2xs dark:border-zinc-800 dark:bg-zinc-900/80 dark:text-zinc-400">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin accent-text" />
                  <span>Thinking &amp; checking tools...</span>
                </div>
              </div>
            </div>
          )}

          <div ref={bottomAnchorRef} />
        </div>
      )}

      {/* Bottom-Anchored Chat Composer Dock */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(82px+env(safe-area-inset-bottom))] z-40 px-3 sm:bottom-[calc(88px+env(safe-area-inset-bottom))]">
        <form
          onSubmit={handleSubmit}
          className="pointer-events-auto mx-auto flex max-w-4xl items-end gap-2 rounded-3xl border border-zinc-200/85 bg-white/92 p-2.5 shadow-[0_10px_38px_-10px_rgba(0,0,0,0.18)] backdrop-blur-2xl dark:border-zinc-800/90 dark:bg-zinc-900/92 dark:shadow-[0_12px_40px_-10px_rgba(0,0,0,0.68)]"
        >
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={sending}
            placeholder="Message Palory... (e.g. 'soccer practice every Tuesday until May 15')"
            className="max-h-32 min-h-11 min-w-0 flex-1 resize-none rounded-2xl border border-zinc-200/80 bg-white dark:bg-zinc-900 px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:accent-strong-border focus:bg-white dark:focus:bg-zinc-800 focus:outline-none dark:border-zinc-700"
          />

          <button
            type="submit"
            disabled={sending || !input.trim()}
            aria-label="Send message"
            className="tactile-press inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl accent-bg text-white shadow-sm accent-shadow hover:accent-hover-bg disabled:opacity-45"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <SendHorizontal className="h-4 w-4" />
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
