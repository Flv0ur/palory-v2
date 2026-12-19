import type { ClassRecord } from "@/lib/supabase";
import { formatTime, type TimeFormat } from "@/lib/dateTime";

export const MISC_CATEGORY = {
  id: "misc",
  name: "Miscellaneous",
  color: "#64748b",
} as const;

export const CLASS_COLOR_PRESETS = [
  "#6366f1", // Indigo
  "#8b5cf6", // Violet
  "#ec4899", // Pink
  "#ef4444", // Red
  "#f97316", // Orange
  "#eab308", // Amber
  "#10b981", // Emerald
  "#06b6d4", // Cyan
  "#3b82f6", // Blue
  "#64748b", // Slate
] as const;

export function getClassDisplay(
  classId: string | null,
  classes: ClassRecord[]
): { name: string; color: string } {
  if (!classId) {
    return { name: MISC_CATEGORY.name, color: MISC_CATEGORY.color };
  }
  const found = classes.find((c) => c.id === classId);
  if (!found) {
    return { name: MISC_CATEGORY.name, color: MISC_CATEGORY.color };
  }
  return { name: found.name, color: found.color || "#6366f1" };
}

export function toLocalDateKey(dateInput: Date | string): string {
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatDueChip(
  iso: string | null,
  timeFormat: TimeFormat = "12h"
): {
  label: string;
  isOverdue: boolean;
  isToday: boolean;
} {
  if (!iso) return { label: "No due date", isOverdue: false, isToday: false };
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return { label: "Invalid date", isOverdue: false, isToday: false };
  }

  const now = new Date();
  const todayKey = toLocalDateKey(now);
  const targetKey = toLocalDateKey(date);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const tomorrowKey = toLocalDateKey(tomorrow);

  const timeStr = formatTime(date, timeFormat);

  if (targetKey === todayKey) {
    return {
      label: `Today, ${timeStr}`,
      isOverdue: date.getTime() < now.getTime(),
      isToday: true,
    };
  }
  if (targetKey === tomorrowKey) {
    return {
      label: `Tomorrow, ${timeStr}`,
      isOverdue: false,
      isToday: false,
    };
  }

  const dateStr = date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
  });

  return {
    label: `${dateStr} · ${timeStr}`,
    isOverdue: date.getTime() < now.getTime(),
    isToday: false,
  };
}
