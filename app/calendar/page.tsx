"use client";

import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Link2,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { BottomSheet } from "@/components/BottomSheet";
import { triggerGlobalContextMenu } from "@/components/ContextMenu";
import { useToast } from "@/components/ToastProvider";
import {
  MISC_CATEGORY,
  getClassDisplay,
  toLocalDateKey,
} from "@/lib/classUtils";
import { formatTime } from "@/lib/dateTime";
import { triggerHaptic } from "@/lib/haptics";
import { useSettingsPreferences } from "@/lib/settingsPreferences";
import { getAuthenticatedApiHeaders } from "@/lib/authenticatedApi";
import {
  supabase,
  type ClassRecord,
  type EventRecord,
  type TaskRecord,
} from "@/lib/supabase";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const CANVAS_URL_STORAGE_KEY = "palory:canvas-ics-url";

interface CalendarCell {
  date: Date;
  dateKey: string;
  inCurrentMonth: boolean;
}

interface DataUpdatedDetail {
  table: "tasks" | "events";
  id: string;
  class_id?: string | null;
  completed?: boolean;
  deleted?: boolean;
  due_date?: string | null;
}

type CategoryPillStyle = CSSProperties & { "--category-color": string };

function buildMonthGrid(
  year: number,
  month: number,
  weekStartsOn: "sunday" | "monday"
): CalendarCell[] {
  const firstDay = new Date(year, month, 1);
  const startOffset =
    (firstDay.getDay() - (weekStartsOn === "monday" ? 1 : 0) + 7) % 7;
  const gridStart = new Date(year, month, 1 - startOffset);

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    cells.push({
      date: d,
      dateKey: toLocalDateKey(d),
      inCurrentMonth: d.getMonth() === month,
    });
  }
  return cells;
}

function getCategoryPillStyle(color: string): CategoryPillStyle {
  return { "--category-color": color };
}

export default function CalendarPage() {
  const { showToast } = useToast();
  const { preferences } = useSettingsPreferences();

  const [todayKey, setTodayKey] = useState("");
  const [viewMonth, setViewMonth] = useState<Date | null>(null);
  const [selectedDateKey, setSelectedDateKey] = useState("");

  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Sync Canvas bottom sheet state
  const [canvasSheetOpen, setCanvasSheetOpen] = useState(false);
  const [canvasUrl, setCanvasUrl] = useState("");
  const [canvasDefaultClassId, setCanvasDefaultClassId] = useState("misc");
  const [syncingCanvas, setSyncingCanvas] = useState(false);

  useEffect(() => {
    const now = new Date();
    const currentDateKey = toLocalDateKey(now);
    startTransition(() => {
      setTodayKey(currentDateKey);
      setSelectedDateKey(currentDateKey);
      setViewMonth(new Date(now.getFullYear(), now.getMonth(), 1));
    });
  }, []);

  const refreshData = useCallback(async () => {
    const [classesRes, eventsRes, tasksRes] = await Promise.all([
      supabase
        .from("classes")
        .select("*")
        .order("created_at", { ascending: true }),
      supabase
        .from("events")
        .select("*")
        .order("start_time", { ascending: true }),
      supabase
        .from("tasks")
        .select("*")
        .order("due_date", { ascending: true, nullsFirst: false }),
    ]);

    if (classesRes.error) {
      showToast(`Could not load classes: ${classesRes.error.message}`, "error");
    } else {
      setClasses((classesRes.data as ClassRecord[]) ?? []);
    }

    if (eventsRes.error) {
      showToast(`Could not load events: ${eventsRes.error.message}`, "error");
    } else {
      setEvents((eventsRes.data as EventRecord[]) ?? []);
    }

    if (tasksRes.error) {
      showToast(`Could not load tasks: ${tasksRes.error.message}`, "error");
    } else {
      setTasks((tasksRes.data as TaskRecord[]) ?? []);
    }
  }, [showToast]);

  useEffect(() => {
    const handleDataUpdated = (event: Event) => {
      const { detail } = event as CustomEvent<DataUpdatedDetail>;
      if (detail.table === "tasks") {
        setTasks((prev) =>
          detail.deleted
            ? prev.filter((task) => task.id !== detail.id)
            : prev.map((task) => ({
                ...task,
                ...(task.id === detail.id && detail.class_id !== undefined
                  ? { class_id: detail.class_id }
                  : {}),
                ...(task.id === detail.id && detail.completed !== undefined
                  ? { completed: detail.completed }
                  : {}),
                ...(task.id === detail.id && detail.due_date !== undefined
                  ? { due_date: detail.due_date }
                  : {}),
              }))
        );
      } else {
        setEvents((prev) =>
          detail.deleted
            ? prev.filter((calendarEvent) => calendarEvent.id !== detail.id)
            : prev.map((calendarEvent) =>
                calendarEvent.id === detail.id &&
                detail.class_id !== undefined
                  ? { ...calendarEvent, class_id: detail.class_id }
                  : calendarEvent
              )
        );
      }
    };

    window.addEventListener("palory:data-updated", handleDataUpdated);
    return () =>
      window.removeEventListener("palory:data-updated", handleDataUpdated);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function fetchInitial() {
      await refreshData();
      if (!cancelled) {
        setLoading(false);
      }
    }

    fetchInitial();
    return () => {
      cancelled = true;
    };
  }, [refreshData]);

  const monthCells = useMemo(
    () =>
      viewMonth
        ? buildMonthGrid(
            viewMonth.getFullYear(),
            viewMonth.getMonth(),
            preferences.weekStartsOn
          )
        : [],
    [viewMonth, preferences.weekStartsOn]
  );
  const weekdays =
    preferences.weekStartsOn === "monday"
      ? [...WEEKDAYS.slice(1), WEEKDAYS[0]]
      : WEEKDAYS;

  const itemsByDay = useMemo(() => {
    const map = new Map<
      string,
      { events: EventRecord[]; tasks: TaskRecord[] }
    >();

    const ensure = (key: string) => {
      let entry = map.get(key);
      if (!entry) {
        entry = { events: [], tasks: [] };
        map.set(key, entry);
      }
      return entry;
    };

    for (const ev of events) {
      if (!ev.start_time) continue;
      const key = toLocalDateKey(ev.start_time);
      ensure(key).events.push(ev);
    }

    for (const task of tasks) {
      if (!task.due_date) continue;
      const key = toLocalDateKey(task.due_date);
      ensure(key).tasks.push(task);
    }

    return map;
  }, [events, tasks]);

  const upcomingAgendaDays = useMemo(
    () =>
      [...itemsByDay.entries()]
        .filter(([dateKey]) => !todayKey || dateKey >= todayKey)
        .sort(([dateA], [dateB]) => dateA.localeCompare(dateB)),
    [itemsByDay, todayKey]
  );

  const selectedDayItems = useMemo(() => {
    return itemsByDay.get(selectedDateKey) ?? { events: [], tasks: [] };
  }, [itemsByDay, selectedDateKey]);

  const selectedDateLabel = useMemo(() => {
    if (!selectedDateKey) return "Select a date";
    const [y, m, d] = selectedDateKey.split("-").map(Number);
    const date = new Date(y, (m || 1) - 1, d || 1);
    return date.toLocaleDateString([], {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
  }, [selectedDateKey]);

  const shiftMonth = (delta: number) => {
    triggerHaptic("pop");
    setViewMonth(
      (prev) =>
        prev ? new Date(prev.getFullYear(), prev.getMonth() + delta, 1) : prev
    );
  };

  const jumpToToday = () => {
    triggerHaptic("pop");
    const now = new Date();
    setViewMonth(new Date(now.getFullYear(), now.getMonth(), 1));
    setSelectedDateKey(toLocalDateKey(now));
  };

  const handleDeleteEvent = async (ev: EventRecord) => {
    triggerHaptic("heavy");
    const previous = events;
    setEvents((prev) => prev.filter((item) => item.id !== ev.id));

    const { error } = await supabase.from("events").delete().eq("id", ev.id);
    if (error) {
      setEvents(previous);
      showToast(`Could not remove event: ${error.message}`, "error");
      return;
    }
    showToast("Event removed", "info");
  };

  const handleToggleTask = async (task: TaskRecord) => {
    const nextCompleted = !task.completed;
    triggerHaptic(nextCompleted ? "success" : "light");

    setTasks((prev) =>
      prev.map((t) =>
        t.id === task.id ? { ...t, completed: nextCompleted } : t
      )
    );

    const { error } = await supabase
      .from("tasks")
      .update({ completed: nextCompleted })
      .eq("id", task.id);

    if (error) {
      setTasks((prev) =>
        prev.map((t) =>
          t.id === task.id ? { ...t, completed: task.completed } : t
        )
      );
      showToast(`Could not update task: ${error.message}`, "error");
    }
  };

  const handleCanvasSync = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = canvasUrl.trim();
    if (!trimmed) {
      triggerHaptic("error");
      showToast("Paste your Canvas .ics feed URL first.", "error");
      return;
    }

    setSyncingCanvas(true);
    triggerHaptic("medium");
    window.localStorage.setItem(CANVAS_URL_STORAGE_KEY, trimmed);

    try {
      const res = await fetch("/api/canvas-sync", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(await getAuthenticatedApiHeaders()),
        },
        body: JSON.stringify({
          url: trimmed,
          classId:
            canvasDefaultClassId === "misc" ? null : canvasDefaultClassId,
        }),
      });

      const payload = (await res.json().catch(() => null)) as {
        error?: string;
        syncedCount?: number;
        skippedCount?: number;
        totalParsed?: number;
      } | null;

      if (!res.ok) {
        showToast(payload?.error || "Canvas sync failed.", "error");
        setSyncingCanvas(false);
        return;
      }

      const synced = payload?.syncedCount ?? 0;
      const skipped = payload?.skippedCount ?? 0;

      await refreshData();
      setSyncingCanvas(false);
      setCanvasSheetOpen(false);

      if (synced > 0) {
        showToast(
          `Synced ${synced} assignment${synced === 1 ? "" : "s"} from Canvas!`,
          "success"
        );
      } else if (skipped > 0) {
        showToast(
          `Already up to date (${skipped} assignment${skipped === 1 ? "" : "s"} already synced).`,
          "info"
        );
      } else {
        showToast("No upcoming assignments found in that feed.", "info");
      }
    } catch (err) {
      setSyncingCanvas(false);
      const message =
        err instanceof Error ? err.message : "Network error during Canvas sync.";
      showToast(message, "error");
    }
  };

  const monthTitle =
    viewMonth?.toLocaleDateString([], {
      month: "long",
      year: "numeric",
    }) ?? "Loading calendar...";

  return (
    <div className="space-y-6 pb-24">
      {/* Top Month Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            {monthTitle}
          </h1>
          <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
            {events.length} event{events.length === 1 ? "" : "s"} ·{" "}
            {tasks.filter((t) => t.due_date && !t.completed).length} upcoming
            tasks
          </p>
        </div>

        <div className="flex items-center gap-1.5 rounded-full border border-zinc-200/80 bg-white p-1 shadow-2xs dark:border-zinc-800 dark:bg-zinc-900">
          <button
            type="button"
            disabled={!viewMonth}
            onClick={() => shiftMonth(-1)}
            aria-label="Previous month"
            className="tactile-press inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!todayKey}
            onClick={jumpToToday}
            className="tactile-press rounded-full px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Today
          </button>
          <button
            type="button"
            disabled={!viewMonth}
            onClick={() => shiftMonth(1)}
            aria-label="Next month"
            className="tactile-press inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Monthly Calendar Grid */}
      <div className="hidden rounded-3xl border border-zinc-200/85 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/80 md:block">
        <div className="grid grid-cols-7 border-b border-zinc-100 bg-zinc-50/70 dark:border-zinc-800/80 dark:bg-zinc-950/60">
          {weekdays.map((day) => (
            <div
              key={day}
              className="py-2.5 text-center text-[11px] font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400"
            >
              {day}
            </div>
          ))}
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-24 text-sm text-zinc-500">
            <Loader2 className="h-5 w-5 animate-spin accent-text" />
            <span>Loading calendar...</span>
          </div>
        ) : (
          <div className="grid grid-cols-7 auto-rows-[minmax(82px,auto)] sm:auto-rows-[minmax(110px,auto)]">
            {monthCells.map((cell) => {
              const bucket = itemsByDay.get(cell.dateKey);
              const dayEvents = bucket?.events ?? [];
              const dayTasks = bucket?.tasks ?? [];
              const isToday = cell.dateKey === todayKey;
              const isSelected = cell.dateKey === selectedDateKey;

              const combinedPreview = [
                ...dayEvents.map((ev) => ({
                  kind: "event" as const,
                  id: ev.id,
                  title: ev.title,
                  classId: ev.class_id,
                  dueDate: null,
                  completed: false,
                })),
                ...dayTasks.map((t) => ({
                  kind: "task" as const,
                  id: t.id,
                  title: t.title,
                  classId: t.class_id,
                  dueDate: t.due_date,
                  completed: t.completed,
                })),
              ];

              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    setSelectedDateKey(cell.dateKey);
                  }}
                  className={`tactile-press group relative flex flex-col items-stretch border-r border-b border-zinc-100 p-1.5 text-left transition-colors last:border-r-0 sm:p-2 dark:border-zinc-800/70 ${
                    isSelected
                      ? "accent-soft-bg ring-2 ring-inset accent-ring accent-soft-bg accent-ring"
                      : cell.inCurrentMonth
                        ? "hover:bg-zinc-50/90 dark:hover:bg-zinc-800/40"
                        : "bg-zinc-50/45 text-zinc-400 hover:bg-zinc-100/50 dark:bg-zinc-950/40 dark:text-zinc-600"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold transition-transform group-hover:scale-105 ${
                        isToday
                          ? "accent-bg text-white shadow-xs"
                          : cell.inCurrentMonth
                            ? "text-zinc-800 dark:text-zinc-200"
                            : "text-zinc-400 dark:text-zinc-600"
                      }`}
                    >
                      {cell.date.getDate()}
                    </span>

                  </div>

                  <div className="mt-1.5 flex min-w-0 flex-col gap-1.5 sm:hidden">
                    {combinedPreview.map((item) => {
                      const cls = getClassDisplay(item.classId, classes);
                      return (
                        <div
                          key={`${item.kind}-${item.id}`}
                          data-task-id={
                            item.kind === "task" ? item.id : undefined
                          }
                          data-event-id={
                            item.kind === "event" ? item.id : undefined
                          }
                          data-class-id={item.classId ?? ""}
                          data-task-due-date={
                            item.kind === "task" ? item.dueDate ?? "" : undefined
                          }
                          data-task-title={
                            item.kind === "task" ? item.title : undefined
                          }
                          data-task-completed={
                            item.kind === "task"
                              ? String(item.completed)
                              : undefined
                          }
                          className={`calendar-category-pill min-w-0 max-w-full whitespace-normal break-words rounded-md border px-1 py-0.5 text-[9px] leading-snug text-zinc-900 dark:text-zinc-100 ${
                            item.completed ? "line-through opacity-60" : ""
                          }`}
                          style={getCategoryPillStyle(cls.color)}
                        >
                          {item.title}
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-1.5 hidden min-w-0 flex-col gap-1.5 sm:flex">
                    {combinedPreview.map((item) => {
                      const cls = getClassDisplay(item.classId, classes);
                      return (
                        <div
                          key={`${item.kind}-${item.id}`}
                          data-task-id={
                            item.kind === "task" ? item.id : undefined
                          }
                          data-event-id={
                            item.kind === "event" ? item.id : undefined
                          }
                          data-class-id={item.classId ?? ""}
                          data-task-due-date={
                            item.kind === "task" ? item.dueDate ?? "" : undefined
                          }
                          data-task-title={
                            item.kind === "task" ? item.title : undefined
                          }
                          data-task-completed={
                            item.kind === "task"
                              ? String(item.completed)
                              : undefined
                          }
                          className={`calendar-category-pill min-w-0 whitespace-normal break-words rounded-xl border px-1.5 py-0.5 text-[11px] leading-snug font-medium text-zinc-900 dark:text-zinc-100 ${
                            item.completed ? "line-through opacity-60" : ""
                          }`}
                          style={getCategoryPillStyle(cls.color)}
                        >
                          <span className="whitespace-normal break-words leading-snug">
                            {item.title}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-4 md:hidden">
        <div className="rounded-2xl border accent-border accent-soft-bg px-4 py-3.5">
          <p className="text-sm leading-relaxed accent-text">
            Full month calendar grid is optimized for desktop — switch to a wider
            screen for the full grid view, or view your upcoming schedule below.
          </p>
        </div>

        <section
          aria-label="Mobile agenda"
          className="rounded-3xl border border-zinc-200/85 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/80"
        >
          <div className="mb-3">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
              Upcoming schedule
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Tap the menu on an item to change its class or due date.
            </p>
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-zinc-500">
              <Loader2 className="h-5 w-5 animate-spin accent-text" />
              <span>Loading your schedule...</span>
            </div>
          ) : upcomingAgendaDays.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-zinc-200 px-4 py-6 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              Nothing upcoming yet.
            </p>
          ) : (
            <div className="max-h-[65dvh] space-y-5 overflow-y-auto overscroll-contain pr-1">
              {upcomingAgendaDays.map(([dateKey, dayItems]) => {
                const [year, month, day] = dateKey.split("-").map(Number);
                const dateLabel =
                  dateKey === todayKey
                    ? "Today"
                    : new Date(year, month - 1, day).toLocaleDateString([], {
                        weekday: "long",
                        month: "long",
                        day: "numeric",
                      });

                return (
                  <section key={dateKey} aria-label={dateLabel}>
                    <h3 className="mb-2 border-b border-zinc-100 pb-1.5 text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:border-zinc-800 dark:text-zinc-400">
                      {dateLabel}
                    </h3>
                    <div className="space-y-2">
                      {dayItems.events.map((ev) => {
                        const cls = getClassDisplay(ev.class_id, classes);
                        return (
                          <div
                            key={ev.id}
                            data-event-id={ev.id}
                            data-class-id={ev.class_id ?? ""}
                            className="calendar-category-pill flex min-w-0 items-center gap-2 rounded-2xl border px-2 py-1.5 text-zinc-900 dark:text-zinc-100"
                            style={getCategoryPillStyle(cls.color)}
                          >
                            <div className="min-w-0 flex-1 px-1">
                              <p className="break-words text-sm font-medium">
                                {ev.title}
                              </p>
                              <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-zinc-600 dark:text-zinc-300">
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="h-3 w-3" />
                                  {formatTime(ev.start_time, preferences.timeFormat)}
                                </span>
                                <span>·</span>
                                <span>{cls.name}</span>
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={(event) =>
                                triggerGlobalContextMenu(event.currentTarget)
                              }
                              aria-label={`Change category for event "${ev.title}"`}
                              className="tactile-press inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                          </div>
                        );
                      })}

                      {dayItems.tasks.map((task) => {
                        const cls = getClassDisplay(task.class_id, classes);
                        return (
                          <div
                            key={task.id}
                            data-task-id={task.id}
                            data-class-id={task.class_id ?? ""}
                            data-task-due-date={task.due_date ?? ""}
                            data-task-title={task.title}
                            data-task-completed={String(task.completed)}
                            className={`calendar-category-pill flex min-w-0 items-center gap-2 rounded-2xl border px-2 py-1.5 text-zinc-900 dark:text-zinc-100 ${
                              task.completed ? "opacity-70" : ""
                            }`}
                            style={getCategoryPillStyle(cls.color)}
                          >
                            <button
                              type="button"
                              onClick={() => handleToggleTask(task)}
                              aria-label={`Toggle "${task.title}"`}
                              className="tactile-press inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                              style={{ color: cls.color }}
                            >
                              <span
                                className={`flex h-5 w-5 items-center justify-center rounded-full border-2 ${
                                  task.completed
                                    ? "border-current bg-current"
                                    : "border-current"
                                }`}
                              >
                                {task.completed && (
                                  <Check
                                    className="h-3 w-3 text-white"
                                    strokeWidth={3}
                                  />
                                )}
                              </span>
                            </button>
                            <div className="min-w-0 flex-1">
                              <p
                                className={`break-words text-sm font-medium ${
                                  task.completed
                                    ? "text-zinc-400 line-through dark:text-zinc-500"
                                    : ""
                                }`}
                              >
                                {task.title}
                              </p>
                              <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-300">
                                Due{" "}
                                {task.due_date
                                  ? formatTime(
                                      task.due_date,
                                      preferences.timeFormat
                                    )
                                  : ""}{" "}
                                · {cls.name}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={(event) =>
                                triggerGlobalContextMenu(event.currentTarget)
                              }
                              aria-label={`Change category or due date for task "${task.title}"`}
                              className="tactile-press inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Selected Day Agenda */}
      <section
        key={selectedDateKey}
        className="animate-pop-in hidden rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs md:block dark:border-zinc-800 dark:bg-zinc-900/75"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
              {selectedDateLabel}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {selectedDayItems.events.length} event
              {selectedDayItems.events.length === 1 ? "" : "s"} ·{" "}
              {selectedDayItems.tasks.length} task
              {selectedDayItems.tasks.length === 1 ? "" : "s"}
            </p>
          </div>

        </div>

        {selectedDayItems.events.length === 0 &&
        selectedDayItems.tasks.length === 0 ? (
          <p className="mt-4 rounded-2xl border border-dashed border-zinc-200 px-4 py-6 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            Nothing scheduled for this day yet.
          </p>
        ) : (
          <div className="mt-4 space-y-2.5">
            {selectedDayItems.events.map((ev, idx) => {
              const cls = getClassDisplay(ev.class_id, classes);
              return (
                <div
                  key={ev.id}
                  data-event-id={ev.id}
                  data-class-id={ev.class_id ?? ""}
                  className="calendar-category-pill animate-pop-in tactile-card group flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-zinc-900 dark:text-zinc-100"
                  style={{
                    ...getCategoryPillStyle(cls.color),
                    animationDelay: `${Math.min(idx * 35, 210)}ms`,
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {ev.title}
                      </p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {formatTime(ev.start_time, preferences.timeFormat)} –{" "}
                          {formatTime(ev.end_time, preferences.timeFormat)}
                        </span>
                        <span>·</span>
                        <span>{cls.name}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={(event) =>
                        triggerGlobalContextMenu(event.currentTarget)
                      }
                      aria-label={`Change category for event "${ev.title}"`}
                      title="Move to class or category"
                      className="tactile-press inline-flex h-11 w-11 items-center justify-center rounded-xl text-zinc-600 hover:bg-black/5 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-white"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteEvent(ev)}
                      aria-label={`Delete event "${ev.title}"`}
                      className="tactile-press inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-600 hover:bg-rose-50 hover:text-rose-600 dark:text-zinc-300 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}

            {selectedDayItems.tasks.map((task, idx) => {
              const cls = getClassDisplay(task.class_id, classes);
              return (
                <div
                  key={task.id}
                  data-task-id={task.id}
                  data-class-id={task.class_id ?? ""}
                  data-task-due-date={task.due_date ?? ""}
                  data-task-title={task.title}
                  data-task-completed={String(task.completed)}
                  style={{
                    ...getCategoryPillStyle(cls.color),
                    animationDelay: `${Math.min(idx * 35, 210)}ms`,
                  }}
                  className={`calendar-category-pill animate-pop-in tactile-card flex items-center gap-2 rounded-xl border px-2 py-1.5 text-zinc-900 dark:text-zinc-100 ${
                    task.completed ? "opacity-70" : ""
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleToggleTask(task)}
                    aria-label={`Toggle "${task.title}"`}
                    className="tactile-press flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors"
                    style={
                      task.completed
                        ? {
                            color: cls.color,
                          }
                        : { color: cls.color }
                    }
                  >
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-full border-2 ${
                        task.completed
                          ? "border-current bg-current"
                          : "border-current"
                      }`}
                    >
                      {task.completed && (
                        <Check
                          className="animate-check-pop h-3 w-3 text-white"
                          strokeWidth={3}
                        />
                      )}
                    </span>
                  </button>

                  <div className="min-w-0 flex-1">
                    <p
                      className={`truncate text-sm font-medium ${
                        task.completed
                          ? "text-zinc-400 line-through dark:text-zinc-500"
                          : "text-zinc-900 dark:text-zinc-100"
                      }`}
                    >
                      {task.title}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-300">
                      Due{" "}
                      {task.due_date
                        ? formatTime(task.due_date, preferences.timeFormat)
                        : ""}{" "}
                      ·{" "}
                      {cls.name}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(event) =>
                      triggerGlobalContextMenu(event.currentTarget)
                    }
                    aria-label={`Change category for task "${task.title}"`}
                    title="Move to class or category"
                    className="tactile-press inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-600 hover:bg-black/5 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-white"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Bottom-Anchored Action Bar (above BottomDock) */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(82px+env(safe-area-inset-bottom))] z-40 px-3 sm:bottom-[calc(88px+env(safe-area-inset-bottom))]">
        <div className="pointer-events-auto mx-auto flex max-w-md items-center justify-center gap-2.5 rounded-2xl border border-zinc-200/85 bg-white/90 p-2 shadow-[0_10px_35px_-10px_rgba(0,0,0,0.16)] backdrop-blur-2xl dark:border-zinc-800/90 dark:bg-zinc-900/90 dark:shadow-[0_12px_38px_-10px_rgba(0,0,0,0.65)]">
          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              if (!canvasUrl) {
                const saved = window.localStorage.getItem(
                  CANVAS_URL_STORAGE_KEY
                );
                if (saved) setCanvasUrl(saved);
              }
              setCanvasSheetOpen(true);
            }}
            className="tactile-press inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs font-semibold text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
          >
            <RefreshCw className="h-4 w-4 accent-text accent-text" />
            <span>Sync Canvas</span>
          </button>
        </div>
      </div>

      {/* Sync Canvas Bottom Sheet */}
      <BottomSheet
        open={canvasSheetOpen}
        onClose={() => setCanvasSheetOpen(false)}
        title="Sync Canvas Calendar"
        subtitle="Paste your Canvas Calendar Feed (.ics) URL to import assignment names and due dates."
      >
        <form onSubmit={handleCanvasSync} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="canvas-ics-url"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Canvas .ics Feed URL
            </label>
            <div className="relative">
              <Link2 className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400" />
              <input
                id="canvas-ics-url"
                type="text"
                inputMode="url"
                value={canvasUrl}
                onChange={(e) => setCanvasUrl(e.target.value)}
                placeholder="https://school.instructure.com/feeds/calendars/user_..."
                autoFocus
                className="w-full rounded-2xl border border-zinc-200 bg-white dark:bg-zinc-900 py-2.5 pr-4 pl-10 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:accent-strong-border focus:bg-white dark:focus:bg-zinc-800 focus:outline-none dark:border-zinc-700"
              />
            </div>
            <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              In Canvas, open <strong>Calendar → Calendar Feed</strong> at the
              bottom of the sidebar and copy the link.
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="canvas-default-class"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Fallback Class (if course tag isn&apos;t matched automatically)
            </label>
            <select
              id="canvas-default-class"
              value={canvasDefaultClassId}
              onChange={(e) => {
                triggerHaptic("selection");
                setCanvasDefaultClassId(e.target.value);
              }}
              className="w-full rounded-2xl border border-zinc-200 bg-white dark:bg-zinc-900 px-4 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:accent-strong-border focus:bg-white dark:focus:bg-zinc-800 focus:outline-none dark:border-zinc-700"
            >
              <option value="misc">{MISC_CATEGORY.name}</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={syncingCanvas}
              className="tactile-press inline-flex items-center gap-2 rounded-2xl accent-bg px-5 py-2.5 text-sm font-semibold text-white shadow-sm accent-shadow hover:accent-hover-bg disabled:opacity-60"
            >
              {syncingCanvas ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              <span>{syncingCanvas ? "Syncing Feed..." : "Sync Assignments"}</span>
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}
