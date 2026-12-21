import type { Metadata } from "next";
import type { Viewport } from "next";
import Script from "next/script";
import { Geist, Geist_Mono } from "next/font/google";
import { BottomDock } from "@/components/BottomDock";
import { ToastProvider } from "@/components/ToastProvider";
import { ContextMenuProvider } from "@/components/ContextMenu";
import { AuthGate } from "@/components/AuthGate";
import { APPEARANCE_BOOTSTRAP_SCRIPT } from "@/lib/appearance";
import "./globals.css";

export const instant = false;

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Palory",
  description:
    "School productivity app for calendar events, tasks, study plans, AI chat, and source uploads.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      data-theme="dark"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <Script
          id="appearance-bootstrap"
          strategy="beforeInteractive"
        >{APPEARANCE_BOOTSTRAP_SCRIPT}</Script>
      </head>
      <body className="min-h-dvh bg-zinc-50/40 font-sans text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
        <ToastProvider>
          <ContextMenuProvider>
            <AuthGate>
              <div className="flex min-h-dvh min-w-0 flex-col">
                <BottomDock />
                <main className="min-w-0 flex-1 pb-[calc(11rem+env(safe-area-inset-bottom))] sm:pb-[calc(10rem+env(safe-area-inset-bottom))]">
                  <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 md:px-8 md:py-7">
                    {children}
                  </div>
                </main>
              </div>
            </AuthGate>
          </ContextMenuProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
