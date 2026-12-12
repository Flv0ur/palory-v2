"use client";

import { useSyncExternalStore } from "react";
import {
  applyAppearance,
  APPEARANCE_CHANGE_EVENT,
  APPEARANCE_STORAGE_KEY,
  DEFAULT_APPEARANCE,
  parseAppearancePreferences,
  saveAppearancePreferences,
  type AppearancePreferences,
  type AppearanceTheme,
} from "@/lib/appearance";

const DEFAULT_APPEARANCE_JSON = JSON.stringify(DEFAULT_APPEARANCE);

function getSnapshot(): string {
  try {
    return (
      window.localStorage.getItem(APPEARANCE_STORAGE_KEY) ??
      DEFAULT_APPEARANCE_JSON
    );
  } catch {
    return DEFAULT_APPEARANCE_JSON;
  }
}

function subscribe(callback: () => void) {
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== APPEARANCE_STORAGE_KEY && event.key !== null) return;
    applyAppearance(parseAppearancePreferences(getSnapshot()));
    callback();
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener(APPEARANCE_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(APPEARANCE_CHANGE_EVENT, callback);
  };
}

export function useAppearancePreferences() {
  const saved = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => DEFAULT_APPEARANCE_JSON
  );
  const preferences = parseAppearancePreferences(saved);

  const updateTheme = (theme: AppearanceTheme) => {
    saveAppearancePreferences({ ...preferences, theme });
  };
  const updateAccentHue = (accentHue: number) => {
    saveAppearancePreferences({ ...preferences, accentHue });
  };
  const updatePreferences = (next: AppearancePreferences) => {
    saveAppearancePreferences(next);
  };

  return { preferences, updateTheme, updateAccentHue, updatePreferences };
}
