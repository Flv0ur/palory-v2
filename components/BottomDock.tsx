"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BookOpen,
  CalendarDays,
  CheckSquare,
  MessageSquare,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  isTactileSoundEnabled,
  setTactileSoundEnabled,
  triggerHaptic,
} from "@/lib/haptics";

const NAV_ITEMS = [
  { label: "Calendar", href: "/calendar", icon: CalendarDays },
  { label: "Tasks", href: "/tasks", icon: CheckSquare },
  { label: "Study", href: "/study", icon: BookOpen },
  { label: "Chat", href: "/chat", icon: MessageSquare },
  { label: "Upload", href: "/upload", icon: Upload },
] as const;

const SOUND_CHANGE_EVENT = "palory:tactile-sound-change";

function subscribeSoundStore(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(SOUND_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(SOUND_CHANGE_EVENT, callback);
  };
}

export function BottomDock() {
  const pathname = usePathname();
  const soundOn = useSyncExternalStore(
    subscribeSoundStore,
    isTactileSoundEnabled,
    () => false
  );

  const activeIndex = Math.max(
    0,
    NAV_ITEMS.findIndex(
      (item) => pathname === item.href || pathname.startsWith(`${item.href}/`)
    )
  );

  const toggleSound = () => {
    const next = !soundOn;
    setTactileSoundEnabled(next);
    window.dispatchEvent(new Event(SOUND_CHANGE_EVENT));
    triggerHaptic(next ? "success" : "light");
  };

  return (
    <>
      {/* Minimal floating-feel top brand bar */}
      <header className="sticky top-0 z-30 border-b border-zinc-200/70 bg-white/80 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-zinc-950/80">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6 md:px-8">
          <Link
            href="/calendar"
            onClick={() => triggerHaptic("selection")}
            className="tactile-press flex items-center gap-2.5"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 via-violet-600 to-purple-800 text-white shadow-sm shadow-violet-500/30 ring-1 ring-white/20">
              <span className="text-[20px] font-semibold leading-none">
                P
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                Palory
              </span>
              <span className="hidden text-xs font-medium text-zinc-400 sm:inline dark:text-zinc-500">
                School Workspace
              </span>
            </div>
          </Link>

          <button
            type="button"
            onClick={toggleSound}
            aria-label={soundOn ? "Mute tactile sound" : "Enable tactile sound"}
            title={
              soundOn
                ? "Tactile audio feedback on"
                : "Enable subtle tactile audio clicks"
            }
            className={`tactile-press inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all ${
              soundOn
                ? "border-indigo-500/30 bg-indigo-50 text-indigo-700 dark:border-indigo-400/30 dark:bg-indigo-950/60 dark:text-indigo-300"
                : "border-zinc-200 bg-zinc-50 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
            }`}
          >
            {soundOn ? (
              <Volume2 className="h-3.5 w-3.5" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {soundOn ? "Haptic Audio On" : "Haptic Audio"}
            </span>
          </button>
        </div>
      </header>

      {/* Bottom Floating Navigation Dock */}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-3 pb-4 sm:pb-5">
        <nav
          aria-label="Primary bottom navigation"
          className="pointer-events-auto relative grid w-full max-w-lg grid-cols-5 items-center rounded-2xl border border-zinc-200/80 bg-white/85 p-1.5 shadow-[0_12px_40px_-10px_rgba(0,0,0,0.18)] backdrop-blur-2xl dark:border-zinc-800/90 dark:bg-zinc-900/85 dark:shadow-[0_14px_44px_-10px_rgba(0,0,0,0.65)]"
        >
          {/* Animated sliding active pill */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 bottom-1.5 left-1.5 rounded-xl bg-gradient-to-b from-indigo-500/18 to-violet-500/12 shadow-xs ring-1 ring-indigo-500/30 transition-transform duration-350 ease-[cubic-bezier(0.22,1.35,0.36,1)] dark:from-indigo-500/28 dark:to-violet-500/18 dark:ring-indigo-400/35"
            style={{
              width: "calc((100% - 12px) / 5)",
              transform: `translateX(${activeIndex * 100}%)`,
            }}
          />

          {NAV_ITEMS.map(({ label, href, icon: Icon }) => {
            const active =
              pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                onClick={() => triggerHaptic("pop")}
                aria-current={active ? "page" : undefined}
                className={`tactile-press group relative z-10 flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium transition-colors duration-200 sm:flex-row sm:gap-2 sm:py-2.5 sm:text-xs ${
                  active
                    ? "text-indigo-700 dark:text-indigo-300"
                    : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                }`}
              >
                <Icon
                  className={`h-4.5 w-4.5 transition-transform duration-350 ease-[cubic-bezier(0.22,1.35,0.36,1)] ${
                    active
                      ? "-translate-y-0.5 scale-115 text-indigo-600 sm:translate-y-0 dark:text-indigo-400"
                      : "group-hover:-translate-y-0.5 group-hover:scale-105"
                  }`}
                  strokeWidth={active ? 2.25 : 1.85}
                />
                <span className={active ? "font-semibold" : ""}>{label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </>
  );
}
