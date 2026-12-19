"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  Download,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import {
  DEFAULT_ACCENT_HUE,
  type AppearancePreferences,
  type AppearanceTheme,
} from "@/lib/appearance";
import { useAppearancePreferences } from "@/lib/useAppearancePreferences";
import {
  readSettingsPreferences,
  type SettingsPreferences,
  useSettingsPreferences,
} from "@/lib/settingsPreferences";
import {
  TACTILE_SOUND_CHANGE_EVENT,
  isTactileSoundEnabled,
  setTactileSoundEnabled,
  triggerHaptic,
} from "@/lib/haptics";

const OPEN_SETTINGS_EVENT = "palory:open-settings";

function subscribeToTactileSound(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(TACTILE_SOUND_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(TACTILE_SOUND_CHANGE_EVENT, callback);
  };
}

type Choice<T extends string | number> = {
  label: string;
  value: T;
};

function PreferenceSelector<T extends string | number>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: T;
  choices: Choice<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
        {label}
      </legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {choices.map((choice) => {
          const selected = choice.value === value;
          return (
            <button
              key={choice.value}
              type="button"
              aria-pressed={selected}
              onClick={() => onChange(choice.value)}
              className={`min-h-11 min-w-0 rounded-xl border px-3 py-2 text-sm font-medium transition ${
                selected
                  ? "accent-strong-border accent-bg accent-on-primary"
                    : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900/80 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-200"
              }`}
            >
              {choice.label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function SettingsSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 border-b border-zinc-200 py-5 last:border-0 dark:border-zinc-800/80">
      <h3 className="mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-zinc-500">
        {title}
      </h3>
      <div className="space-y-5">{children}</div>
    </section>
  );
}

export function SettingsMenu({ session }: { session: Session }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [displayName, setDisplayName] = useState(
    typeof session.user.user_metadata?.display_name === "string"
      ? session.user.user_metadata.display_name
      : ""
  );
  const [nameSaving, setNameSaving] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [clearingTasks, setClearingTasks] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const closeTimeoutRef = useRef<number | null>(null);
  const hueSaveTimeoutRef = useRef<number | null>(null);
  const appearanceSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const preferenceSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const closingRef = useRef(false);
  const soundOn = useSyncExternalStore(
    subscribeToTactileSound,
    isTactileSoundEnabled,
    () => false
  );
  const { preferences, updatePreferences } = useSettingsPreferences();
  const {
    preferences: appearance,
    updatePreferences: updateAppearancePreferences,
  } = useAppearancePreferences();
  const previousUserIdRef = useRef(session.user.id);

  const closeSettings = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    closeTimeoutRef.current = window.setTimeout(() => {
      setOpen(false);
      setClosing(false);
      closingRef.current = false;
      closeTimeoutRef.current = null;
    }, 200);
  }, []);

  useEffect(() => {
    const handleOpenSettings = () => {
      returnFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setFeedback(null);
      closingRef.current = false;
      setClosing(false);
      setOpen(true);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, handleOpenSettings);
    return () =>
      window.removeEventListener(OPEN_SETTINGS_EVENT, handleOpenSettings);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    const returnFocusElement = returnFocusRef.current;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeSettings();
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    closeButtonRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      returnFocusElement?.focus();
      returnFocusRef.current = null;
    };
  }, [open, closeSettings]);

  useEffect(
    () => () => {
      if (closeTimeoutRef.current !== null) {
        window.clearTimeout(closeTimeoutRef.current);
      }
      if (hueSaveTimeoutRef.current !== null) {
        window.clearTimeout(hueSaveTimeoutRef.current);
      }
    },
    []
  );

  useEffect(() => {
    if (previousUserIdRef.current === session.user.id) return;
    previousUserIdRef.current = session.user.id;
    if (hueSaveTimeoutRef.current !== null) {
      window.clearTimeout(hueSaveTimeoutRef.current);
      hueSaveTimeoutRef.current = null;
    }
  }, [session.user.id]);

  const saveAppearanceLocally = (
    next: AppearancePreferences
  ): boolean => {
    try {
      updateAppearancePreferences(next);
      setFeedback(null);
      return true;
    } catch (error) {
      setFeedback({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not save your preferences.",
      });
      return false;
    }
  };

  const persistAppearanceToAccount = (next: AppearancePreferences) => {
    appearanceSaveQueueRef.current = appearanceSaveQueueRef.current
      .then(async () => {
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (data.session?.user.id !== session.user.id) return;

        const { error } = await supabase.auth.updateUser({
          data: {
            theme: next.theme,
            accent_hue: next.accentHue,
          },
        });
        if (error) throw error;
        setFeedback(null);
      })
      .catch((error: unknown) => {
        setFeedback({
          kind: "error",
          message:
            error instanceof Error
              ? error.message
              : "Could not save your appearance to your account.",
        });
      });
  };

  const clearHueSaveTimeout = () => {
    if (hueSaveTimeoutRef.current !== null) {
      window.clearTimeout(hueSaveTimeoutRef.current);
      hueSaveTimeoutRef.current = null;
    }
  };

  const updateTheme = (theme: AppearanceTheme) => {
    clearHueSaveTimeout();
    const next = { ...appearance, theme };
    if (saveAppearanceLocally(next)) persistAppearanceToAccount(next);
  };

  const updateAccentHue = (accentHue: number) => {
    const next = { ...appearance, accentHue };
    if (!saveAppearanceLocally(next)) return;
    clearHueSaveTimeout();
    hueSaveTimeoutRef.current = window.setTimeout(() => {
      hueSaveTimeoutRef.current = null;
      persistAppearanceToAccount(next);
    }, 400);
  };

  const resetAccentHue = () => {
    clearHueSaveTimeout();
    const next = { ...appearance, accentHue: DEFAULT_ACCENT_HUE };
    if (saveAppearanceLocally(next)) persistAppearanceToAccount(next);
  };

  const updatePreference = <K extends keyof SettingsPreferences>(
    key: K,
    value: SettingsPreferences[K]
  ) => {
    try {
      const next = { ...readSettingsPreferences(), [key]: value };
      updatePreferences(next);
      setFeedback(null);
      preferenceSaveQueueRef.current = preferenceSaveQueueRef.current
        .then(async () => {
          const { data, error: sessionError } =
            await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (data.session?.user.id !== session.user.id) return;

          const { error } = await supabase.auth.updateUser({
            data: {
              week_starts_on: next.weekStartsOn,
              time_format: next.timeFormat,
              default_view: next.defaultView,
            },
          });
          if (error) throw error;
        })
        .catch((error: unknown) => {
          setFeedback({
            kind: "error",
            message:
              error instanceof Error
                ? error.message
                : "Could not save your calendar preferences to your account.",
          });
        });
    } catch (error) {
      setFeedback({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not save your preferences.",
      });
    }
  };

  const toggleTactileSound = () => {
    const next = !soundOn;
    setTactileSoundEnabled(next);
    triggerHaptic(next ? "success" : "light");
  };

  const saveDisplayName = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNameSaving(true);
    setFeedback(null);
    try {
      const { error } = await supabase.auth.updateUser({
        data: { display_name: displayName.trim() },
      });
      if (error) throw error;
      setFeedback({ kind: "success", message: "Display name saved." });
    } catch (error) {
      setFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not save your name.",
      });
    } finally {
      setNameSaving(false);
    }
  };

  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);
    if (newPassword !== passwordConfirmation) {
      setFeedback({ kind: "error", message: "Your passwords do not match." });
      return;
    }

    setPasswordSaving(true);
    try {
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
      });
      if (error) throw error;
      setNewPassword("");
      setPasswordConfirmation("");
      setPasswordOpen(false);
      setFeedback({ kind: "success", message: "Password updated." });
    } catch (error) {
      setFeedback({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not update your password.",
      });
    } finally {
      setPasswordSaving(false);
    }
  };

  const signOut = async () => {
    setSigningOut(true);
    setFeedback(null);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    } catch (error) {
      setFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not sign out.",
      });
      setSigningOut(false);
    }
  };

  const exportData = async () => {
    setExporting(true);
    setFeedback(null);
    try {
      const userId = session.user.id;
      const [tasks, events, classes, studyPlans] = await Promise.all([
        supabase.from("tasks").select("*").eq("user_id", userId),
        supabase.from("events").select("*").eq("user_id", userId),
        supabase.from("classes").select("*").eq("user_id", userId),
        supabase.from("study_plans").select("*").eq("user_id", userId),
      ]);
      const failedQuery = [tasks, events, classes, studyPlans].find(
        (result) => result.error
      );
      if (failedQuery?.error) throw failedQuery.error;

      const backup = {
        exported_at: new Date().toISOString(),
        user: { id: userId, email: session.user.email ?? null },
        tasks: tasks.data ?? [],
        events: events.data ?? [],
        classes: classes.data ?? [],
        study_plans: studyPlans.data ?? [],
      };
      const file = new Blob([JSON.stringify(backup, null, 2)], {
        type: "application/json",
      });
      const downloadUrl = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = `palory-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 0);
      setFeedback({ kind: "success", message: "Your backup has been downloaded." });
    } catch (error) {
      setFeedback({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not export your data.",
      });
    } finally {
      setExporting(false);
    }
  };

  const clearCompletedTasks = async () => {
    setClearingTasks(true);
    setFeedback(null);
    try {
      const { error } = await supabase
        .from("tasks")
        .delete()
        .eq("user_id", session.user.id)
        .eq("completed", true);
      if (error) throw error;
      setConfirmClear(false);
      setFeedback({ kind: "success", message: "Completed tasks were cleared." });
    } catch (error) {
      setFeedback({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not clear completed tasks.",
      });
    } finally {
      setClearingTasks(false);
    }
  };

  return (
    <>
      {open && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center md:items-center md:p-6">
          <button
            type="button"
            aria-label="Close settings"
            tabIndex={-1}
            onClick={closeSettings}
            className={`animate-fade-in absolute inset-0 bg-zinc-950/65 backdrop-blur-sm transition-opacity duration-200 ${
              closing ? "opacity-0" : "opacity-100"
            }`}
          />
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
            className={`animate-sheet-up relative z-10 flex max-h-[90dvh] w-full min-w-0 flex-col overflow-hidden rounded-t-3xl border border-zinc-200 bg-white pb-[max(1rem,env(safe-area-inset-bottom))] text-zinc-900 shadow-2xl shadow-black/20 transition-all duration-200 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:shadow-black/50 md:max-h-[min(88dvh,52rem)] md:max-w-2xl md:rounded-3xl md:pb-0 ${
              closing
                ? "pointer-events-none translate-y-8 opacity-0 md:translate-y-2"
                : "translate-y-0 opacity-100"
            }`}
          >
            <header className="flex shrink-0 items-center justify-between gap-4 border-b border-zinc-200 px-5 pb-4 pt-5 sm:px-6 dark:border-zinc-800">
              <div className="min-w-0">
                <h2
                  id="settings-title"
                  className="text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-50"
                >
                  Settings
                </h2>
                <p className="mt-1 truncate text-sm text-zinc-500 dark:text-zinc-400">
                  Personalize your Palory workspace
                </p>
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={closeSettings}
                aria-label="Close settings"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-zinc-100 text-zinc-600 transition hover:bg-zinc-200 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 sm:px-6">
              {feedback && (
                <p
                  role={feedback.kind === "error" ? "alert" : "status"}
                  className={`mt-4 rounded-xl border px-3.5 py-3 text-sm ${
                    feedback.kind === "error"
                      ? "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/50 dark:text-red-300"
                      : "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300"
                  }`}
                >
                  {feedback.message}
                </p>
              )}

              <SettingsSection title="Account & Profile">
                <div className="min-w-0">
                  <p className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    Email
                  </p>
                  <p className="min-h-11 truncate rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-3 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-400">
                    {session.user.email ?? "No email address"}
                  </p>
                </div>

                <form onSubmit={saveDisplayName} className="space-y-2">
                  <label
                    htmlFor="settings-display-name"
                    className="block text-sm font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Display name
                  </label>
                  <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                    <input
                      id="settings-display-name"
                      type="text"
                      autoComplete="nickname"
                      maxLength={80}
                      value={displayName}
                      onChange={(event) => setDisplayName(event.target.value)}
                      className="min-h-11 min-w-0 flex-1 rounded-xl border border-zinc-300 bg-white px-3.5 py-2.5 text-sm text-zinc-900 outline-none transition placeholder:text-zinc-500 focus:border-zinc-500 focus:ring-2 focus:ring-zinc-500/20 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-zinc-600 dark:focus:ring-zinc-500/20"
                      placeholder="How should we address you?"
                    />
                    <button
                      type="submit"
                      disabled={nameSaving}
                      className="min-h-11 rounded-xl accent-bg px-4 py-2.5 text-sm font-semibold accent-on-primary transition hover:accent-hover-bg disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {nameSaving ? "Saving…" : "Save name"}
                    </button>
                  </div>
                  <p className="text-xs leading-5 text-zinc-500">
                    Saved to your account profile for personalized greetings.
                  </p>
                </form>

                <div>
                  <button
                    type="button"
                    onClick={() => {
                      setPasswordOpen((current) => !current);
                      setFeedback(null);
                    }}
                    aria-expanded={passwordOpen}
                    className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 text-sm font-medium text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-200 dark:hover:bg-zinc-900"
                  >
                    Change password
                    <ChevronDown
                      className={`h-4 w-4 transition-transform ${
                        passwordOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  {passwordOpen && (
                    <form
                      onSubmit={changePassword}
                      className="mt-3 space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50"
                    >
                      <label className="block space-y-2 text-sm text-zinc-700 dark:text-zinc-300">
                        New password
                        <input
                          type="password"
                          autoComplete="new-password"
                          minLength={6}
                          required
                          value={newPassword}
                          onChange={(event) => setNewPassword(event.target.value)}
                          className="min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-3.5 text-sm text-zinc-900 outline-none focus:border-zinc-500 focus:ring-2 focus:ring-zinc-500/20 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-600 dark:focus:ring-zinc-500/20"
                        />
                      </label>
                      <label className="block space-y-2 text-sm text-zinc-700 dark:text-zinc-300">
                        Confirm new password
                        <input
                          type="password"
                          autoComplete="new-password"
                          minLength={6}
                          required
                          value={passwordConfirmation}
                          onChange={(event) =>
                            setPasswordConfirmation(event.target.value)
                          }
                          className="min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-3.5 text-sm text-zinc-900 outline-none focus:border-zinc-500 focus:ring-2 focus:ring-zinc-500/20 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-600 dark:focus:ring-zinc-500/20"
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={passwordSaving}
                        className="min-h-11 w-full rounded-xl accent-bg px-4 text-sm font-semibold accent-on-primary transition hover:accent-hover-bg disabled:opacity-60 sm:w-auto"
                      >
                        {passwordSaving ? "Updating…" : "Update password"}
                      </button>
                    </form>
                  )}
                </div>

                <button
                  type="button"
                  onClick={signOut}
                  disabled={signingOut}
                  className="min-h-11 w-full rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-sm font-semibold text-red-700 transition hover:border-red-400 hover:bg-red-100 disabled:cursor-wait disabled:opacity-60 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300 dark:hover:border-red-700 dark:hover:bg-red-950"
                >
                  {signingOut ? "Signing out…" : "Sign Out"}
                </button>
              </SettingsSection>

              <SettingsSection title="Appearance & Theme">
                <PreferenceSelector
                  label="Color theme"
                  value={appearance.theme}
                  choices={[
                    { label: "Dark", value: "dark" },
                    { label: "Light", value: "light" },
                  ]}
                  onChange={updateTheme}
                />
                <div className="flex min-h-11 items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      Haptic / Tactile Audio
                    </p>
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                      Play subtle sound feedback for taps and actions.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={soundOn}
                    aria-label="Haptic / Tactile Audio"
                    onClick={toggleTactileSound}
                    className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors ${
                      soundOn
                        ? "accent-bg"
                        : "bg-zinc-300 dark:bg-zinc-700"
                    }`}
                  >
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full bg-white shadow-sm transition-transform ${
                        soundOn ? "translate-x-7" : "translate-x-1"
                      }`}
                    >
                      {soundOn ? (
                        <Volume2 className="h-3.5 w-3.5 text-zinc-700" />
                      ) : (
                        <VolumeX className="h-3.5 w-3.5 text-zinc-500" />
                      )}
                    </span>
                  </button>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <label
                      htmlFor="settings-accent-hue"
                      className="text-sm font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Accent color hue
                    </label>
                    <div className="flex items-center gap-2">
                      <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                        {appearance.accentHue}°
                      </span>
                      <span
                        aria-hidden="true"
                        className="h-7 w-7 rounded-lg border border-zinc-200 shadow-sm dark:border-zinc-700"
                        style={{
                          backgroundColor: `hsl(${appearance.accentHue} 78% ${
                            appearance.theme === "dark" ? 62 : 46
                          }%)`,
                        }}
                      />
                    </div>
                  </div>
                  <input
                    id="settings-accent-hue"
                    type="range"
                    min={0}
                    max={360}
                    step={1}
                    value={appearance.accentHue}
                    onChange={(event) =>
                      updateAccentHue(Number(event.target.value))
                    }
                    className="settings-hue-slider"
                  />
                  <button
                    type="button"
                    onClick={resetAccentHue}
                    disabled={appearance.accentHue === DEFAULT_ACCENT_HUE}
                    className="min-h-11 rounded-xl border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
                  >
                    Reset to Default Purple
                  </button>
                </div>
              </SettingsSection>

              <SettingsSection title="Calendar & Task Preferences">
                <PreferenceSelector
                  label="Week starts on"
                  value={preferences.weekStartsOn}
                  choices={[
                    { label: "Sunday", value: "sunday" },
                    { label: "Monday", value: "monday" },
                  ]}
                  onChange={(value) => updatePreference("weekStartsOn", value)}
                />
                <PreferenceSelector
                  label="Time format"
                  value={preferences.timeFormat}
                  choices={[
                    { label: "12-hour (AM/PM)", value: "12h" },
                    { label: "24-hour", value: "24h" },
                  ]}
                  onChange={(value) => updatePreference("timeFormat", value)}
                />
                <PreferenceSelector
                  label="Default view on open"
                  value={preferences.defaultView}
                  choices={[
                    { label: "Dashboard", value: "dashboard" },
                    { label: "Calendar", value: "calendar" },
                    { label: "Tasks", value: "tasks" },
                  ]}
                  onChange={(value) => updatePreference("defaultView", value)}
                />
              </SettingsSection>

              <SettingsSection title="Data & Workspace Management">
                <div className="space-y-2">
                  <p className="text-sm leading-5 text-zinc-600 dark:text-zinc-400">
                    Download your tasks, events, classes, and study plans as a
                    JSON backup.
                  </p>
                  <button
                    type="button"
                    onClick={exportData}
                    disabled={exporting}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-zinc-50 px-4 py-2.5 text-sm font-semibold text-zinc-800 transition hover:border-zinc-400 hover:bg-zinc-100 disabled:cursor-wait disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-600 dark:hover:bg-zinc-800 sm:w-auto"
                  >
                    <Download className="h-4 w-4" />
                    {exporting ? "Preparing backup…" : "Export My Data"}
                  </button>
                </div>
                <div className="space-y-3 rounded-xl border border-red-200 bg-red-50/60 p-3.5 dark:border-red-900/50 dark:bg-red-950/20">
                  <div>
                    <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                      Clear completed tasks
                    </p>
                    <p className="mt-1 text-xs leading-5 text-zinc-600 dark:text-zinc-500">
                      This permanently deletes only your completed tasks.
                    </p>
                  </div>
                  {!confirmClear ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClear(true)}
                      className="min-h-11 w-full rounded-xl border border-red-300 px-4 py-2.5 text-sm font-semibold text-red-700 transition hover:bg-red-50 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60 sm:w-auto"
                    >
                      Clear Completed Tasks
                    </button>
                  ) : (
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <p className="mr-auto text-sm text-red-700 dark:text-red-200">
                        Delete all completed tasks?
                      </p>
                      <button
                        type="button"
                        onClick={() => setConfirmClear(false)}
                        disabled={clearingTasks}
                        className="min-h-11 rounded-xl border border-zinc-300 px-4 py-2.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={clearCompletedTasks}
                        disabled={clearingTasks}
                        className="min-h-11 rounded-xl bg-red-700 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-red-600 disabled:opacity-60"
                      >
                        {clearingTasks ? "Deleting…" : "Confirm delete"}
                      </button>
                    </div>
                  )}
                </div>
              </SettingsSection>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
