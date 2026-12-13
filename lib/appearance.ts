export type AppearanceTheme = "dark" | "light";

export type AppearancePreferences = {
  theme: AppearanceTheme;
  accentHue: number;
};

export const DEFAULT_ACCENT_HUE = 250;
export const DEFAULT_APPEARANCE: AppearancePreferences = {
  theme: "dark",
  accentHue: DEFAULT_ACCENT_HUE,
};
export const APPEARANCE_STORAGE_KEY = "palory:appearance";
export const APPEARANCE_CHANGE_EVENT = "palory:appearance-change";
let appearanceTransitionTimeout: number | null = null;

export const APPEARANCE_BOOTSTRAP_SCRIPT = `(() => {
  const root = document.documentElement;
  const fallback = { theme: "dark", accentHue: ${DEFAULT_ACCENT_HUE} };
  let preferences = fallback;
  try {
    const saved = JSON.parse(localStorage.getItem("${APPEARANCE_STORAGE_KEY}") || "null");
    if (saved && typeof saved === "object") {
      preferences = {
        theme: saved.theme === "light" ? "light" : "dark",
        accentHue: Number.isFinite(saved.accentHue)
          ? Math.max(0, Math.min(360, Math.round(saved.accentHue)))
          : fallback.accentHue
      };
    }
  } catch {
    preferences = fallback;
  }

  const hue = preferences.accentHue;
  const isDark = preferences.theme === "dark";
  const primaryLightness = isDark ? 62 : 46;
  const saturation = 78;
  const toRgb = (lightness) => {
    const s = saturation / 100;
    const l = lightness / 100;
    const chroma = (1 - Math.abs(2 * l - 1)) * s;
    const segment = hue / 60;
    const secondary = chroma * (1 - Math.abs(segment % 2 - 1));
    let rgb = [0, 0, 0];
    if (segment < 1) rgb = [chroma, secondary, 0];
    else if (segment < 2) rgb = [secondary, chroma, 0];
    else if (segment < 3) rgb = [0, chroma, secondary];
    else if (segment < 4) rgb = [0, secondary, chroma];
    else if (segment < 5) rgb = [secondary, 0, chroma];
    else rgb = [chroma, 0, secondary];
    const offset = l - chroma / 2;
    return rgb.map((channel) => channel + offset);
  };
  const luminance = (rgb) => rgb.reduce((sum, channel, index) => {
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
  const contrast = (first, second) => {
    const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
    return (values[0] + 0.05) / (values[1] + 0.05);
  };
  const primary = toRgb(primaryLightness);
  const surface = isDark ? [9 / 255, 9 / 255, 11 / 255] : [1, 1, 1];
  let textLightness = primaryLightness;
  for (let step = 0; step < 100; step += 1) {
    if (contrast(toRgb(textLightness), surface) >= 5) break;
    textLightness += isDark ? 0.5 : -0.5;
  }
  const accentText = "hsl(" + hue + " 78% " + textLightness + "%)";
  const accentForeground = contrast(primary, [0, 0, 0]) >= contrast(primary, [1, 1, 1])
    ? "#000000"
    : "#ffffff";

  root.dataset.theme = preferences.theme;
  root.style.setProperty("--accent-hue", String(hue));
  root.style.setProperty("--accent-text", accentText);
  root.style.setProperty("--accent-on-primary", accentForeground);
})();`;

function isAppearancePreferences(value: unknown): value is AppearancePreferences {
  if (!value || typeof value !== "object") return false;
  const preferences = value as Record<string, unknown>;
  return (
    (preferences.theme === "dark" || preferences.theme === "light") &&
    typeof preferences.accentHue === "number" &&
    Number.isFinite(preferences.accentHue)
  );
}

export function parseAppearancePreferences(
  saved: string | null
): AppearancePreferences {
  try {
    const parsed: unknown = saved ? JSON.parse(saved) : null;
    if (!isAppearancePreferences(parsed)) return DEFAULT_APPEARANCE;
    return {
      theme: parsed.theme,
      accentHue: Math.max(0, Math.min(360, Math.round(parsed.accentHue))),
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

function hslToRgb(hue: number, lightness: number): [number, number, number] {
  const saturation = 0.78;
  const l = lightness / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * saturation;
  const segment = hue / 60;
  const secondary = chroma * (1 - Math.abs((segment % 2) - 1));
  let rgb: [number, number, number];

  if (segment < 1) rgb = [chroma, secondary, 0];
  else if (segment < 2) rgb = [secondary, chroma, 0];
  else if (segment < 3) rgb = [0, chroma, secondary];
  else if (segment < 4) rgb = [0, secondary, chroma];
  else if (segment < 5) rgb = [secondary, 0, chroma];
  else rgb = [chroma, 0, secondary];

  const offset = l - chroma / 2;
  return [
    rgb[0] + offset,
    rgb[1] + offset,
    rgb[2] + offset,
  ];
}

function luminance(rgb: [number, number, number]): number {
  return rgb.reduce((sum, channel, index) => {
    const linear =
      channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
}

function contrastRatio(
  first: [number, number, number],
  second: [number, number, number]
): number {
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

function setAccentContrastColors(preferences: AppearancePreferences): void {
  const isDark = preferences.theme === "dark";
  const primaryLightness = isDark ? 62 : 46;
  const primary = hslToRgb(preferences.accentHue, primaryLightness);
  const surface: [number, number, number] = isDark
    ? [9 / 255, 9 / 255, 11 / 255]
    : [1, 1, 1];
  let textLightness = primaryLightness;

  for (let step = 0; step < 100; step += 1) {
    if (
      contrastRatio(hslToRgb(preferences.accentHue, textLightness), surface) >=
      5
    ) {
      break;
    }
    textLightness += isDark ? 0.5 : -0.5;
  }

  const textColor = `hsl(${preferences.accentHue} 78% ${textLightness}%)`;
  const black: [number, number, number] = [0, 0, 0];
  const white: [number, number, number] = [1, 1, 1];
  const foreground =
    contrastRatio(primary, black) >= contrastRatio(primary, white)
      ? "#000000"
      : "#ffffff";
  const root = document.documentElement;
  root.style.setProperty("--accent-text", textColor);
  root.style.setProperty("--accent-on-primary", foreground);
}

export function applyAppearance(
  preferences: AppearancePreferences,
  animate = false
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (animate) {
    root.classList.add("theme-transition");
    if (appearanceTransitionTimeout !== null) {
      window.clearTimeout(appearanceTransitionTimeout);
    }
    appearanceTransitionTimeout = window.setTimeout(() => {
      root.classList.remove("theme-transition");
      appearanceTransitionTimeout = null;
    }, 220);
  }
  root.dataset.theme = preferences.theme;
  root.style.setProperty("--accent-hue", String(preferences.accentHue));
  setAccentContrastColors(preferences);
}

export function saveAppearancePreferences(
  preferences: AppearancePreferences,
  animate = true
): void {
  if (typeof window === "undefined") {
    throw new Error("Appearance preferences can only be saved in a browser.");
  }
  const normalized = {
    theme: preferences.theme,
    accentHue: Math.max(0, Math.min(360, Math.round(preferences.accentHue))),
  };
  window.localStorage.setItem(
    APPEARANCE_STORAGE_KEY,
    JSON.stringify(normalized)
  );
  applyAppearance(normalized, animate);
  window.dispatchEvent(new Event(APPEARANCE_CHANGE_EVENT));
}
