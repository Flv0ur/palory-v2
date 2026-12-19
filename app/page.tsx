"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BookOpen,
  CalendarDays,
  CheckSquare,
  MessageSquare,
} from "lucide-react";
import { readSettingsPreferences } from "@/lib/settingsPreferences";

const DEFAULT_VIEW_REDIRECTED_KEY = "palory:default-view-redirected";

const DASHBOARD_LINKS = [
  {
    label: "Calendar",
    description: "See your schedule and upcoming due dates.",
    href: "/calendar",
    icon: CalendarDays,
  },
  {
    label: "Tasks",
    description: "Organize assignments and to-dos.",
    href: "/tasks",
    icon: CheckSquare,
  },
  {
    label: "Study",
    description: "Continue a study path or prepare for a test.",
    href: "/study",
    icon: BookOpen,
  },
  {
    label: "Chat",
    description: "Ask Palory to help with your schoolwork.",
    href: "/chat",
    icon: MessageSquare,
  },
] as const;

export default function HomePage() {
  const router = useRouter();
  const redirectAttemptedRef = useRef(false);

  useEffect(() => {
    if (redirectAttemptedRef.current) return;
    redirectAttemptedRef.current = true;

    try {
      if (window.sessionStorage.getItem(DEFAULT_VIEW_REDIRECTED_KEY)) return;
      window.sessionStorage.setItem(DEFAULT_VIEW_REDIRECTED_KEY, "true");
    } catch {
      // The ref still prevents a repeat redirect during this page lifetime.
    }

    const defaultView = readSettingsPreferences().defaultView;
    const destination =
      defaultView === "calendar"
        ? "/calendar"
        : defaultView === "tasks"
          ? "/tasks"
          : "/";
    if (destination !== "/") router.replace(destination);
  }, [router]);

  return (
    <div className="space-y-7 pb-24">
      <header>
        <p className="text-sm font-medium accent-text">Your school, in sync.</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Dashboard
        </h1>
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
          Pick up where you left off or jump into your workspace.
        </p>
      </header>

      <div className="grid gap-3 sm:grid-cols-2">
        {DASHBOARD_LINKS.map(({ label, description, href, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className="tactile-card group flex min-h-32 items-start gap-4 rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-2xs transition hover:border-zinc-300 hover:shadow-sm dark:border-zinc-800 dark:bg-zinc-900/80 dark:hover:border-zinc-700"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl accent-soft-bg accent-text">
              <Icon className="h-5 w-5" />
            </span>
            <span>
              <span className="block font-semibold text-zinc-900 dark:text-zinc-100">
                {label}
              </span>
              <span className="mt-1 block text-sm leading-5 text-zinc-500 dark:text-zinc-400">
                {description}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
