"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { SettingsMenu } from "@/components/SettingsMenu";
import { triggerHaptic } from "@/lib/haptics";
import {
  applyAppearance,
  DEFAULT_APPEARANCE,
  saveAppearancePreferences,
  type AppearancePreferences,
  type AppearanceTheme,
} from "@/lib/appearance";
import { syncSettingsPreferencesFromUserMetadata } from "@/lib/settingsPreferences";

type AuthMode = "sign_in" | "sign_up";

function getSessionAppearance(session: Session | null): AppearancePreferences {
  const metadata = session?.user.user_metadata;
  const theme: AppearanceTheme =
    metadata?.theme === "light" || metadata?.theme === "dark"
      ? metadata.theme
      : DEFAULT_APPEARANCE.theme;
  const accentHue =
    typeof metadata?.accent_hue === "number" &&
    Number.isFinite(metadata.accent_hue)
      ? Math.max(0, Math.min(360, Math.round(metadata.accent_hue)))
      : DEFAULT_APPEARANCE.accentHue;

  return { theme, accentHue };
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [mode, setMode] = useState<AuthMode>("sign_in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    let receivedAuthState = false;
    const syncSessionPreferences = (nextSession: Session | null) => {
      const appearance = getSessionAppearance(nextSession);
      try {
        saveAppearancePreferences(appearance, false);
      } catch (error) {
        applyAppearance(appearance);
        setErrorMessage(
          error instanceof Error
            ? error.message
            : "Could not cache your appearance preferences."
        );
      }
      try {
        syncSettingsPreferencesFromUserMetadata(
          nextSession?.user.user_metadata
        );
      } catch {
        console.warn("Could not cache your calendar preferences.");
      }
    };
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      receivedAuthState = true;
      setErrorMessage("");
      syncSessionPreferences(nextSession);
      setSession(nextSession);
      setCheckingSession(false);
    });

    void supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!active || receivedAuthState) return;
        if (error) setErrorMessage(error.message);
        syncSessionPreferences(data.session);
        setSession(data.session);
        setCheckingSession(false);
      })
      .catch((error: unknown) => {
        if (!active) return;
        syncSessionPreferences(null);
        setErrorMessage(
          error instanceof Error ? error.message : "Could not check your session."
        );
        setCheckingSession(false);
      });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    triggerHaptic("light");
    setSubmitting(true);
    setErrorMessage("");
    setNotice("");

    try {
      const result =
        mode === "sign_in"
          ? await supabase.auth.signInWithPassword({ email, password })
          : await supabase.auth.signUp({ email, password });

      if (result.error) {
        setErrorMessage(result.error.message);
      } else if (mode === "sign_up" && !result.data.session) {
        setNotice("Check your email to confirm your account, then sign in.");
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Authentication failed."
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (checkingSession) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-neutral-950 px-4 text-sm text-neutral-400">
        Loading Palory…
      </div>
    );
  }

  if (!session) {
    return (
      <main
        className="flex min-h-dvh items-center justify-center bg-neutral-950 px-4 py-[max(2.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))] text-white"
        style={{ colorScheme: "dark" }}
      >
        <section className="w-full max-w-md rounded-3xl border border-neutral-800 bg-neutral-900 p-5 shadow-2xl shadow-black/40 sm:p-9">
          <div className="mb-7 flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#6366f1] text-2xl font-bold text-white shadow-lg shadow-indigo-500/20">
              P
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">Palory</h1>
              <p className="text-sm text-neutral-400">
                Your school, in sync.
              </p>
            </div>
          </div>

          <h2 className="text-2xl font-semibold text-white">
            {mode === "sign_in" ? "Welcome back" : "Create your account"}
          </h2>
          <p className="mt-2 text-sm leading-6 text-neutral-400">
            {mode === "sign_in"
              ? "Sign in to continue to your classes, plans, and calendar."
              : "Sign up to keep your study workspace private and in sync."}
          </p>

          <form onSubmit={handleSubmit} className="mt-7 space-y-4">
            <label className="block space-y-2 text-sm font-medium text-neutral-200">
              Email
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="min-h-11 w-full rounded-xl border border-neutral-700 bg-neutral-950 px-4 py-3 text-white outline-none transition placeholder:text-neutral-500 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30"
              />
            </label>
            <label className="block space-y-2 text-sm font-medium text-neutral-200">
              Password
              <input
                type="password"
                autoComplete={mode === "sign_in" ? "current-password" : "new-password"}
                minLength={6}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="min-h-11 w-full rounded-xl border border-neutral-700 bg-neutral-950 px-4 py-3 text-white outline-none transition placeholder:text-neutral-500 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30"
              />
            </label>

            {errorMessage && (
              <p role="alert" className="rounded-xl bg-red-950/60 px-3.5 py-3 text-sm text-red-300">
                {errorMessage}
              </p>
            )}
            {notice && (
              <p role="status" className="rounded-xl bg-indigo-950/60 px-3.5 py-3 text-sm text-indigo-300">
                {notice}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="tactile-press flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#6366f1] px-4 py-3 font-semibold text-white transition hover:bg-[#4f46e5] disabled:cursor-wait disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4" />
              {submitting
                ? "Please wait…"
                : mode === "sign_in"
                  ? "Sign in"
                  : "Sign up"}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-neutral-400">
            {mode === "sign_in" ? "New to Palory?" : "Already have an account?"}{" "}
            <button
              type="button"
              onClick={() => {
                triggerHaptic("selection");
                setMode(mode === "sign_in" ? "sign_up" : "sign_in");
                setErrorMessage("");
                setNotice("");
              }}
              className="tactile-press inline-flex items-center justify-center px-2 font-semibold text-indigo-400 hover:text-indigo-300"
            >
              {mode === "sign_in" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </section>
      </main>
    );
  }

  return (
    <>
      {children}
      <SettingsMenu session={session} />
    </>
  );
}
