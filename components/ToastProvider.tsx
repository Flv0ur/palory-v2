"use client";

import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { triggerHaptic } from "@/lib/haptics";

export type ToastVariant = "success" | "error" | "info";

interface ToastItem {
  id: number;
  message: string;
  variant: ToastVariant;
}

interface ToastContextValue {
  showToast: (message: string, variant?: ToastVariant) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, variant: ToastVariant = "info") => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      if (variant === "success") triggerHaptic("success");
      else if (variant === "error") triggerHaptic("error");
      else triggerHaptic("light");

      setToasts((prev) => [...prev.slice(-2), { id, message, variant }]);

      window.setTimeout(() => {
        dismissToast(id);
      }, 3400);
    },
    [dismissToast]
  );

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-4 z-[70] flex flex-col items-center gap-2 px-4"
      >
        {toasts.map((toast) => {
          const Icon =
            toast.variant === "success"
              ? CheckCircle2
              : toast.variant === "error"
                ? AlertCircle
                : Info;
          const colors =
            toast.variant === "success"
              ? "border-emerald-500/25 bg-emerald-950/90 text-emerald-50 dark:bg-emerald-950/95"
              : toast.variant === "error"
                ? "border-rose-500/30 bg-rose-950/90 text-rose-50 dark:bg-rose-950/95"
                : "border-zinc-700/60 bg-zinc-900/90 text-zinc-50 dark:bg-zinc-800/95";

          return (
            <div
              key={toast.id}
              className={`animate-toast-in pointer-events-auto flex max-w-md items-center gap-2.5 rounded-full border px-4 py-2.5 text-sm font-medium shadow-lg backdrop-blur-xl ${colors}`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{toast.message}</span>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  dismissToast(toast.id);
                }}
                aria-label="Dismiss notification"
                className="ml-1 rounded-full p-0.5 opacity-70 transition hover:opacity-100 active:scale-90"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return ctx;
}
