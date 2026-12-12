"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
  CalendarDays,
  CheckSquare,
  Clipboard,
  Copy,
  GraduationCap,
  RefreshCw,
  Volume2,
  VolumeX,
  type LucideIcon,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  isTactileSoundEnabled,
  setTactileSoundEnabled,
  triggerHaptic,
} from "@/lib/haptics";

export interface ContextMenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
}

interface MenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
  title?: string;
}

interface ContextMenuContextValue {
  openMenu: (
    x: number,
    y: number,
    items: ContextMenuItem[],
    title?: string
  ) => void;
  closeMenu: () => void;
}

const ContextMenuContext = createContext<ContextMenuContextValue | null>(null);

const SOUND_CHANGE_EVENT = "palory:tactile-sound-change";

function subscribeSoundStore(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(SOUND_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(SOUND_CHANGE_EVENT, callback);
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
  const [menu, setMenu] = useState<MenuState | null>(null);
  const soundOn = useSyncExternalStore(
    subscribeSoundStore,
    isTactileSoundEnabled,
    () => false
  );
  const menuRef = useRef<HTMLDivElement>(null);

  const closeMenu = useCallback(() => setMenu(null), []);

  const openMenu = useCallback(
    (x: number, y: number, items: ContextMenuItem[], title?: string) => {
      triggerHaptic("selection");
      setMenu({ x, y, items, title });
    },
    []
  );

  useEffect(() => {
    if (!menu) return;

    const menuWidth = menuRef.current?.offsetWidth ?? 224;
    const menuHeight = menuRef.current?.offsetHeight ?? 280;
    const x = Math.max(
      8,
      Math.min(menu.x, window.innerWidth - menuWidth - 8)
    );
    const y = Math.max(
      8,
      Math.min(menu.y, window.innerHeight - menuHeight - 8)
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
    const handleContextMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (
        target.closest("input, textarea, [contenteditable='true'], [data-native-context-menu]")
      ) {
        return;
      }

      event.preventDefault();
      const selection = window.getSelection()?.toString().trim();
      const items: ContextMenuItem[] = [
        {
          label: "Back",
          icon: ArrowLeft,
          onSelect: () => router.back(),
          disabled: window.history.length <= 1,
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
            window.dispatchEvent(new Event(SOUND_CHANGE_EVENT));
            triggerHaptic(next ? "success" : "light");
          },
          separatorBefore: true,
        },
      ];
      openMenu(event.clientX, event.clientY, items, pathname);
    };

    document.addEventListener("contextmenu", handleContextMenu);
    return () => document.removeEventListener("contextmenu", handleContextMenu);
  }, [openMenu, pathname, router, showToast, soundOn]);

  const selectItem = (item: ContextMenuItem) => {
    if (item.disabled) return;
    triggerHaptic("light");
    closeMenu();
    item.onSelect();
  };

  return (
    <ContextMenuContext.Provider value={{ openMenu, closeMenu }}>
      {children}
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Context menu"
            className="animate-pop-in fixed z-[100] w-56 overflow-hidden rounded-2xl border border-zinc-200/90 bg-white/95 p-1.5 shadow-[0_18px_55px_-12px_rgba(24,24,27,0.35)] backdrop-blur-2xl dark:border-zinc-700/80 dark:bg-zinc-900/95 dark:shadow-[0_18px_55px_-12px_rgba(0,0,0,0.75)]"
            style={{ left: menu.x, top: menu.y }}
            onContextMenu={(event) => event.preventDefault()}
          >
            {menu.title && (
              <div className="truncate px-3 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-400 dark:text-zinc-500">
                {menu.title}
              </div>
            )}
            {menu.items.map((item, index) => {
              const Icon = item.icon;
              return (
                <div key={`${item.label}-${index}`}>
                  {item.separatorBefore && (
                    <div className="my-1 h-px bg-zinc-100 dark:bg-zinc-800" />
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    onClick={() => selectItem(item)}
                    className={`tactile-press flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 ${
                      item.danger
                        ? "text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                        : "text-zinc-700 hover:bg-indigo-50 hover:text-indigo-700 dark:text-zinc-200 dark:hover:bg-indigo-950/50 dark:hover:text-indigo-300"
                    }`}
                  >
                    {Icon && (
                      <Icon className="h-4 w-4 shrink-0" strokeWidth={1.9} />
                    )}
                    <span className="truncate">{item.label}</span>
                  </button>
                </div>
              );
            })}
          </div>,
          document.body
        )}
    </ContextMenuContext.Provider>
  );
}

interface ContextMenuProps {
  children: ReactNode;
  items: ContextMenuItem[];
  title?: string;
  className?: string;
}

export function ContextMenu({
  children,
  items,
  title,
  className,
}: ContextMenuProps) {
  const context = useContext(ContextMenuContext);

  if (!context) {
    throw new Error("ContextMenu must be used within ContextMenuProvider");
  }

  return (
    <div
      className={className}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        context.openMenu(event.clientX, event.clientY, items, title);
      }}
    >
      {children}
    </div>
  );
}
