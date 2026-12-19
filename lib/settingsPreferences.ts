"use client";

import { useSyncExternalStore } from "react";

export type SettingsPreferences = {
  studySessionMinutes: 25 | 45 | 50 | 60;
  breakDurationMinutes: 5 | 10 | 15;
  dailyStudyGoalHours: 1 | 2 | 3 | 4 | 5 | 6;
  weekStartsOn: "sunday" | "monday";
  timeFormat: "12h" | "24h";
  defaultView: "dashboard" | "calendar" | "tasks";
};

export const DEFAULT_SETTINGS_PREFERENCES: SettingsPreferences = {
  studySessionMinutes: 25,
  breakDurationMinutes: 5,
  dailyStudyGoalHours: 1,
  weekStartsOn: "sunday",
  timeFormat: "12h",
  defaultView: "dashboard",
};

export const SETTINGS_PREFERENCES_STORAGE_KEY = "palory:settings-preferences";
export const PREFERENCES_UPDATED_EVENT = "palory:preferences-updated";
const DEFAULT_PREFERENCES_JSON = JSON.stringify(DEFAULT_SETTINGS_PREFERENCES);

function isOneOf<T extends string | number>(
  value: unknown,
  choices: readonly T[]
): value is T {
  return choices.some((choice) => choice === value);
}

function parseSettingsPreferences(saved: string | null): SettingsPreferences {
  try {
    if (!saved) return DEFAULT_SETTINGS_PREFERENCES;

    const parsed: unknown = JSON.parse(saved);
    if (!parsed || typeof parsed !== "object") {
      return DEFAULT_SETTINGS_PREFERENCES;
    }

    const values = parsed as Record<string, unknown>;
    return {
      studySessionMinutes: isOneOf(values.studySessionMinutes, [25, 45, 50, 60])
        ? values.studySessionMinutes
        : DEFAULT_SETTINGS_PREFERENCES.studySessionMinutes,
      breakDurationMinutes: isOneOf(values.breakDurationMinutes, [5, 10, 15])
        ? values.breakDurationMinutes
        : DEFAULT_SETTINGS_PREFERENCES.breakDurationMinutes,
      dailyStudyGoalHours: isOneOf(values.dailyStudyGoalHours, [
        1, 2, 3, 4, 5, 6,
      ])
        ? values.dailyStudyGoalHours
        : DEFAULT_SETTINGS_PREFERENCES.dailyStudyGoalHours,
      weekStartsOn: isOneOf(values.weekStartsOn, ["sunday", "monday"])
        ? values.weekStartsOn
        : DEFAULT_SETTINGS_PREFERENCES.weekStartsOn,
      timeFormat: isOneOf(values.timeFormat, ["12h", "24h"])
        ? values.timeFormat
        : DEFAULT_SETTINGS_PREFERENCES.timeFormat,
      defaultView: isOneOf(values.defaultView, [
        "dashboard", "calendar", "tasks",
      ])
        ? values.defaultView
        : DEFAULT_SETTINGS_PREFERENCES.defaultView,
    };
  } catch {
    return DEFAULT_SETTINGS_PREFERENCES;
  }
}

export function readSettingsPreferences(): SettingsPreferences {
  if (typeof window === "undefined") return DEFAULT_SETTINGS_PREFERENCES;

  try {
    return parseSettingsPreferences(
      window.localStorage.getItem(SETTINGS_PREFERENCES_STORAGE_KEY)
    );
  } catch {
    return DEFAULT_SETTINGS_PREFERENCES;
  }
}

export function saveSettingsPreferences(
  preferences: SettingsPreferences
): void {
  if (typeof window === "undefined") {
    throw new Error("Settings preferences can only be saved in a browser.");
  }
  window.localStorage.setItem(
    SETTINGS_PREFERENCES_STORAGE_KEY,
    JSON.stringify(preferences)
  );
  window.dispatchEvent(new Event(PREFERENCES_UPDATED_EVENT));
}

export function syncSettingsPreferencesFromUserMetadata(
  metadata: unknown
): void {
  if (!metadata || typeof metadata !== "object") return;
  const accountPreferences = metadata as Record<string, unknown>;
  const current = readSettingsPreferences();
  const next: SettingsPreferences = {
    ...current,
    weekStartsOn: isOneOf(accountPreferences.week_starts_on, [
      "sunday",
      "monday",
    ])
      ? accountPreferences.week_starts_on
      : current.weekStartsOn,
    timeFormat: isOneOf(accountPreferences.time_format, ["12h", "24h"])
      ? accountPreferences.time_format
      : current.timeFormat,
    defaultView: isOneOf(accountPreferences.default_view, [
      "dashboard",
      "calendar",
      "tasks",
    ])
      ? accountPreferences.default_view
      : current.defaultView,
  };

  if (
    next.weekStartsOn === current.weekStartsOn &&
    next.timeFormat === current.timeFormat &&
    next.defaultView === current.defaultView
  ) {
    return;
  }
  saveSettingsPreferences(next);
}

function subscribeToPreferences(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(PREFERENCES_UPDATED_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(PREFERENCES_UPDATED_EVENT, callback);
  };
}

function getPreferencesSnapshot(): string {
  try {
    return (
      window.localStorage.getItem(SETTINGS_PREFERENCES_STORAGE_KEY) ??
      DEFAULT_PREFERENCES_JSON
    );
  } catch {
    return DEFAULT_PREFERENCES_JSON;
  }
}

export function useSettingsPreferences() {
  const savedPreferences = useSyncExternalStore(
    subscribeToPreferences,
    getPreferencesSnapshot,
    () => DEFAULT_PREFERENCES_JSON
  );
  return {
    preferences: parseSettingsPreferences(savedPreferences),
    updatePreferences: saveSettingsPreferences,
  };
}
