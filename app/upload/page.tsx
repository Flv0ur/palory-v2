"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import Link from "next/link";
import {
  BookOpen,
  Check,
  Copy,
  FileText,
  Film,
  Headphones,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { BottomSheet } from "@/components/BottomSheet";
import { useToast } from "@/components/ToastProvider";
import { MISC_CATEGORY, getClassDisplay } from "@/lib/classUtils";
import { triggerHaptic } from "@/lib/haptics";
import { getAuthenticatedApiHeaders } from "@/lib/authenticatedApi";
import { supabase, type ClassRecord, type SourceRecord } from "@/lib/supabase";

interface ParsedSummary {
  overview: string;
  concepts: { heading: string; points: string[] }[];
  vocabulary: { term: string; definition: string }[];
  questions: string[];
  fallbackPlainText: string | null;
}

const ACCEPT_ATTR = "image/*,application/pdf,audio/*,video/*";

function parseStudySummary(raw: string | null): ParsedSummary {
  if (!raw || !raw.trim()) {
    return {
      overview: "",
      concepts: [],
      vocabulary: [],
      questions: [],
      fallbackPlainText: null,
    };
  }

  if (!raw.includes("## Overview") && !raw.includes("## Key Vocabulary")) {
    return {
      overview: "",
      concepts: [],
      vocabulary: [],
      questions: [],
      fallbackPlainText: raw,
    };
  }

  let overview = "";
  const concepts: { heading: string; points: string[] }[] = [];
  const vocabulary: { term: string; definition: string }[] = [];
  const questions: string[] = [];

  let section: "overview" | "concepts" | "vocabulary" | "questions" | null = null;
  let currentConcept: { heading: string; points: string[] } | null = null;

  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line === "## Overview") {
      section = "overview";
      continue;
    }
    if (line === "## Key Concepts") {
      section = "concepts";
      continue;
    }
    if (line === "## Key Vocabulary") {
      section = "vocabulary";
      continue;
    }
    if (line === "## Review Questions") {
      section = "questions";
      continue;
    }

    if (section === "overview") {
      overview = overview ? `${overview} ${line}` : line;
    } else if (section === "concepts") {
      if (line.startsWith("### ")) {
        currentConcept = { heading: line.slice(4).trim(), points: [] };
        concepts.push(currentConcept);
      } else if (line.startsWith("- ")) {
        if (!currentConcept) {
          currentConcept = { heading: "Key Points", points: [] };
          concepts.push(currentConcept);
        }
        currentConcept.points.push(line.slice(2).trim());
      }
    } else if (section === "vocabulary") {
      const match = line.match(/^-\s+\*\*(.+?)\*\*:\s*(.+)$/);
      if (match) {
        vocabulary.push({ term: match[1].trim(), definition: match[2].trim() });
      } else if (line.startsWith("- ")) {
        vocabulary.push({ term: "Term", definition: line.slice(2).trim() });
      }
    } else if (section === "questions") {
      questions.push(line.replace(/^\d+\.\s*/, "").trim());
    }
  }

  return {
    overview,
    concepts,
    vocabulary,
    questions,
    fallbackPlainText: null,
  };
}

function getFileTypeMeta(fileType: string) {
  switch (fileType) {
    case "image":
      return {
        label: "Image",
        icon: ImageIcon,
        badgeClass:
          "bg-sky-50 text-sky-700 ring-sky-600/15 dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-400/20",
      };
    case "pdf":
      return {
        label: "PDF",
        icon: FileText,
        badgeClass:
          "bg-rose-50 text-rose-700 ring-rose-600/15 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-400/20",
      };
    case "audio":
      return {
        label: "Audio",
        icon: Headphones,
        badgeClass:
          "bg-amber-50 text-amber-700 ring-amber-600/15 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-400/20",
      };
    case "video":
      return {
        label: "Video",
        icon: Film,
        badgeClass:
          "bg-violet-50 text-violet-700 ring-violet-600/15 dark:bg-violet-950/50 dark:text-violet-300 dark:ring-violet-400/20",
      };
    default:
      return {
        label: fileType || "Source",
        icon: FileText,
        badgeClass:
          "bg-zinc-100 text-zinc-700 ring-zinc-500/15 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-600/20",
      };
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCreatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function UploadPage() {
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<string>("misc");

  // Drag & drop state
  const [isDragging, setIsDragging] = useState(false);

  // Upload bottom sheet state
  const [uploadSheetOpen, setUploadSheetOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [titleInput, setTitleInput] = useState("");
  const [targetClassId, setTargetClassId] = useState<string>("misc");
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState("Preparing file...");

  // Summary viewer bottom sheet state
  const [viewingSource, setViewingSource] = useState<SourceRecord | null>(null);
  const [copiedTerm, setCopiedTerm] = useState<string | null>(null);
  const [showRawText, setShowRawText] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function fetchInitial() {
      const [classesRes, sourcesRes] = await Promise.all([
        supabase
          .from("classes")
          .select("*")
          .order("created_at", { ascending: true }),
        supabase
          .from("sources")
          .select("*")
          .order("created_at", { ascending: false }),
      ]);

      if (cancelled) return;

      const loadedClasses = (classesRes.data as ClassRecord[]) ?? [];
      if (classesRes.error) {
        showToast(
          `Could not load classes: ${classesRes.error.message}`,
          "error"
        );
      } else {
        setClasses(loadedClasses);
        if (loadedClasses.length > 0) {
          setActiveTab(loadedClasses[0].id);
          setTargetClassId(loadedClasses[0].id);
        }
      }

      if (sourcesRes.error) {
        showToast(
          `Could not load saved summaries: ${sourcesRes.error.message}`,
          "error"
        );
      } else {
        setSources((sourcesRes.data as SourceRecord[]) ?? []);
      }

      setLoading(false);
    }

    fetchInitial();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const handleSelectTab = (tabId: string) => {
    triggerHaptic("pop");
    setActiveTab(tabId);
    setTargetClassId(tabId);
  };

  const openUploadWithFile = useCallback(
    (file: File | null) => {
      triggerHaptic("medium");
      setSelectedFile(file);
      setTitleInput(
        file ? file.name.replace(/\.[^/.]+$/, "").trim() || file.name : ""
      );
      setTargetClassId(activeTab);
      setUploadSheetOpen(true);
    },
    [activeTab]
  );

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDragging) {
      triggerHaptic("light");
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = e.dataTransfer.files?.[0] ?? null;
    if (dropped) {
      openUploadWithFile(dropped);
    }
  };

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      triggerHaptic("error");
      showToast("Choose an image, PDF, audio, or video file first.", "error");
      return;
    }

    setUploading(true);
    setUploadStage("Uploading file to Gemini...");
    triggerHaptic("medium");

    const stageTimer1 = window.setTimeout(() => {
      setUploadStage("Reading content with Gemini 3.8 Flash...");
    }, 1800);
    const stageTimer2 = window.setTimeout(() => {
      setUploadStage("Generating structured summary & key vocabulary...");
    }, 4500);

    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("classId", targetClassId);
      formData.append("title", titleInput.trim() || selectedFile.name);

      const res = await fetch("/api/upload", {
        method: "POST",
        headers: await getAuthenticatedApiHeaders(),
        body: formData,
      });

      const payload = (await res.json().catch(() => null)) as {
        source?: SourceRecord;
        error?: string;
      } | null;

      window.clearTimeout(stageTimer1);
      window.clearTimeout(stageTimer2);

      if (!res.ok || !payload?.source) {
        setUploading(false);
        showToast(payload?.error || "Failed to summarize file.", "error");
        return;
      }

      const created = payload.source;
      setSources((prev) => [created, ...prev]);
      setActiveTab(created.class_id ?? "misc");
      setUploading(false);
      setUploadSheetOpen(false);
      setSelectedFile(null);
      setTitleInput("");
      triggerHaptic("upload");
      showToast(`Saved study summary for "${created.title}"!`, "success");
      setViewingSource(created);
      setShowRawText(false);
    } catch (err) {
      window.clearTimeout(stageTimer1);
      window.clearTimeout(stageTimer2);
      setUploading(false);
      const message =
        err instanceof Error ? err.message : "Network error while uploading.";
      showToast(message, "error");
    }
  };

  const handleDeleteSource = async (source: SourceRecord) => {
    triggerHaptic("heavy");
    setDeletingId(source.id);

    const { error } = await supabase
      .from("sources")
      .delete()
      .eq("id", source.id);

    setDeletingId(null);

    if (error) {
      showToast(`Could not delete source: ${error.message}`, "error");
      return;
    }

    setSources((prev) => prev.filter((s) => s.id !== source.id));
    if (viewingSource?.id === source.id) {
      setViewingSource(null);
    }
    showToast(`Deleted "${source.title}"`, "info");
  };

  const handleCopyVocab = async (term: string, definition: string) => {
    triggerHaptic("pop");
    try {
      await navigator.clipboard.writeText(`${term}: ${definition}`);
      setCopiedTerm(term);
      window.setTimeout(() => {
        setCopiedTerm((cur) => (cur === term ? null : cur));
      }, 1500);
    } catch {
      // Clipboard might be unavailable in restricted contexts
    }
  };

  const countsByTab = useMemo(() => {
    const counts: Record<string, number> = { misc: 0 };
    for (const s of sources) {
      if (!s.class_id) counts.misc += 1;
      else counts[s.class_id] = (counts[s.class_id] ?? 0) + 1;
    }
    return counts;
  }, [sources]);

  const activeSources = useMemo(() => {
    if (activeTab === "misc") return sources.filter((s) => !s.class_id);
    return sources.filter((s) => s.class_id === activeTab);
  }, [sources, activeTab]);

  const activeClassDisplay = useMemo(
    () => getClassDisplay(activeTab === "misc" ? null : activeTab, classes),
    [activeTab, classes]
  );

  const parsedViewing = useMemo(
    () => parseStudySummary(viewingSource?.summary ?? null),
    [viewingSource]
  );

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="space-y-6 pb-28"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span
            className="h-9 w-2 rounded-full shadow-xs transition-colors duration-300"
            style={{ backgroundColor: activeClassDisplay.color }}
          />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
              {activeClassDisplay.name}
            </h1>
            <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
              {activeSources.length} saved stud
              {activeSources.length === 1 ? "y summary" : "y summaries"} ·
              Images, PDFs, Audio &amp; Video
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => openUploadWithFile(null)}
          className="tactile-press inline-flex items-center gap-2 rounded-full bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-indigo-600/25 hover:bg-indigo-500"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Upload Source</span>
        </button>
      </div>

      {/* No classes helper banner */}
      {!loading && classes.length === 0 && (
        <div className="animate-pop-in flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200/70 bg-indigo-50/70 px-4 py-3 text-xs dark:border-indigo-900/50 dark:bg-indigo-950/40">
          <p className="text-indigo-900 dark:text-indigo-200">
            No classes created yet—files can still be saved under{" "}
            <strong>Miscellaneous</strong>, or create classes in Tasks!
          </p>
          <Link
            href="/tasks"
            onClick={() => triggerHaptic("pop")}
            className="tactile-press rounded-full bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500"
          >
            Add Classes
          </Link>
        </div>
      )}

      {/* Saved Summaries Feed for Active Class Tab */}
      {loading ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-zinc-200/70 bg-white/80 py-16 dark:border-zinc-800 dark:bg-zinc-900/50">
          <Loader2 className="h-6 w-6 animate-spin text-indigo-500" />
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Loading class sources and summaries...
          </p>
        </div>
      ) : activeSources.length === 0 ? (
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`animate-pop-in flex flex-col items-center justify-center rounded-3xl border-2 border-dashed px-6 py-14 text-center transition-all ${
            isDragging
              ? "scale-[1.01] border-indigo-500 bg-indigo-50/70 dark:border-indigo-400 dark:bg-indigo-950/40"
              : "border-zinc-200 bg-white/70 dark:border-zinc-800 dark:bg-zinc-900/40"
          }`}
        >
          <div
            className={`flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400 ${
              isDragging ? "animate-float-pulse" : ""
            }`}
          >
            <UploadCloud className="h-7 w-7" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            No study summaries in {activeClassDisplay.name} yet
          </h2>
          <p className="mt-1 max-w-md text-sm text-zinc-500 dark:text-zinc-400">
            Drop an image, PDF, lecture audio, or video here (or use the bottom
            dock) to generate structured notes and key vocabulary with Gemini.
          </p>
          <button
            type="button"
            onClick={() => openUploadWithFile(null)}
            className="tactile-press mt-5 inline-flex items-center gap-2 rounded-2xl bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white shadow-sm shadow-indigo-600/25 hover:bg-indigo-500"
          >
            <Sparkles className="h-4 w-4" />
            <span>Upload First File</span>
          </button>
        </div>
      ) : (
        <div key={activeTab} className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {activeSources.map((source, idx) => {
            const typeMeta = getFileTypeMeta(source.file_type);
            const TypeIcon = typeMeta.icon;
            const parsed = parseStudySummary(source.summary);
            const previewText =
              parsed.overview ||
              parsed.fallbackPlainText ||
              "Structured study notes saved.";

            return (
              <div
                key={source.id}
                style={{ animationDelay: `${Math.min(idx * 45, 280)}ms` }}
                className="animate-pop-in tactile-card group relative flex flex-col justify-between rounded-3xl border border-zinc-200/85 bg-white p-5 shadow-xs hover:border-zinc-300 hover:shadow-md dark:border-zinc-800/90 dark:bg-zinc-900/85 dark:hover:border-zinc-700"
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    triggerHaptic("pop");
                    setShowRawText(false);
                    setViewingSource(source);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      triggerHaptic("pop");
                      setShowRawText(false);
                      setViewingSource(source);
                    }
                  }}
                  className="cursor-pointer space-y-3 text-left focus:outline-none"
                >
                  <div className="flex items-start justify-between gap-3">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ${typeMeta.badgeClass}`}
                    >
                      <TypeIcon className="h-3.5 w-3.5" />
                      <span>{typeMeta.label}</span>
                    </span>

                    <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                      {formatCreatedAt(source.created_at)}
                    </span>
                  </div>

                  <div>
                    <h2 className="line-clamp-1 text-base font-semibold text-zinc-900 group-hover:text-indigo-600 dark:text-zinc-50 dark:group-hover:text-indigo-400">
                      {source.title}
                    </h2>
                    <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                      {previewText}
                    </p>
                  </div>

                  {parsed.vocabulary.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {parsed.vocabulary.slice(0, 3).map((v) => (
                        <span
                          key={v.term}
                          className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                        >
                          {v.term}
                        </span>
                      ))}
                      {parsed.vocabulary.length > 3 && (
                        <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
                          +{parsed.vocabulary.length - 3} terms
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-zinc-100 pt-3 dark:border-zinc-800/80">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("pop");
                      setShowRawText(false);
                      setViewingSource(source);
                    }}
                    className="tactile-press inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>Open Summary</span>
                  </button>

                  <button
                    type="button"
                    disabled={deletingId === source.id}
                    onClick={() => handleDeleteSource(source)}
                    aria-label={`Delete "${source.title}"`}
                    className="tactile-press inline-flex h-8 w-8 items-center justify-center rounded-xl text-zinc-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                  >
                    {deletingId === source.id ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Hidden quick file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPT_ATTR}
        className="sr-only"
        onChange={(e) => {
          const picked = e.target.files?.[0] ?? null;
          e.target.value = "";
          if (picked) {
            openUploadWithFile(picked);
          }
        }}
      />

      {/* Bottom-Anchored Class Tabs + Upload Dock (above main BottomDock) */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[82px] z-40 px-3 sm:bottom-[88px]">
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`pointer-events-auto mx-auto max-w-4xl space-y-2.5 rounded-3xl border bg-white/92 p-3 shadow-[0_10px_38px_-10px_rgba(0,0,0,0.18)] backdrop-blur-2xl transition-all dark:bg-zinc-900/92 dark:shadow-[0_12px_40px_-10px_rgba(0,0,0,0.68)] ${
            isDragging
              ? "scale-[1.015] border-indigo-500 ring-2 ring-indigo-500/30"
              : "border-zinc-200/85 dark:border-zinc-800/90"
          }`}
        >
          {/* Class Tabs */}
          <div
            role="tablist"
            aria-label="Class source tabs"
            className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5"
          >
            {classes.map((cls) => {
              const selected = activeTab === cls.id;
              return (
                <button
                  key={cls.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => handleSelectTab(cls.id)}
                  className={`tactile-press inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
                    selected
                      ? "bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900"
                      : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200/80 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/20"
                    style={{ backgroundColor: cls.color }}
                  />
                  <span>{cls.name}</span>
                  <span className="opacity-65">
                    {countsByTab[cls.id] ?? 0}
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "misc"}
              onClick={() => handleSelectTab("misc")}
              className={`tactile-press inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
                activeTab === "misc"
                  ? "bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900"
                  : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200/80 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
              }`}
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: MISC_CATEGORY.color }}
              />
              <span>{MISC_CATEGORY.name}</span>
              <span className="opacity-65">{countsByTab.misc ?? 0}</span>
            </button>
          </div>

          {/* Bottom Tactile Drop / Upload Bar */}
          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              fileInputRef.current?.click();
            }}
            className="tactile-press flex w-full items-center justify-between gap-3 rounded-2xl border border-dashed border-zinc-300/90 bg-zinc-50/80 px-4 py-2.5 text-left transition-colors hover:border-indigo-400 hover:bg-indigo-50/40 dark:border-zinc-700 dark:bg-zinc-950/60 dark:hover:border-indigo-500 dark:hover:bg-indigo-950/30"
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs shadow-indigo-600/25">
                <UploadCloud className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {isDragging
                    ? "Drop file to summarize with Gemini"
                    : `Upload to ${activeClassDisplay.name}`}
                </p>
                <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                  Tap or drop an image, PDF, audio, or video
                </p>
              </div>
            </div>

            <span className="shrink-0 rounded-xl bg-white px-3 py-1.5 text-[11px] font-semibold text-indigo-600 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-indigo-400 dark:ring-zinc-700">
              Browse
            </span>
          </button>
        </div>
      </div>

      {/* Upload & Summarize Bottom Sheet */}
      <BottomSheet
        open={uploadSheetOpen}
        onClose={() => {
          if (!uploading) setUploadSheetOpen(false);
        }}
        title="Analyze & Save Source"
        subtitle="Gemini 3.8 Flash will extract a structured study summary and key vocabulary."
      >
        <form onSubmit={handleUploadSubmit} className="space-y-4">
          {/* File Drop / Picker */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Source File (Image, PDF, Audio, or Video)
            </span>
            <label className="tactile-press flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-dashed border-zinc-300 bg-zinc-50 px-4 py-3.5 transition-colors hover:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-900">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
                  <UploadCloud className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {selectedFile ? selectedFile.name : "Choose a file..."}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {selectedFile
                      ? `${formatBytes(selectedFile.size)} · ${selectedFile.type || "Detected automatically"}`
                      : "PNG, JPG, PDF, MP3, WAV, M4A, MP4, MOV"}
                  </p>
                </div>
              </div>
              <span className="shrink-0 rounded-full bg-white px-3 py-1 text-xs font-semibold text-zinc-700 ring-1 ring-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:ring-zinc-700">
                {selectedFile ? "Change" : "Select"}
              </span>
              <input
                type="file"
                accept={ACCEPT_ATTR}
                disabled={uploading}
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  if (file) {
                    triggerHaptic("pop");
                    setSelectedFile(file);
                    if (!titleInput.trim()) {
                      setTitleInput(
                        file.name.replace(/\.[^/.]+$/, "").trim() || file.name
                      );
                    }
                  }
                }}
                className="sr-only"
              />
            </label>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="source-title"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Title
            </label>
            <input
              id="source-title"
              type="text"
              disabled={uploading}
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder="e.g., Week 5 Lecture Notes, Chapter 4 Slides"
              className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-sm text-black placeholder:text-zinc-500 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="source-class"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Save Under Class
            </label>
            <select
              id="source-class"
              disabled={uploading}
              value={targetClassId}
              onChange={(e) => {
                triggerHaptic("selection");
                setTargetClassId(e.target.value);
              }}
              className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-sm text-black focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700"
            >
              <option value="misc">{MISC_CATEGORY.name}</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name}
                </option>
              ))}
            </select>
          </div>

          {uploading && (
            <div className="animate-pop-in space-y-2 rounded-2xl border border-indigo-200/70 bg-indigo-50/70 p-3.5 dark:border-indigo-900/60 dark:bg-indigo-950/40">
              <div className="flex items-center gap-2 text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{uploadStage}</span>
              </div>
              <div className="relative h-1.5 overflow-hidden rounded-full bg-indigo-200/70 dark:bg-indigo-900">
                <div className="animate-shimmer absolute inset-y-0 left-0 w-1/2 rounded-full bg-gradient-to-r from-transparent via-indigo-600 to-transparent dark:via-indigo-400" />
              </div>
            </div>
          )}

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={uploading || !selectedFile}
              className="tactile-press inline-flex items-center gap-2 rounded-2xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-600/25 hover:bg-indigo-500 disabled:opacity-50"
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>
                {uploading ? "Processing..." : "Generate Study Summary"}
              </span>
            </button>
          </div>
        </form>
      </BottomSheet>

      {/* Study Summary Reader Bottom Sheet */}
      <BottomSheet
        open={Boolean(viewingSource)}
        onClose={() => setViewingSource(null)}
        title={viewingSource?.title || "Study Summary"}
        subtitle={
          viewingSource
            ? `${getFileTypeMeta(viewingSource.file_type).label} · ${getClassDisplay(viewingSource.class_id, classes).name}`
            : undefined
        }
      >
        {viewingSource && (
          <div className="space-y-5">
            {parsedViewing.fallbackPlainText ? (
              <div className="rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-4 text-sm leading-relaxed whitespace-pre-wrap text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-200">
                {parsedViewing.fallbackPlainText}
              </div>
            ) : (
              <>
                {parsedViewing.overview && (
                  <div className="rounded-2xl border border-indigo-200/60 bg-indigo-50/50 p-4 dark:border-indigo-900/50 dark:bg-indigo-950/35">
                    <h3 className="text-xs font-semibold tracking-wide text-indigo-700 uppercase dark:text-indigo-300">
                      Overview
                    </h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-zinc-800 dark:text-zinc-200">
                      {parsedViewing.overview}
                    </p>
                  </div>
                )}

                {parsedViewing.concepts.length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                      Key Concepts
                    </h3>
                    {parsedViewing.concepts.map((section) => (
                      <div
                        key={section.heading}
                        className="rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60"
                      >
                        <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {section.heading}
                        </h4>
                        <ul className="mt-2 space-y-1.5 text-sm text-zinc-600 dark:text-zinc-300">
                          {section.points.map((pt, idx) => (
                            <li key={idx} className="flex items-start gap-2">
                              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
                              <span>{pt}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                )}

                {parsedViewing.vocabulary.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                        Key Vocabulary
                      </h3>
                      <span className="text-[11px] text-zinc-400">
                        Tap a term to copy
                      </span>
                    </div>
                    <div className="space-y-2">
                      {parsedViewing.vocabulary.map((item) => {
                        const copied = copiedTerm === item.term;
                        return (
                          <button
                            key={item.term}
                            type="button"
                            onClick={() =>
                              handleCopyVocab(item.term, item.definition)
                            }
                            className="tactile-press flex w-full items-start justify-between gap-3 rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-3.5 text-left hover:border-indigo-300 hover:bg-indigo-50/30 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-indigo-700"
                          >
                            <div>
                              <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                {item.term}
                              </p>
                              <p className="mt-0.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                                {item.definition}
                              </p>
                            </div>
                            <span className="mt-0.5 shrink-0 text-zinc-400">
                              {copied ? (
                                <Check className="animate-check-pop h-4 w-4 text-emerald-500" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {parsedViewing.questions.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                      <HelpCircle className="h-3.5 w-3.5" />
                      <span>Review Questions</span>
                    </h3>
                    <ol className="space-y-2 rounded-2xl border border-zinc-200/80 bg-zinc-50/60 p-4 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300">
                      {parsedViewing.questions.map((q, i) => (
                        <li key={i} className="flex gap-2.5">
                          <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                            {i + 1}.
                          </span>
                          <span>{q}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </>
            )}

            {viewingSource.raw_text && (
              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    setShowRawText((prev) => !prev);
                  }}
                  className="tactile-press text-xs font-semibold text-zinc-500 underline-offset-4 hover:text-zinc-800 hover:underline dark:text-zinc-400 dark:hover:text-zinc-200"
                >
                  {showRawText
                    ? "Hide Extracted Notes / Transcript"
                    : "View Extracted Notes / Transcript"}
                </button>
                {showRawText && (
                  <div className="animate-pop-in max-h-56 overflow-y-auto rounded-2xl border border-zinc-200 bg-zinc-50 p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                    {viewingSource.raw_text}
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end border-t border-zinc-100 pt-3 dark:border-zinc-800">
              <button
                type="button"
                disabled={deletingId === viewingSource.id}
                onClick={() => handleDeleteSource(viewingSource)}
                className="tactile-press inline-flex items-center gap-1.5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete Source</span>
              </button>
            </div>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
