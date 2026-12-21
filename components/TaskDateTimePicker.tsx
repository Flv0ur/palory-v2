"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatTime } from "@/lib/dateTime";

type TimeFormat = "12h" | "24h";
type WeekStartsOn = "sunday" | "monday";

interface TaskDateTimePickerProps {
  value: string;
  onChange: (value: string) => void;
  timeFormat: TimeFormat;
  weekStartsOn: WeekStartsOn;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function toLocalValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function toLocalDateTimeValue(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : toLocalValue(date);
}

export function localDateTimeToIso(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseLocalValue(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function TaskDateTimePicker({
  value,
  onChange,
  timeFormat,
  weekStartsOn,
}: TaskDateTimePickerProps) {
  const selectedDate = parseLocalValue(value);
  const [visibleMonth, setVisibleMonth] = useState(
    () =>
      selectedDate
        ? new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1)
        : new Date(new Date().getFullYear(), new Date().getMonth(), 1)
  );

  const weekdays = useMemo(() => {
    const offset = weekStartsOn === "monday" ? 1 : 0;
    return [...WEEKDAYS.slice(offset), ...WEEKDAYS.slice(0, offset)];
  }, [weekStartsOn]);

  const days = useMemo(() => {
    const firstOfMonth = new Date(
      visibleMonth.getFullYear(),
      visibleMonth.getMonth(),
      1
    );
    const weekOffset =
      (firstOfMonth.getDay() - (weekStartsOn === "monday" ? 1 : 0) + 7) % 7;
    const gridStart = new Date(
      visibleMonth.getFullYear(),
      visibleMonth.getMonth(),
      1 - weekOffset
    );

    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(gridStart);
      date.setDate(gridStart.getDate() + index);
      return date;
    });
  }, [visibleMonth, weekStartsOn]);

  const setDate = (date: Date) => {
    setVisibleMonth(new Date(date.getFullYear(), date.getMonth(), 1));
    const nextDate = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      selectedDate?.getHours() ?? 9,
      selectedDate?.getMinutes() ?? 0
    );
    onChange(toLocalValue(nextDate));
  };

  const setQuickDate = (daysFromToday: number) => {
    const date = new Date();
    date.setDate(date.getDate() + daysFromToday);
    setDate(date);
  };

  const commitTime = (hourText: string, minuteText: string): boolean => {
    const hourValue = Number.parseInt(hourText, 10);
    const minuteValue = Number.parseInt(minuteText, 10);
    const maxHour = timeFormat === "24h" ? 23 : 12;
    const minHour = timeFormat === "24h" ? 0 : 1;
    if (
      !Number.isInteger(hourValue) ||
      hourValue < minHour ||
      hourValue > maxHour ||
      !Number.isInteger(minuteValue) ||
      minuteValue < 0 ||
      minuteValue > 59
    ) {
      return false;
    }

    const date =
      selectedDate ??
      new Date(
        visibleMonth.getFullYear(),
        visibleMonth.getMonth(),
        new Date().getDate()
      );
    const hour =
      timeFormat === "24h"
        ? hourValue
        : (hourValue % 12) + (date.getHours() >= 12 ? 12 : 0);
    const nextDate = new Date(date);
    nextDate.setHours(hour, minuteValue, 0, 0);
    onChange(toLocalValue(nextDate));
    return true;
  };

  const changeMeridiem = () => {
    if (!selectedDate) return;
    const nextDate = new Date(selectedDate);
    nextDate.setHours((selectedDate.getHours() + 12) % 24);
    onChange(toLocalValue(nextDate));
  };

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap gap-1.5">
        {[
          { label: "Today", days: 0 },
          { label: "Tomorrow", days: 1 },
          { label: "Next Week", days: 7 },
        ].map((option) => (
          <button
            key={option.label}
            type="button"
            onClick={() => setQuickDate(option.days)}
            className="tactile-press rounded-full border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 text-[11px] font-medium text-zinc-600 hover:accent-soft-bg hover:accent-text dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300"
          >
            {option.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => onChange("")}
          className="tactile-press rounded-full border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 text-[11px] font-medium text-zinc-600 hover:accent-soft-bg hover:accent-text dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300"
        >
          No Due Date
        </button>
      </div>

      <div className="rounded-2xl border border-zinc-200/80 bg-white/70 p-3 dark:border-zinc-700/80 dark:bg-zinc-950/40">
        <div className="mb-2 flex items-center justify-between">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() =>
              setVisibleMonth(
                (month) =>
                  new Date(month.getFullYear(), month.getMonth() - 1, 1)
              )
            }
            className="tactile-press flex h-8 w-8 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">
            {visibleMonth.toLocaleDateString([], {
              month: "long",
              year: "numeric",
            })}
          </span>
          <button
            type="button"
            aria-label="Next month"
            onClick={() =>
              setVisibleMonth(
                (month) =>
                  new Date(month.getFullYear(), month.getMonth() + 1, 1)
              )
            }
            className="tactile-press flex h-8 w-8 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center">
          {weekdays.map((day) => (
            <span
              key={day}
              className="py-1 text-[10px] font-medium text-zinc-400 dark:text-zinc-500"
            >
              {day}
            </span>
          ))}
          {days.map((date) => {
            const isSelected =
              selectedDate?.getFullYear() === date.getFullYear() &&
              selectedDate?.getMonth() === date.getMonth() &&
              selectedDate?.getDate() === date.getDate();
            const isCurrentMonth =
              date.getMonth() === visibleMonth.getMonth();
            const isToday =
              date.getFullYear() === new Date().getFullYear() &&
              date.getMonth() === new Date().getMonth() &&
              date.getDate() === new Date().getDate();
            return (
              <button
                key={`${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`}
                type="button"
                aria-label={date.toLocaleDateString([], {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                  year: "numeric",
                })}
                aria-pressed={isSelected}
                onClick={() => setDate(date)}
                className={`tactile-press mx-auto flex h-8 w-8 min-h-0 min-w-0 items-center justify-center rounded-xl text-xs font-medium ${
                  isSelected
                    ? "accent-bg text-white shadow-xs"
                    : isCurrentMonth
                      ? "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      : "text-zinc-300 hover:bg-zinc-100 dark:text-zinc-600 dark:hover:bg-zinc-800"
                } ${isToday && !isSelected ? "ring-1 accent-ring" : ""}`}
              >
                {date.getDate()}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-zinc-700 dark:text-zinc-200">
            Time
          </p>
          <p className="whitespace-nowrap text-[10px] text-zinc-400 dark:text-zinc-500">
            {selectedDate
              ? `Due at ${formatTime(selectedDate, timeFormat)}`
              : "Choose a date first"}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <input
            key={`hour-${selectedDate?.getHours() ?? "none"}-${timeFormat}`}
            aria-label="Hour"
            type="text"
            inputMode="numeric"
            maxLength={2}
            defaultValue={pad(
              timeFormat === "24h"
                ? selectedDate?.getHours() ?? 9
                : (selectedDate?.getHours() ?? 9) % 12 || 12
            )}
            disabled={!selectedDate}
            onBlur={(event) => {
              const valid = commitTime(
                event.currentTarget.value,
                pad(selectedDate?.getMinutes() ?? 0)
              );
              if (!valid) {
                event.currentTarget.value = pad(
                  timeFormat === "24h"
                    ? selectedDate?.getHours() ?? 9
                    : (selectedDate?.getHours() ?? 9) % 12 || 12
                );
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            className="h-9 w-12 rounded-xl border border-zinc-200 bg-white text-center text-sm font-semibold text-zinc-800 outline-none focus:accent-strong-border disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          <span className="text-sm font-semibold text-zinc-400">:</span>
          <input
            key={`minute-${selectedDate?.getHours() ?? "none"}-${selectedDate?.getMinutes() ?? "none"}`}
            aria-label="Minute"
            type="text"
            inputMode="numeric"
            maxLength={2}
            defaultValue={pad(selectedDate?.getMinutes() ?? 0)}
            disabled={!selectedDate}
            onBlur={(event) => {
              const valid = commitTime(
                pad(
                  timeFormat === "24h"
                    ? selectedDate?.getHours() ?? 9
                    : (selectedDate?.getHours() ?? 9) % 12 || 12
                ),
                event.currentTarget.value
              );
              if (!valid) {
                event.currentTarget.value = pad(
                  selectedDate?.getMinutes() ?? 0
                );
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            className="h-9 w-12 rounded-xl border border-zinc-200 bg-white text-center text-sm font-semibold text-zinc-800 outline-none focus:accent-strong-border disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          {timeFormat === "12h" && (
            <button
              type="button"
              disabled={!selectedDate}
              onClick={changeMeridiem}
              className="tactile-press h-9 rounded-xl border border-zinc-200 px-2 text-xs font-semibold text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200"
            >
              {selectedDate && selectedDate.getHours() >= 12 ? "PM" : "AM"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
