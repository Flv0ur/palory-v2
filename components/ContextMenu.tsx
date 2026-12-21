"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CalendarDays,
  Check,
  CheckSquare,
  Clipboard,
  Copy,
  GraduationCap,
  RefreshCw,
  Trash2,
  Volume2,
  VolumeX,
  type LucideIcon,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  localDateTimeToIso,
  TaskDateTimePicker,
  toLocalDateTimeValue,
} from "@/components/TaskDateTimePicker";
import {
  TACTILE_SOUND_CHANGE_EVENT,
  isTactileSoundEnabled,
  setTactileSoundEnabled,
  triggerHaptic,
} from "@/lib/haptics";
import { supabase, type ClassRecord } from "@/lib/supabase";
import { useSettingsPreferences } from "@/lib/settingsPreferences";

interface ContextMenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  color?: string;
  selected?: boolean;
  keepOpen?: boolean;
}

type DataTable = "tasks" | "events";

interface DataUpdatedDetail {
  table: DataTable;
  id: string;
  class_id?: string | null;
  completed?: boolean;
  deleted?: boolean;
  due_date?: string | null;
}

interface TaskDueDateEditorState {
  taskId: string;
  taskTitle: string;
  previousDueDate: string | null;
}

interface MenuState {
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  items: ContextMenuItem[];
  title?: string;
  dateEditor?: TaskDueDateEditorState;
}

const DATA_UPDATED_EVENT = "palory:data-updated";

function dispatchDataUpdated(detail: DataUpdatedDetail) {
  window.dispatchEvent(new CustomEvent(DATA_UPDATED_EVENT, { detail }));
}

function TaskDueDateEditor({
  taskTitle,
  dueDate,
  timeFormat,
  weekStartsOn,
  onBack,
  onSave,
}: {
  taskTitle: string;
  dueDate: string | null;
  timeFormat: "12h" | "24h";
  weekStartsOn: "sunday" | "monday";
  onBack: () => void;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(() => toLocalDateTimeValue(dueDate));

  return (
    <div className="w-full space-y-3 p-1">
      <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
        {taskTitle}
      </p>
      <TaskDateTimePicker
        value={value}
        onChange={setValue}
        timeFormat={timeFormat}
        weekStartsOn={weekStartsOn}
      />
      <div className="flex items-center justify-between gap-2 whitespace-nowrap border-t border-zinc-100 pt-2 dark:border-zinc-800">
        <button
          type="button"
          onClick={onBack}
          className="tactile-press shrink-0 rounded-full px-3 py-2 text-xs font-medium text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
        >
          Back
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSave("")}
            className="tactile-press shrink-0 rounded-full px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
          >
            Clear Date
          </button>
          <button
            type="button"
            onClick={() => onSave(value)}
            className="tactile-press shrink-0 rounded-full accent-bg px-3.5 py-2 text-xs font-semibold text-white shadow-xs"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

export function triggerGlobalContextMenu(target: HTMLElement) {
  const bounds = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: bounds.left,
      clientY: bounds.bottom,
    })
  );
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return "Unexpected error.";
}

function subscribeSoundStore(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(TACTILE_SOUND_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(TACTILE_SOUND_CHANGE_EVENT, callback);
  };
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(textarea);
    return copied;
  }
}

export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { showToast } = useToast();
  const { preferences } = useSettingsPreferences();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const soundOn = useSyncExternalStore(
    subscribeSoundStore,
    isTactileSoundEnabled,
    () => false
  );
  const menuRef = useRef<HTMLDivElement>(null);
  const contextMenuRequestRef = useRef(0);

  const closeMenu = useCallback(() => setMenu(null), []);

  const saveTaskDueDate = useCallback(
    async (
      taskId: string,
      previousDueDate: string | null,
      nextLocalDueDate: string
    ) => {
      const nextDueDate = localDateTimeToIso(nextLocalDueDate);
      if (nextLocalDueDate && !nextDueDate) {
        showToast("Choose a valid due date and time.", "error");
        return;
      }
      if (nextDueDate === previousDueDate) {
        closeMenu();
        return;
      }

      closeMenu();
      dispatchDataUpdated({
        table: "tasks",
        id: taskId,
        due_date: nextDueDate,
      });

      try {
        const { error } = await supabase
          .from("tasks")
          .update({ due_date: nextDueDate })
          .eq("id", taskId);
        if (error) throw error;
        showToast(
          nextDueDate ? "Due date updated" : "Due date cleared",
          "success"
        );
      } catch (error) {
        dispatchDataUpdated({
          table: "tasks",
          id: taskId,
          due_date: previousDueDate,
        });
        showToast(
          `Could not update due date: ${getErrorMessage(error)}`,
          "error"
        );
      }
    },
    [closeMenu, showToast]
  );

  const moveToClass = useCallback(
    async (
      table: DataTable,
      id: string,
      previousClassId: string | null,
      nextClassId: string | null,
      className: string
    ) => {
      if (previousClassId === nextClassId) return;

      dispatchDataUpdated({ table, id, class_id: nextClassId });
      try {
        const result =
          table === "tasks"
            ? await supabase
                .from("tasks")
                .update({ class_id: nextClassId })
                .eq("id", id)
            : await supabase
                .from("events")
                .update({ class_id: nextClassId })
                .eq("id", id);
        if (result.error) throw result.error;
      } catch (error) {
        dispatchDataUpdated({ table, id, class_id: previousClassId });
        showToast(
          `Could not move item: ${getErrorMessage(error)}`,
          "error"
        );
        return;
      }

      showToast(`Moved to ${className}`, "success");
    },
    [showToast]
  );

  useLayoutEffect(() => {
    if (!menu) return;

    const menuWidth = menuRef.current?.offsetWidth ?? 224;
    const menuHeight = menuRef.current?.offsetHeight ?? 280;
    const margin = menu.dateEditor ? 12 : 8;
    const left = menu.dateEditor
      ? menu.anchorX - menuWidth / 2
      : menu.anchorX;
    const x = Math.max(
      margin,
      Math.min(left, window.innerWidth - menuWidth - margin)
    );
    const y = Math.max(
      margin,
      Math.min(menu.anchorY, window.innerHeight - menuHeight - margin)
    );

    if (x !== menu.x || y !== menu.y) {
      setMenu((current) => (current ? { ...current, x, y } : null));
    }
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      closeMenu();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    const handleViewportChange = () => closeMenu();

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
  }, [menu, closeMenu]);

  useEffect(() => {
    const handleContextMenu = async (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const requestId = ++contextMenuRequestRef.current;
      if (
        target?.closest(
          "input, textarea, [contenteditable='true'], [data-native-context-menu]"
        )
      ) {
        return;
      }

      event.preventDefault();
      setMenu(null);
      const taskCard = target?.closest<HTMLElement>("[data-task-id]") ?? null;
      const eventCard = target?.closest<HTMLElement>("[data-event-id]") ?? null;
      const card = taskCard ?? eventCard;
      const table: DataTable | null = taskCard
        ? "tasks"
        : eventCard
          ? "events"
          : null;
      const itemId =
        taskCard?.dataset.taskId ?? eventCard?.dataset.eventId ?? null;
      const currentClassId = card?.dataset.classId || null;
      const items: ContextMenuItem[] = [];

      if (table && itemId) {
        let classes: ClassRecord[] = [];
        try {
          const { data, error } = await supabase
            .from("classes")
            .select("id, name, color, created_at")
            .order("created_at", { ascending: true });
          if (error) throw error;
          classes = (data as ClassRecord[]) ?? [];
        } catch (error) {
          showToast(
            `Could not load classes: ${getErrorMessage(error)}`,
            "error"
          );
        }
        if (requestId !== contextMenuRequestRef.current) return;

        items.push({
          label: "Miscellaneous",
          color: "#64748b",
          selected: currentClassId === null,
          onSelect: () =>
            void moveToClass(table, itemId, currentClassId, null, "Miscellaneous"),
        });
        items.push(
          ...classes.map((cls) => ({
            label: cls.name,
            color: cls.color || "#6366f1",
            selected: currentClassId === cls.id,
            onSelect: () =>
              void moveToClass(table, itemId, currentClassId, cls.id, cls.name),
          }))
        );

        if (taskCard) {
          const taskTitle = taskCard.dataset.taskTitle ?? "Task";
          const wasCompleted = taskCard.dataset.taskCompleted === "true";
          const previousDueDate = taskCard.dataset.taskDueDate || null;
          items.push({
            label: "Edit Due Date & Time",
            icon: CalendarClock,
            separatorBefore: true,
            keepOpen: true,
            onSelect: () =>
              setMenu((current) =>
                current
                  ? {
                      ...current,
                      title: "Edit Due Date & Time",
                      dateEditor: {
                        taskId: itemId,
                        taskTitle,
                        previousDueDate,
                      },
                    }
                  : current
              ),
          });
          items.push(
            {
              label: wasCompleted ? "Mark incomplete" : "Mark complete",
              icon: CheckSquare,
              onSelect: () => {
                const completed = !wasCompleted;
                dispatchDataUpdated({
                  table: "tasks",
                  id: itemId,
                  completed,
                });
                void (async () => {
                  try {
                    const { error } = await supabase
                      .from("tasks")
                      .update({ completed })
                      .eq("id", itemId);
                    if (error) throw error;
                  } catch (error) {
                    dispatchDataUpdated({
                      table: "tasks",
                      id: itemId,
                      completed: wasCompleted,
                    });
                    showToast(
                      `Could not update task: ${getErrorMessage(error)}`,
                      "error"
                    );
                  }
                })();
              },
            },
            {
              label: "Copy task title",
              icon: Clipboard,
              onSelect: async () => {
                const copied = await copyText(taskTitle);
                showToast(
                  copied ? "Task title copied" : "Could not copy task title",
                  copied ? "success" : "error"
                );
              },
            },
            {
              label: "Delete task",
              icon: Trash2,
              danger: true,
              onSelect: () => {
                void (async () => {
                  try {
                    const { error } = await supabase
                      .from("tasks")
                      .delete()
                      .eq("id", itemId);
                    if (error) throw error;
                    dispatchDataUpdated({
                      table: "tasks",
                      id: itemId,
                      deleted: true,
                    });
                    showToast("Task removed", "info");
                  } catch (error) {
                    showToast(
                      `Could not delete task: ${getErrorMessage(error)}`,
                      "error"
                    );
                  }
                })();
              },
            }
          );
        }
      }

      const selection = window.getSelection()?.toString().trim();
      const globalItems: ContextMenuItem[] = [
        {
          label: "Back",
          icon: ArrowLeft,
          onSelect: () => router.back(),
          disabled: window.history.length <= 1,
          separatorBefore: items.length > 0,
        },
        {
          label: "Forward",
          icon: ArrowRight,
          onSelect: () => router.forward(),
        },
        {
          label: "Reload",
          icon: RefreshCw,
          onSelect: () => window.location.reload(),
          separatorBefore: true,
        },
        {
          label: selection ? "Copy selected text" : "Copy page link",
          icon: selection ? Clipboard : Copy,
          onSelect: async () => {
            const value = selection || window.location.href;
            const copied = await copyText(value);
            showToast(copied ? "Copied to clipboard" : "Could not copy", copied ? "success" : "error");
          },
        },
        {
          label: "Copy page link",
          icon: Copy,
          onSelect: async () => {
            const copied = await copyText(window.location.href);
            showToast(copied ? "Link copied" : "Could not copy link", copied ? "success" : "error");
          },
          separatorBefore: Boolean(selection),
        },
        {
          label: "Calendar",
          icon: CalendarDays,
          onSelect: () => router.push("/calendar"),
          separatorBefore: true,
        },
        {
          label: "Tasks",
          icon: CheckSquare,
          onSelect: () => router.push("/tasks"),
        },
        {
          label: "Study",
          icon: GraduationCap,
          onSelect: () => router.push("/study"),
        },
        {
          label: soundOn ? "Disable tactile audio" : "Enable tactile audio",
          icon: soundOn ? VolumeX : Volume2,
          onSelect: () => {
            const next = !soundOn;
            setTactileSoundEnabled(next);
            triggerHaptic(next ? "success" : "light");
          },
          separatorBefore: true,
        },
      ];
      triggerHaptic("selection");
      setMenu({
        x: event.clientX,
        y: event.clientY,
        anchorX: event.clientX,
        anchorY: event.clientY,
        items: [...items, ...globalItems],
        title: table && itemId ? "Move to Class / Category" : pathname,
      });
    };

    document.addEventListener("contextmenu", handleContextMenu);
    return () => document.removeEventListener("contextmenu", handleContextMenu);
  }, [moveToClass, pathname, router, showToast, soundOn]);

  const selectItem = (item: ContextMenuItem) => {
    if (item.disabled) return;
    triggerHaptic("light");
    if (!item.keepOpen) closeMenu();
    item.onSelect();
  };

  return (
    <>
      {children}
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            role={menu.dateEditor ? "dialog" : "menu"}
            aria-label={
              menu.dateEditor ? "Edit task due date and time" : "Context menu"
            }
            className={`context-menu-scroll animate-pop-in fixed z-[9999] max-h-[calc(100dvh-24px)] overflow-x-hidden overflow-y-auto rounded-2xl border border-zinc-200/90 bg-white/95 p-1.5 shadow-[0_18px_55px_-12px_rgba(24,24,27,0.35)] backdrop-blur-2xl dark:border-zinc-700/80 dark:bg-zinc-900/95 dark:shadow-[0_18px_55px_-12px_rgba(0,0,0,0.75)] ${
              menu.dateEditor
                ? "w-[320px] max-w-[calc(100vw-24px)] sm:w-[340px]"
                : "w-[min(14rem,calc(100vw-1rem))]"
            }`}
            style={{ left: menu.x, top: menu.y }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            {menu.title && (
              <div className="truncate px-3 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-400 dark:text-zinc-500">
                {menu.title}
              </div>
            )}
            {menu.dateEditor ? (
              <TaskDueDateEditor
                taskTitle={menu.dateEditor.taskTitle}
                dueDate={menu.dateEditor.previousDueDate}
                timeFormat={preferences.timeFormat}
                weekStartsOn={preferences.weekStartsOn}
                onBack={() =>
                  setMenu((current) =>
                    current
                      ? {
                          ...current,
                          title: "Move to Class / Category",
                          dateEditor: undefined,
                        }
                      : current
                  )
                }
                onSave={(value) => {
                  const editor = menu.dateEditor;
                  if (!editor) return;
                  void saveTaskDueDate(
                    editor.taskId,
                    editor.previousDueDate,
                    value
                  );
                }}
              />
            ) : (
              menu.items.map((item, index) => {
                const Icon = item.icon;
                return (
                  <div key={`${item.label}-${index}`}>
                    {item.separatorBefore && (
                      <div className="my-1 h-px bg-zinc-100 dark:bg-zinc-800" />
                    )}
                    <button
                      type="button"
                      role={item.selected ? "menuitemradio" : "menuitem"}
                      aria-checked={item.selected}
                      disabled={item.disabled}
                      onClick={() => selectItem(item)}
                      className={`tactile-press flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 ${
                        item.danger
                          ? "text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                          : "text-zinc-700 hover:accent-soft-bg hover:accent-text dark:text-zinc-200 hover:accent-soft-bg hover:accent-text"
                      }`}
                    >
                      {item.color && (
                        <span
                          aria-hidden="true"
                          className="h-3 w-3 shrink-0 rounded-full border border-black/10 dark:border-white/15"
                          style={{ backgroundColor: item.color }}
                        />
                      )}
                      {Icon && (
                        <Icon className="h-4 w-4 shrink-0" strokeWidth={1.9} />
                      )}
                      <span className="truncate">{item.label}</span>
                      {item.selected && (
                        <Check className="ml-auto h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>,
          document.body
        )}
    </>
  );
}
