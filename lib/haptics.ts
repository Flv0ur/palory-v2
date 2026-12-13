export type HapticStyle =
  | "selection"
  | "light"
  | "medium"
  | "heavy"
  | "pop"
  | "success"
  | "warning"
  | "error"
  | "upload";

const SOUND_STORAGE_KEY = "palory:tactile-sound";
export const TACTILE_SOUND_CHANGE_EVENT = "palory:tactile-sound-change";

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function isTactileSoundEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem(SOUND_STORAGE_KEY) === "true";
}

export function setTactileSoundEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(SOUND_STORAGE_KEY, String(enabled));
  window.dispatchEvent(new Event(TACTILE_SOUND_CHANGE_EVENT));
}

function scheduleTone(
  ctx: AudioContext,
  startAt: number,
  fromFreq: number,
  toFreq: number,
  duration: number,
  volume: number,
  type: OscillatorType = "sine"
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(fromFreq, startAt);
  osc.frequency.exponentialRampToValueAtTime(Math.max(40, toFreq), startAt + duration);

  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.linearRampToValueAtTime(volume, startAt + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startAt);
  osc.stop(startAt + duration + 0.01);
}

function playTactileTone(style: HapticStyle) {
  if (!isTactileSoundEnabled()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;

    switch (style) {
      case "success":
        scheduleTone(ctx, now, 523.25, 659.25, 0.075, 0.032, "sine");
        scheduleTone(ctx, now + 0.065, 659.25, 987.77, 0.11, 0.036, "sine");
        break;
      case "upload":
        scheduleTone(ctx, now, 392, 523.25, 0.07, 0.028, "sine");
        scheduleTone(ctx, now + 0.06, 523.25, 783.99, 0.08, 0.03, "sine");
        scheduleTone(ctx, now + 0.12, 783.99, 1046.5, 0.13, 0.034, "triangle");
        break;
      case "error":
        scheduleTone(ctx, now, 240, 175, 0.08, 0.038, "triangle");
        scheduleTone(ctx, now + 0.075, 190, 130, 0.11, 0.038, "triangle");
        break;
      case "warning":
        scheduleTone(ctx, now, 320, 260, 0.09, 0.03, "triangle");
        break;
      case "pop":
        scheduleTone(ctx, now, 300, 620, 0.045, 0.03, "sine");
        break;
      case "heavy":
        scheduleTone(ctx, now, 180, 95, 0.065, 0.035, "sine");
        break;
      case "medium":
        scheduleTone(ctx, now, 360, 190, 0.045, 0.026, "sine");
        break;
      case "selection":
        scheduleTone(ctx, now, 560, 400, 0.024, 0.016, "sine");
        break;
      case "light":
      default:
        scheduleTone(ctx, now, 440, 290, 0.03, 0.02, "sine");
        break;
    }
  } catch {
    // Ignore audio errors when autoplay/audio context is blocked
  }
}

const VIBRATION_PATTERNS: Record<HapticStyle, number | number[]> = {
  selection: 7,
  light: 12,
  medium: 20,
  heavy: [28, 18, 12],
  pop: [8, 14, 18],
  success: [12, 24, 20, 18, 28],
  warning: [18, 28, 18],
  error: [28, 35, 28, 35, 20],
  upload: [10, 18, 14, 18, 26],
};

/**
 * Triggers rich device vibration patterns (when supported) and optional Web Audio tactile feedback.
 */
export function triggerHaptic(style: HapticStyle = "light"): void {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(VIBRATION_PATTERNS[style]);
    } catch {
      // Ignore unsupported environments
    }
  }
  playTactileTone(style);
}
