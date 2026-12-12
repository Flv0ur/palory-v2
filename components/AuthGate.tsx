"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { LogOut, Sparkles } from "lucide-react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";

type AuthMode = "sign_in" | "sign_up";

export function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [mode, setMode] = useState<AuthMode>("sign_in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      setCheckingSession(false);
      setErrorMessage("");
    });

    void supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) setErrorMessage(error.message);
        setSession(data.session);
        setCheckingSession(false);
      })
      .catch((error: unknown) => {
        if (!active) return;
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

  const handleSignOut = async () => {
    setSigningOut(true);
    setErrorMessage("");
    try {
      const { error } = await supabase.auth.signOut();
      if (error) setErrorMessage(error.message);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not sign out.");
    } finally {
      setSigningOut(false);
    }
  };

  if (checkingSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-sm text-zinc-400">
        Loading Palory…
      </div>
    );
  }

  if (!session) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 py-10 text-zinc-100">
        <section className="w-full max-w-md rounded-3xl border border-white/10 bg-zinc-900/90 p-7 shadow-2xl shadow-violet-950/30 sm:p-9">
          <div className="mb-7 flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-600 text-2xl font-bold text-white shadow-lg shadow-violet-900/40">
              P
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">Palory</h1>
              <p className="text-sm text-zinc-400">Your school, in sync.</p>
            </div>
          </div>

          <h2 className="text-2xl font-semibold">
            {mode === "sign_in" ? "Welcome back" : "Create your account"}
          </h2>
          <p className="mt-2 text-sm leading-6 text-zinc-400">
            {mode === "sign_in"
              ? "Sign in to continue to your classes, plans, and calendar."
              : "Sign up to keep your study workspace private and in sync."}
          </p>

          <form onSubmit={handleSubmit} className="mt-7 space-y-4">
            <label className="block space-y-2 text-sm font-medium text-zinc-300">
              Email
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-zinc-100 outline-none transition focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20"
              />
            </label>
            <label className="block space-y-2 text-sm font-medium text-zinc-300">
              Password
              <input
                type="password"
                autoComplete={mode === "sign_in" ? "current-password" : "new-password"}
                minLength={6}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-zinc-100 outline-none transition focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20"
              />
            </label>

            {errorMessage && (
              <p role="alert" className="rounded-xl bg-red-950/60 px-3.5 py-3 text-sm text-red-300">
                {errorMessage}
              </p>
            )}
            {notice && (
              <p role="status" className="rounded-xl bg-violet-950/60 px-3.5 py-3 text-sm text-violet-200">
                {notice}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-3 font-semibold text-white transition hover:bg-violet-500 disabled:cursor-wait disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4" />
              {submitting
                ? "Please wait…"
                : mode === "sign_in"
                  ? "Sign in"
                  : "Sign up"}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-zinc-400">
            {mode === "sign_in" ? "New to Palory?" : "Already have an account?"}{" "}
            <button
              type="button"
              onClick={() => {
                setMode(mode === "sign_in" ? "sign_up" : "sign_in");
                setErrorMessage("");
                setNotice("");
              }}
              className="font-semibold text-violet-300 hover:text-violet-200"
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
      <button
        type="button"
        onClick={handleSignOut}
        disabled={signingOut}
        className="fixed right-5 bottom-5 z-50 inline-flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900/95 px-4 py-2.5 text-sm font-medium text-zinc-100 shadow-lg transition hover:border-violet-500 hover:bg-zinc-800 disabled:opacity-60"
      >
        <LogOut className="h-4 w-4" />
        {signingOut ? "Signing out…" : "Sign out"}
      </button>
      {errorMessage && (
        <p
          role="alert"
          className="fixed right-5 bottom-20 z-50 max-w-sm rounded-xl border border-red-900 bg-zinc-950 px-4 py-3 text-sm text-red-300 shadow-lg"
        >
          {errorMessage}
        </p>
      )}
    </>
  );
}
