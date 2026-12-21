"use client";

import {
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import {
  ArrowDownWideNarrow,
  CalendarClock,
  Check,
  ChevronDown,
  FolderPlus,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { BottomSheet } from "@/components/BottomSheet";
import { triggerGlobalContextMenu } from "@/components/ContextMenu";
import {
  localDateTimeToIso,
  TaskDateTimePicker,
} from "@/components/TaskDateTimePicker";
import { useToast } from "@/components/ToastProvider";
import {
  CLASS_COLOR_PRESETS,
  MISC_CATEGORY,
  formatDueChip,
  getClassDisplay,
} from "@/lib/classUtils";
import { triggerHaptic } from "@/lib/haptics";
import { useSettingsPreferences } from "@/lib/settingsPreferences";
import { supabase, type ClassRecord, type TaskRecord } from "@/lib/supabase";

type FilterValue = "all" | "misc" | string;
type TaskSortMode = "soonest" | "latest" | "recent";
const TASK_SORT_STORAGE_KEY = "palory:tasks-sort";
const TASK_SORT_CHANGE_EVENT = "palory:tasks-sort-change";
const TASK_MOTION_DURATION = 220;

interface DataUpdatedDetail {
  table: "tasks" | "events";
  id: string;
  class_id?: string | null;
  completed?: boolean;
  deleted?: boolean;
  due_date?: string | null;
}

function getTaskSortSnapshot(): TaskSortMode {
  try {
    const saved = window.localStorage.getItem(TASK_SORT_STORAGE_KEY);
    return saved === "latest" || saved === "recent" ? saved : "soonest";
  } catch {
    return "soonest";
  }
}

function subscribeToTaskSort(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(TASK_SORT_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(TASK_SORT_CHANGE_EVENT, callback);
  };
}

export default function TasksPage() {
  const { showToast } = useToast();
  const { preferences } = useSettingsPreferences();

  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const sortMode = useSyncExternalStore(
    subscribeToTaskSort,
    getTaskSortSnapshot,
    () => "soonest"
  );
  const [removingTaskIds, setRemovingTaskIds] = useState<Set<string>>(
    () => new Set()
  );

  const [activeFilter, setActiveFilter] = useState<FilterValue>("all");
  const [showCompleted, setShowCompleted] = useState(true);
  const [recentlyToggledId, setRecentlyToggledId] = useState<string | null>(null);

  const [classPickerOpen, setClassPickerOpen] = useState(false);
  const [duePickerOpen, setDuePickerOpen] = useState(false);
  const classPickerRef = useRef<HTMLDivElement>(null);
  const duePickerRef = useRef<HTMLDivElement>(null);
  const duePickerPopupRef = useRef<HTMLDivElement>(null);
  const [duePickerPosition, setDuePickerPosition] = useState<{
    left: number;
    top: number;
    maxHeight: number;
  } | null>(null);
  const taskListRef = useRef<HTMLDivElement>(null);
  const previousTaskRectsRef = useRef(new Map<string, DOMRect>());

  const [newTitle, setNewTitle] = useState("");
  const [newClassId, setNewClassId] = useState<string>("misc");
  const [newDueDate, setNewDueDate] = useState("");
  const [submittingTask, setSubmittingTask] = useState(false);

  // Class create/edit bottom sheet state
  const [classSheetOpen, setClassSheetOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<ClassRecord | null>(null);
  const [classNameInput, setClassNameInput] = useState("");
  const [classColorInput, setClassColorInput] = useState<string>(
    CLASS_COLOR_PRESETS[0]
  );
  const [savingClass, setSavingClass] = useState(false);
  const [deletingClassId, setDeletingClassId] = useState<string | null>(null);

  const updateSortMode = (nextMode: TaskSortMode) => {
    try {
      window.localStorage.setItem(TASK_SORT_STORAGE_KEY, nextMode);
      window.dispatchEvent(new Event(TASK_SORT_CHANGE_EVENT));
    } catch {
      showToast("Could not save your task sort preference.", "error");
    }
  };

  useEffect(() => {
    if (!classPickerOpen && !duePickerOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        classPickerRef.current?.contains(target) ||
        duePickerRef.current?.contains(target)
      ) {
        return;
      }
      const activeElement = document.activeElement;
      if (
        activeElement instanceof HTMLElement &&
        (classPickerRef.current?.contains(activeElement) ||
          duePickerRef.current?.contains(activeElement))
      ) {
        activeElement.blur();
      }
      setClassPickerOpen(false);
      setDuePickerOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setClassPickerOpen(false);
        setDuePickerOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [classPickerOpen, duePickerOpen]);

  useLayoutEffect(() => {
    if (!duePickerOpen) return;

    const placePicker = () => {
      const trigger = duePickerRef.current?.querySelector("button");
      const picker = duePickerPopupRef.current;
      if (!trigger || !picker) return;

      const triggerBounds = trigger.getBoundingClientRect();
      const margin = 12;
      const popupWidth = picker.getBoundingClientRect().width;
      const pickerHeight = picker.scrollHeight;
      const aboveSpace = Math.max(0, triggerBounds.top - margin - 8);
      const belowSpace = Math.max(
        0,
        window.innerHeight - triggerBounds.bottom - margin - 8
      );
      const opensAbove =
        aboveSpace >= pickerHeight || aboveSpace >= belowSpace;
      const availableHeight = opensAbove ? aboveSpace : belowSpace;
      const maxHeight = Math.max(
        0,
        Math.min(window.innerHeight - margin * 2, availableHeight)
      );
      const height = Math.min(pickerHeight, maxHeight);
      const left = Math.max(
        margin,
        Math.min(
          triggerBounds.left + (triggerBounds.width - popupWidth) / 2,
          window.innerWidth - popupWidth - margin
        )
      );
      const top = opensAbove
        ? triggerBounds.top - 8 - height
        : triggerBounds.bottom + 8;

      setDuePickerPosition({ left, top, maxHeight });
    };

    const frameId = window.requestAnimationFrame(placePicker);
    window.addEventListener("resize", placePicker);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", placePicker);
    };
  }, [duePickerOpen]);

  useEffect(() => {
    let cancelled = false;

    async function fetchInitialData() {
      const [classesRes, tasksRes] = await Promise.all([
        supabase
          .from("classes")
          .select("*")
          .order("created_at", { ascending: true }),
        supabase
          .from("tasks")
          .select("*")
          .order("due_date", { ascending: true, nullsFirst: false })
          .order("created_at", { ascending: false }),
      ]);

      if (cancelled) return;

      if (classesRes.error) {
        showToast(
          `Could not load classes: ${classesRes.error.message}`,
          "error"
        );
      } else {
        setClasses((classesRes.data as ClassRecord[]) ?? []);
      }

      if (tasksRes.error) {
        showToast(`Could not load tasks: ${tasksRes.error.message}`, "error");
      } else {
        setTasks((tasksRes.data as TaskRecord[]) ?? []);
      }

      setLoading(false);
    }

    fetchInitialData();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  useEffect(() => {
    const handleDataUpdated = (event: Event) => {
      const { detail } = event as CustomEvent<DataUpdatedDetail>;
      if (detail.table !== "tasks") return;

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
    };

    window.addEventListener("palory:data-updated", handleDataUpdated);
    return () =>
      window.removeEventListener("palory:data-updated", handleDataUpdated);
  }, []);

  // Keep quick-add class aligned with the active class filter
  const handleSelectFilter = (nextFilter: FilterValue) => {
    triggerHaptic("pop");
    setActiveFilter(nextFilter);
    if (nextFilter === "all" || nextFilter === "misc") {
      setNewClassId("misc");
    } else {
      setNewClassId(nextFilter);
    }
  };

  const openCreateClassSheet = () => {
    triggerHaptic("light");
    setEditingClass(null);
    setClassNameInput("");
    setClassColorInput(
      CLASS_COLOR_PRESETS[classes.length % CLASS_COLOR_PRESETS.length]
    );
    setClassSheetOpen(true);
  };

  const openEditClassSheet = (cls: ClassRecord) => {
    triggerHaptic("light");
    setEditingClass(cls);
    setClassNameInput(cls.name);
    setClassColorInput(cls.color || CLASS_COLOR_PRESETS[0]);
    setClassSheetOpen(true);
  };

  const handleSaveClass = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = classNameInput.trim();
    if (!trimmed) {
      triggerHaptic("error");
      showToast("Enter a class name first.", "error");
      return;
    }

    setSavingClass(true);

    if (editingClass) {
      const { data, error } = await supabase
        .from("classes")
        .update({ name: trimmed, color: classColorInput })
        .eq("id", editingClass.id)
        .select()
        .single();

      setSavingClass(false);

      if (error) {
        showToast(`Failed to update class: ${error.message}`, "error");
        return;
      }

      const updated = data as ClassRecord;
      setClasses((prev) =>
        prev.map((c) => (c.id === updated.id ? updated : c))
      );
      setClassSheetOpen(false);
      showToast(`Updated "${updated.name}"`, "success");
    } else {
      const { data, error } = await supabase
        .from("classes")
        .insert({ name: trimmed, color: classColorInput })
        .select()
        .single();

      setSavingClass(false);

      if (error) {
        showToast(`Failed to create class: ${error.message}`, "error");
        return;
      }

      const created = data as ClassRecord;
      setClasses((prev) => [...prev, created]);
      setActiveFilter(created.id);
      setNewClassId(created.id);
      setClassSheetOpen(false);
      showToast(`Added "${created.name}"`, "success");
    }
  };

  const handleDeleteClass = async (cls: ClassRecord) => {
    setDeletingClassId(cls.id);
    const { error } = await supabase.from("classes").delete().eq("id", cls.id);
    setDeletingClassId(null);

    if (error) {
      showToast(`Failed to delete class: ${error.message}`, "error");
      return;
    }

    setClasses((prev) => prev.filter((c) => c.id !== cls.id));
    setTasks((prev) =>
      prev.map((t) => (t.class_id === cls.id ? { ...t, class_id: null } : t))
    );

    if (activeFilter === cls.id) {
      setActiveFilter("all");
      setNewClassId("misc");
    }
    if (editingClass?.id === cls.id) {
      setClassSheetOpen(false);
    }

    showToast(
      `Deleted "${cls.name}". Tasks moved to Miscellaneous.`,
      "info"
    );
  };

  const handleAddTask = async (e: FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title) {
      triggerHaptic("error");
      showToast("Type a task title to add it.", "error");
      return;
    }

    const dueIso = localDateTimeToIso(newDueDate);
    if (newDueDate && !dueIso) {
      triggerHaptic("error");
      showToast("Choose a valid due date and time.", "error");
      return;
    }

    setSubmittingTask(true);
    triggerHaptic("medium");

    const targetClassId = newClassId === "misc" ? null : newClassId;

    const { data, error } = await supabase
      .from("tasks")
      .insert({
        title,
        class_id: targetClassId,
        due_date: dueIso,
        completed: false,
      })
      .select()
      .single();

    setSubmittingTask(false);

    if (error) {
      showToast(`Could not add task: ${error.message}`, "error");
      return;
    }

    const created = data as TaskRecord;
    setTasks((prev) => [created, ...prev]);
    setNewTitle("");
    setNewDueDate("");
    setClassPickerOpen(false);
    setDuePickerOpen(false);
    showToast("Task added", "success");
  };

  const handleToggleTask = async (task: TaskRecord) => {
    const nextCompleted = !task.completed;
    triggerHaptic(nextCompleted ? "success" : "light");

    if (nextCompleted) {
      setRecentlyToggledId(task.id);
      window.setTimeout(() => {
        setRecentlyToggledId((cur) => (cur === task.id ? null : cur));
      }, 450);
    }

    // Optimistic update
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
      // Revert on failure
      setTasks((prev) =>
        prev.map((t) =>
          t.id === task.id ? { ...t, completed: task.completed } : t
        )
      );
      showToast(`Could not update task: ${error.message}`, "error");
    }
  };

  const handleDeleteTask = async (task: TaskRecord) => {
    triggerHaptic("heavy");
    const startedAt = performance.now();
    const motionDuration = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches
      ? 0
      : TASK_MOTION_DURATION;
    setRemovingTaskIds((prev) => new Set(prev).add(task.id));

    const { error } = await supabase.from("tasks").delete().eq("id", task.id);

    if (error) {
      setRemovingTaskIds((prev) => {
        const next = new Set(prev);
        next.delete(task.id);
        return next;
      });
      showToast(`Could not delete task: ${error.message}`, "error");
      return;
    }

    const remainingAnimationTime = Math.max(
      0,
      motionDuration - (performance.now() - startedAt)
    );
    if (remainingAnimationTime > 0) {
      await new Promise((resolve) =>
        window.setTimeout(resolve, remainingAnimationTime)
      );
    }
    setTasks((prev) => prev.filter((current) => current.id !== task.id));
    setRemovingTaskIds((prev) => {
      const next = new Set(prev);
      next.delete(task.id);
      return next;
    });
    showToast("Task removed", "info");
  };

  const countsByClass = useMemo(() => {
    const map: Record<string, number> = { all: 0, misc: 0 };
    for (const t of tasks) {
      if (!t.completed) {
        map.all += 1;
        if (!t.class_id) map.misc += 1;
        else map[t.class_id] = (map[t.class_id] ?? 0) + 1;
      }
    }
    return map;
  }, [tasks]);

  const sortedTasks = useMemo(() => {
    return [...tasks].sort((a, b) => {
      const aDue = a.due_date ? Date.parse(a.due_date) : Number.NaN;
      const bDue = b.due_date ? Date.parse(b.due_date) : Number.NaN;
      const aHasDue = Number.isFinite(aDue);
      const bHasDue = Number.isFinite(bDue);
      if (aHasDue !== bHasDue) return aHasDue ? -1 : 1;
      if (sortMode === "recent") {
        return Date.parse(b.created_at) - Date.parse(a.created_at);
      }
      if (aHasDue && bHasDue && aDue !== bDue) {
        return sortMode === "soonest" ? aDue - bDue : bDue - aDue;
      }
      return Date.parse(b.created_at) - Date.parse(a.created_at);
    });
  }, [tasks, sortMode]);

  const filteredTasks = useMemo(() => {
    if (activeFilter === "all") return sortedTasks;
    if (activeFilter === "misc") return sortedTasks.filter((t) => !t.class_id);
    return sortedTasks.filter((t) => t.class_id === activeFilter);
  }, [sortedTasks, activeFilter]);

  const pendingTasks = useMemo(
    () => filteredTasks.filter((t) => !t.completed),
    [filteredTasks]
  );

  const completedTasks = useMemo(
    () => filteredTasks.filter((t) => t.completed),
    [filteredTasks]
  );

  useLayoutEffect(() => {
    const container = taskListRef.current;
    if (!container) return;

    const nextRects = new Map<string, DOMRect>();
    container
      .querySelectorAll<HTMLElement>("[data-task-motion-id]")
      .forEach((element) => {
        const id = element.dataset.taskMotionId;
        if (!id) return;

        const nextRect = element.getBoundingClientRect();
        const previousRect = previousTaskRectsRef.current.get(id);
        if (
          previousRect &&
          !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ) {
          const deltaX = previousRect.left - nextRect.left;
          const deltaY = previousRect.top - nextRect.top;
          if (deltaX || deltaY) {
            element.animate(
              [
                { transform: `translate(${deltaX}px, ${deltaY}px)` },
                { transform: "translate(0, 0)" },
              ],
              {
                duration: TASK_MOTION_DURATION,
                easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              }
            );
          }
        }
        nextRects.set(id, nextRect);
      });
    previousTaskRectsRef.current = nextRects;
  }, [pendingTasks, completedTasks, showCompleted, removingTaskIds]);

  const activeFilterLabel = useMemo(() => {
    if (activeFilter === "all") return "All Classes";
    if (activeFilter === "misc") return MISC_CATEGORY.name;
    return classes.find((c) => c.id === activeFilter)?.name ?? "Class";
  }, [activeFilter, classes]);

  const sortLabel =
    sortMode === "soonest"
      ? "Soonest Due First"
      : sortMode === "latest"
        ? "Latest Due"
        : "Recently Added";
  const selectedClass = classes.find((cls) => cls.id === newClassId);
  const duePickerLabel = newDueDate
    ? new Date(newDueDate).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: preferences.timeFormat === "12h",
      })
    : "No due date";

  const cycleSortMode = () => {
    updateSortMode(
      sortMode === "soonest"
        ? "latest"
        : sortMode === "latest"
          ? "recent"
          : "soonest"
    );
  };
  return (
    <div className="space-y-6 pb-28">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Tasks
          </h1>
          <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
            {activeFilterLabel} · {pendingTasks.length} pending
            {completedTasks.length > 0
              ? ` · ${completedTasks.length} completed`
              : ""}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={cycleSortMode}
            aria-label={`Task sort order: ${sortLabel}. Change sort order.`}
            className="tactile-press inline-flex items-center gap-1.5 rounded-full border border-zinc-200/90 bg-white px-3 py-2 text-xs font-medium text-zinc-600 shadow-xs hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ArrowDownWideNarrow className="h-3.5 w-3.5 accent-text" />
            <span>{sortLabel}</span>
          </button>
          <button
            type="button"
            onClick={openCreateClassSheet}
            className="tactile-press inline-flex items-center gap-2 rounded-full border border-zinc-200/90 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 shadow-xs hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <FolderPlus className="h-3.5 w-3.5 accent-text" />
            <span>New Class</span>
          </button>
        </div>
      </div>

      {/* Task List */}
      {loading ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-zinc-200/70 bg-white/80 py-16 dark:border-zinc-800 dark:bg-zinc-900/50">
          <Loader2 className="h-6 w-6 animate-spin accent-text" />
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Loading your classes and tasks...
          </p>
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="animate-pop-in flex flex-col items-center justify-center rounded-3xl border border-dashed border-zinc-200 bg-white/70 px-6 py-14 text-center dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl accent-soft-bg accent-text accent-soft-bg accent-text">
            <Sparkles className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            No tasks in {activeFilterLabel}
          </h2>
          <p className="mt-1 max-w-sm text-sm text-zinc-500 dark:text-zinc-400">
            Use the quick-add dock below to drop in an assignment, or sync your
            Canvas feed from the Calendar tab.
          </p>
        </div>
      ) : (
        <div ref={taskListRef} className="space-y-6">
          {/* Pending tasks */}
          <div className="space-y-2.5">
            {pendingTasks.map((task) => {
              const clsDisplay = getClassDisplay(task.class_id, classes);
              const due = formatDueChip(task.due_date, preferences.timeFormat);
              const isBursting = recentlyToggledId === task.id;

              return (
                <div
                  key={task.id}
                  data-task-motion-id={task.id}
                  className={`task-list-item ${
                    removingTaskIds.has(task.id) ? "is-removing" : ""
                  }`}
                >
                  <div className="task-list-item-content">
                    <div
                      data-task-id={task.id}
                      data-class-id={task.class_id ?? ""}
                      data-task-title={task.title}
                      data-task-completed={String(task.completed)}
                      data-task-due-date={task.due_date ?? ""}
                      className="tactile-card group flex items-center gap-3.5 rounded-2xl border border-zinc-200/80 bg-white px-4 py-3.5 shadow-2xs hover:border-zinc-300 hover:shadow-sm dark:border-zinc-800/90 dark:bg-zinc-900/80 dark:hover:border-zinc-700"
                    >
                    <button
                      type="button"
                      onClick={() => handleToggleTask(task)}
                      aria-label={`Mark "${task.title}" complete`}
                      className="tactile-press relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors hover:scale-105"
                      style={{ borderColor: clsDisplay.color }}
                    >
                      {isBursting && (
                        <span
                          className="animate-ripple-burst pointer-events-none absolute inset-0 rounded-full"
                          style={{ backgroundColor: clsDisplay.color }}
                        />
                      )}
                      <span
                        className="h-2.5 w-2.5 rounded-full opacity-0 transition-opacity group-hover:opacity-25"
                        style={{ backgroundColor: clsDisplay.color }}
                      />
                    </button>

                    <div className="min-w-0 flex-1">
                      <p className="whitespace-normal break-words text-sm leading-snug font-medium text-zinc-900 dark:text-zinc-100">
                        {task.title}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                          <span
                            className="h-2 w-2 rounded-full transition-colors duration-200"
                            style={{ backgroundColor: clsDisplay.color }}
                          />
                          {clsDisplay.name}
                        </span>

                        {task.due_date && (
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              due.isOverdue
                                ? "bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-300"
                                : due.isToday
                                  ? "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                                  : "bg-zinc-100 text-zinc-500 dark:bg-zinc-800/80 dark:text-zinc-400"
                            }`}
                          >
                            <CalendarClock className="h-3 w-3" />
                            {due.label}
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(event) =>
                        triggerGlobalContextMenu(event.currentTarget)
                      }
                      aria-label={`Change category for task "${task.title}"`}
                      title="Move to class or category"
                      className="tactile-press inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteTask(task)}
                      aria-label={`Delete "${task.title}"`}
                      className="tactile-press inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-zinc-400 opacity-70 transition-all hover:bg-rose-50 hover:text-rose-600 hover:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Completed tasks */}
          {completedTasks.length > 0 && (
            <div className="space-y-2.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  setShowCompleted((prev) => !prev);
                }}
                className="tactile-press inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-200"
              >
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform duration-200 ${
                    showCompleted ? "rotate-0" : "-rotate-90"
                  }`}
                />
                <span>Completed ({completedTasks.length})</span>
              </button>

              {showCompleted && (
                <div className="space-y-2">
                  {completedTasks.map((task) => {
                    const clsDisplay = getClassDisplay(task.class_id, classes);
                    const isBursting = recentlyToggledId === task.id;

                    return (
                      <div
                        key={task.id}
                        data-task-motion-id={task.id}
                        className={`task-list-item ${
                          removingTaskIds.has(task.id) ? "is-removing" : ""
                        }`}
                      >
                        <div className="task-list-item-content">
                          <div
                            data-task-id={task.id}
                            data-class-id={task.class_id ?? ""}
                            data-task-title={task.title}
                            data-task-completed={String(task.completed)}
                            data-task-due-date={task.due_date ?? ""}
                            className="group flex items-center gap-3.5 rounded-2xl border border-zinc-200/60 bg-zinc-50/70 px-4 py-3 transition-all dark:border-zinc-800/60 dark:bg-zinc-900/40"
                          >
                          <button
                            type="button"
                            onClick={() => handleToggleTask(task)}
                            aria-label={`Mark "${task.title}" incomplete`}
                            className="tactile-press relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white shadow-xs"
                            style={{ backgroundColor: clsDisplay.color }}
                          >
                            {isBursting && (
                              <span
                                className="animate-ripple-burst pointer-events-none absolute inset-0 rounded-full"
                                style={{ backgroundColor: clsDisplay.color }}
                              />
                            )}
                            <Check
                              className="animate-check-pop h-3.5 w-3.5"
                              strokeWidth={3}
                            />
                          </button>

                          <div className="min-w-0 flex-1">
                            <p className="whitespace-normal break-words text-sm leading-snug text-zinc-400 line-through dark:text-zinc-500">
                              {task.title}
                            </p>
                            <div className="mt-0.5 flex items-center gap-2 text-[11px] text-zinc-400 dark:text-zinc-500">
                              <span className="inline-flex items-center gap-1">
                                <span
                                  className="h-1.5 w-1.5 rounded-full opacity-70 transition-colors duration-200"
                                  style={{ backgroundColor: clsDisplay.color }}
                                />
                                {clsDisplay.name}
                              </span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={(event) =>
                              triggerGlobalContextMenu(event.currentTarget)
                            }
                            aria-label={`Change category for task "${task.title}"`}
                            title="Move to class or category"
                            className="tactile-press inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white"
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteTask(task)}
                            aria-label={`Delete "${task.title}"`}
                            className="tactile-press inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-zinc-400 opacity-70 transition-all hover:bg-rose-50 hover:text-rose-600 hover:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Bottom-Anchored Class Filter + Quick-Add Task Dock */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(82px+env(safe-area-inset-bottom))] z-40 px-3 sm:bottom-[calc(88px+env(safe-area-inset-bottom))]">
        <div className="pointer-events-auto mx-auto max-w-4xl space-y-2 rounded-3xl border border-zinc-200/85 bg-white/90 p-3 shadow-[0_10px_35px_-10px_rgba(0,0,0,0.16)] backdrop-blur-2xl dark:border-zinc-800/90 dark:bg-zinc-900/90 dark:shadow-[0_12px_38px_-10px_rgba(0,0,0,0.65)]">
          {/* Class Filter Strip */}
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => handleSelectFilter("all")}
              className={`tactile-press inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-all ${
                activeFilter === "all"
                  ? "bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900"
                  : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200/80 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
              }`}
            >
              <span>All</span>
              <span className="opacity-70">{countsByClass.all ?? 0}</span>
            </button>

            {classes.map((cls) => {
              const selected = activeFilter === cls.id;
              return (
                <div
                  key={cls.id}
                  className={`inline-flex shrink-0 items-center rounded-full transition-all ${
                    selected
                      ? "bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900"
                      : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200/80 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectFilter(cls.id)}
                    className="tactile-press inline-flex items-center gap-1.5 py-1.5 pr-1.5 pl-3 text-xs font-medium"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/20"
                      style={{ backgroundColor: cls.color }}
                    />
                    <span>{cls.name}</span>
                    <span className="opacity-65">
                      {countsByClass[cls.id] ?? 0}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditClassSheet(cls)}
                    aria-label={`Edit ${cls.name}`}
                    className="tactile-press mr-1 inline-flex h-5 w-5 items-center justify-center rounded-full opacity-60 transition hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15"
                  >
                    <Pencil className="h-2.5 w-2.5" />
                  </button>
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => handleSelectFilter("misc")}
              className={`tactile-press inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-all ${
                activeFilter === "misc"
                  ? "bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900"
                  : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200/80 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
              }`}
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: MISC_CATEGORY.color }}
              />
              <span>{MISC_CATEGORY.name}</span>
              <span className="opacity-70">{countsByClass.misc ?? 0}</span>
            </button>

            <button
              type="button"
              onClick={openCreateClassSheet}
              className="tactile-press inline-flex shrink-0 items-center gap-1 rounded-full border border-dashed border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-600 hover:accent-border hover:accent-text dark:border-zinc-700 dark:text-zinc-400 hover:accent-strong-border hover:accent-text"
            >
              <Plus className="h-3 w-3" />
              <span>Class</span>
            </button>
          </div>

          {/* Quick-Add Task Form */}
          <form
            onSubmit={handleAddTask}
            className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
          >
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Add an assignment or to-do..."
              className="min-w-[160px] flex-1 rounded-2xl border border-zinc-200 bg-white dark:bg-zinc-900 px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:accent-strong-border focus:bg-white dark:focus:bg-zinc-800 focus:outline-none dark:border-zinc-700"
            />

            <div ref={classPickerRef} className="relative z-50 shrink-0">
              <button
                type="button"
                aria-label="Task class"
                aria-haspopup="listbox"
                aria-expanded={classPickerOpen}
                onClick={() => {
                  triggerHaptic("selection");
                  setDuePickerOpen(false);
                  setClassPickerOpen((open) => !open);
                }}
                className="tactile-press inline-flex h-10 max-w-[160px] items-center gap-2 rounded-full border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 shadow-2xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      selectedClass?.color || MISC_CATEGORY.color,
                  }}
                />
                <span className="truncate">
                  {selectedClass?.name ?? MISC_CATEGORY.name}
                </span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              </button>

              {classPickerOpen && (
                <div className="animate-picker-pop absolute right-0 bottom-full mb-2 max-h-[min(60dvh,22rem)] w-64 overflow-y-auto rounded-2xl border border-zinc-200/80 bg-white/95 p-1.5 shadow-[0_16px_45px_-12px_rgba(0,0,0,0.28)] backdrop-blur-2xl dark:border-zinc-700/80 dark:bg-zinc-900/95">
                  <div
                    role="listbox"
                    aria-label="Choose a class"
                    className="space-y-0.5"
                  >
                    <button
                      type="button"
                      role="option"
                      aria-selected={newClassId === "misc"}
                      onClick={() => {
                        setNewClassId("misc");
                        setClassPickerOpen(false);
                      }}
                      className="tactile-press flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: MISC_CATEGORY.color }}
                      />
                      <span className="flex-1">{MISC_CATEGORY.name}</span>
                      {newClassId === "misc" && (
                        <Check className="h-4 w-4 accent-text" />
                      )}
                    </button>
                    {classes.map((cls) => (
                      <button
                        key={cls.id}
                        type="button"
                        role="option"
                        aria-selected={newClassId === cls.id}
                        onClick={() => {
                          setNewClassId(cls.id);
                          setClassPickerOpen(false);
                        }}
                        className="tactile-press flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{
                            backgroundColor: cls.color || "#6366f1",
                          }}
                        />
                        <span className="flex-1 truncate">{cls.name}</span>
                        {newClassId === cls.id && (
                          <Check className="h-4 w-4 accent-text" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div ref={duePickerRef} className="relative z-50 shrink-0">
              <button
                type="button"
                aria-label={`Due date and time: ${duePickerLabel}`}
                aria-haspopup="dialog"
                aria-expanded={duePickerOpen}
                onClick={() => {
                  triggerHaptic("selection");
                  setDuePickerPosition(null);
                  setClassPickerOpen(false);
                  setDuePickerOpen((open) => !open);
                }}
                className="tactile-press inline-flex h-10 max-w-[180px] items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-600 shadow-2xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              >
                <CalendarClock className="h-3.5 w-3.5 shrink-0 accent-text" />
                <span className="truncate">{duePickerLabel}</span>
              </button>

              {duePickerOpen && (
                <div
                  ref={duePickerPopupRef}
                  role="dialog"
                  aria-label="Choose due date and time"
                  className="context-menu-scroll animate-picker-pop fixed z-[60] w-[320px] max-w-[calc(100vw-24px)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-3xl border border-zinc-200/85 bg-white/95 p-4 shadow-[0_18px_50px_-14px_rgba(0,0,0,0.3)] backdrop-blur-2xl sm:w-[340px] dark:border-zinc-700/85 dark:bg-zinc-900/95"
                  style={{
                    left: duePickerPosition?.left ?? 12,
                    top: duePickerPosition?.top ?? 12,
                    maxHeight:
                      duePickerPosition?.maxHeight ?? "calc(100dvh - 24px)",
                  }}
                >
                  <div className="mb-3 flex items-center justify-between">
                    <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Due date &amp; time
                    </p>
                    <button
                      type="button"
                      onClick={() => setDuePickerOpen(false)}
                      className="tactile-press rounded-full px-2.5 py-1 text-[11px] font-medium text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                    >
                      Done
                    </button>
                  </div>
                  <TaskDateTimePicker
                    value={newDueDate}
                    onChange={setNewDueDate}
                    timeFormat={preferences.timeFormat}
                    weekStartsOn={preferences.weekStartsOn}
                  />
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={submittingTask}
              className="tactile-press inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-2xl accent-bg px-4 text-xs font-semibold text-white shadow-sm accent-shadow hover:accent-hover-bg disabled:opacity-60"
            >
              {submittingTask ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              <span>Add</span>
            </button>
          </form>
        </div>
      </div>

      {/* Create / Edit Class Bottom Sheet */}
      <BottomSheet
        open={classSheetOpen}
        onClose={() => setClassSheetOpen(false)}
        title={editingClass ? `Edit ${editingClass.name}` : "Create New Class"}
        subtitle="Pick a name and color badge to organize tasks and calendar items."
      >
        <form onSubmit={handleSaveClass} className="space-y-5">
          <div className="space-y-1.5">
            <label
              htmlFor="class-name"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Class Name
            </label>
            <input
              id="class-name"
              type="text"
              value={classNameInput}
              onChange={(e) => setClassNameInput(e.target.value)}
              placeholder="e.g., CS 101, Organic Chemistry, Calculus II"
              autoFocus
              className="w-full rounded-2xl border border-zinc-200 bg-white dark:bg-zinc-900 px-4 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:accent-strong-border focus:bg-white dark:focus:bg-zinc-800 focus:outline-none dark:border-zinc-700"
            />
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Class Color
              </span>
              <span className="font-mono text-xs text-zinc-500">
                {classColorInput.toUpperCase()}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {CLASS_COLOR_PRESETS.map((hex) => {
                const selected =
                  classColorInput.toLowerCase() === hex.toLowerCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      setClassColorInput(hex);
                    }}
                    aria-label={`Select color ${hex}`}
                    className={`tactile-press flex h-9 w-9 items-center justify-center rounded-full transition-transform ${
                      selected
                        ? "scale-110 ring-2 ring-zinc-900 ring-offset-2 dark:ring-zinc-100 dark:ring-offset-zinc-950"
                        : "hover:scale-105"
                    }`}
                    style={{ backgroundColor: hex }}
                  >
                    {selected && (
                      <Check className="h-4 w-4 text-white" strokeWidth={3} />
                    )}
                  </button>
                );
              })}

              <label
                className="tactile-press relative flex h-9 cursor-pointer items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                title="Choose any custom color"
              >
                <span
                  className="h-4 w-4 rounded-full border border-black/10"
                  style={{ backgroundColor: classColorInput }}
                />
                <span>Custom</span>
                <input
                  type="color"
                  value={classColorInput}
                  onChange={(e) => {
                    triggerHaptic("selection");
                    setClassColorInput(e.target.value);
                  }}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-2">
            {editingClass ? (
              <button
                type="button"
                disabled={deletingClassId === editingClass.id}
                onClick={() => handleDeleteClass(editingClass)}
                className="tactile-press inline-flex items-center gap-1.5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-600 hover:bg-rose-100 disabled:opacity-60 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-400"
              >
                {deletingClassId === editingClass.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>Delete Class</span>
              </button>
            ) : (
              <div />
            )}

            <button
              type="submit"
              disabled={savingClass}
              className="tactile-press inline-flex items-center gap-2 rounded-2xl accent-bg px-5 py-2.5 text-sm font-semibold text-white shadow-sm accent-shadow hover:accent-hover-bg disabled:opacity-60"
            >
              {savingClass && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{editingClass ? "Save Changes" : "Create Class"}</span>
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}
