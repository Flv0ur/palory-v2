"use client";

import {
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
  X,
} from "lucide-react";
import { GeminiDemandBanner } from "@/components/GeminiDemandBanner";
import { BottomSheet } from "@/components/BottomSheet";
import { useToast } from "@/components/ToastProvider";
import { MISC_CATEGORY, getClassDisplay } from "@/lib/classUtils";
import { triggerHaptic } from "@/lib/haptics";
import { getAuthenticatedApiHeaders } from "@/lib/authenticatedApi";
import {
  fetchWithGeminiRetry,
  getAiErrorMessage,
  type GeminiDemandNotice,
} from "@/lib/gemini-client";
import { supabase, type ClassRecord, type SourceRecord } from "@/lib/supabase";

interface ParsedSummary {
  overview: string;
  concepts: { heading: string; points: string[] }[];
  vocabulary: { term: string; definition: string }[];
  questions: string[];
  fallbackPlainText: string | null;
}

const ACCEPT_ATTR = "image/*,.pdf,.doc,.docx,.txt";
const MAX_IMAGE_DIMENSION = 2048;
const MAX_UNCOMPRESSED_IMAGE_BYTES = 2 * 1024 * 1024;
const STANDARD_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const STANDARD_IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};
const IMAGE_FILE_EXTENSIONS = new Set([
  ...Object.keys(STANDARD_IMAGE_MIME_BY_EXTENSION),
  "heic",
  "heif",
]);

type UploadStatus = "Queued" | "Processing..." | "Saved" | "Error";

interface UploadQueueItem {
  id: number;
  file: File;
  status: UploadStatus;
  error?: string;
}

function getQueueFileType(file: File): "image" | "pdf" | "doc" {
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (
    file.type.toLowerCase().startsWith("image/") ||
    (extension && IMAGE_FILE_EXTENSIONS.has(extension))
  ) {
    return "image";
  }
  if (file.type === "application/pdf" || extension === "pdf") return "pdf";
  return "doc";
}

function getStandardImageMimeType(file: File): string | null {
  const mimeType = file.type.toLowerCase();
  if (STANDARD_IMAGE_MIME_TYPES.has(mimeType)) return mimeType;
  if (mimeType && mimeType !== "application/octet-stream") return null;

  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return STANDARD_IMAGE_MIME_BY_EXTENSION[extension] ?? null;
}

function loadImageForCompression(file: File): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    const cleanup = () => URL.revokeObjectURL(objectUrl);
    image.onload = () => {
      cleanup();
      resolve(image);
    };
    image.onerror = () => {
      cleanup();
      resolve(null);
    };
    image.src = objectUrl;
  });
}

async function prepareImageForUpload(file: File): Promise<File> {
  const mimeType = getStandardImageMimeType(file);
  if (!mimeType) return file;

  const image = await loadImageForCompression(file);
  if (!image) return file;

  const scale = Math.min(
    1,
    MAX_IMAGE_DIMENSION / image.naturalWidth,
    MAX_IMAGE_DIMENSION / image.naturalHeight
  );
  if (scale === 1 && file.size <= MAX_UNCOMPRESSED_IMAGE_BYTES) return file;

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not prepare this image for upload.");
  }

  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  const compressedBlob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.85)
  );
  if (!compressedBlob) {
    throw new Error("Could not compress this image for upload.");
  }

  const filename = file.name.replace(/\.[^/.]+$/, "") || file.name;
  return new File([compressedBlob], `${filename}.jpg`, {
    type: "image/jpeg",
    lastModified: file.lastModified,
  });
}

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
    case "doc":
      return {
        label: "Doc",
        icon: FileText,
        badgeClass:
          "bg-violet-50 text-violet-700 ring-violet-600/15 dark:bg-violet-950/50 dark:text-violet-300 dark:ring-violet-400/20",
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
          "accent-soft-bg accent-text accent-ring accent-soft-bg accent-text accent-ring",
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
  const nextUploadIdRef = useRef(0);
  const uploadQueueRef = useRef<UploadQueueItem[]>([]);

  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<string>("misc");
  const [aiDemandNotice, setAiDemandNotice] =
    useState<GeminiDemandNotice | null>(null);

  // Drag & drop state
  const [isDragging, setIsDragging] = useState(false);

  // Upload bottom sheet state
  const [uploadSheetOpen, setUploadSheetOpen] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [targetClassId, setTargetClassId] = useState<string>("misc");
  const [uploading, setUploading] = useState(false);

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

  const updateUploadQueue = (
    update:
      | UploadQueueItem[]
      | ((current: UploadQueueItem[]) => UploadQueueItem[])
  ) => {
    const next =
      typeof update === "function" ? update(uploadQueueRef.current) : update;
    uploadQueueRef.current = next;
    setUploadQueue(next);
  };

  const makeUploadItems = (files: File[]): UploadQueueItem[] =>
    files.map((file) => ({
      id: nextUploadIdRef.current++,
      file,
      status: "Queued",
    }));

  const openUploadWithFiles = (files: File[] | null) => {
    triggerHaptic("medium");
    updateUploadQueue(files ? makeUploadItems(files) : []);
    setTargetClassId(activeTab);
    setUploadSheetOpen(true);
  };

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
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) {
      openUploadWithFiles(dropped);
    }
  };

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const queuedItems = uploadQueueRef.current.filter(
      (item) => item.status === "Queued"
    );
    if (queuedItems.length === 0) {
      triggerHaptic("error");
      showToast("Choose at least one file to process.", "error");
      return;
    }

    setUploading(true);
    triggerHaptic("medium");

    let processedCount = 0;
    let savedCount = 0;
    let failedCount = 0;
    let dailyLimitReached = false;

    for (const queuedItem of queuedItems) {
      const currentItem = uploadQueueRef.current.find(
        (item) => item.id === queuedItem.id
      );
      if (!currentItem || currentItem.status !== "Queued") continue;

      processedCount += 1;
      updateUploadQueue((current) =>
        current.map((item) =>
          item.id === queuedItem.id
            ? { ...item, status: "Processing...", error: undefined }
            : item
        )
      );

      try {
        const uploadFile = await prepareImageForUpload(currentItem.file);
        const formData = new FormData();
        formData.append("file", uploadFile);
        formData.append("classId", targetClassId);

        const res = await fetchWithGeminiRetry(
          async () =>
            fetch("/api/upload", {
              method: "POST",
              headers: await getAuthenticatedApiHeaders(),
              body: formData,
            }),
          setAiDemandNotice
        );

        const payload = (await res.clone().json().catch(() => null)) as {
          source?: SourceRecord;
          reason?: string;
        } | null;

        if (!res.ok) {
          dailyLimitReached = payload?.reason === "daily_limit";
          throw new Error(
            await getAiErrorMessage(
              res,
              "Could not summarize this file. Please try again."
            )
          );
        }
        const savedPayload = (await res.json().catch(() => null)) as {
          source?: SourceRecord;
        } | null;
        const savedSource = savedPayload?.source;
        if (!savedSource) {
          throw new Error("Could not summarize this file. Please try again.");
        }

        setSources((prev) => [savedSource, ...prev]);
        savedCount += 1;
        updateUploadQueue((current) =>
          current.map((item) =>
            item.id === queuedItem.id
              ? { ...item, status: "Saved", error: undefined }
              : item
          )
        );
      } catch (err) {
        failedCount += 1;
        const message =
          err instanceof Error ? err.message : "Network error while uploading.";
        updateUploadQueue((current) =>
          current.map((item) =>
            item.id === queuedItem.id
              ? { ...item, status: "Error", error: message }
              : item
          )
        );
        if (dailyLimitReached) break;
      }
    }

    setUploading(false);
    if (savedCount > 0) {
      setActiveTab(targetClassId);
      triggerHaptic("upload");
    }
    if (processedCount > 0) {
      const message =
        failedCount === 0
          ? `Saved ${savedCount} ${savedCount === 1 ? "file" : "files"} successfully.`
          : `Finished processing ${processedCount} files: ${savedCount} saved, ${failedCount} failed.`;
      showToast(message, failedCount === 0 ? "success" : "error");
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
  const queuedUploadCount = uploadQueue.filter(
    (item) => item.status === "Queued"
  ).length;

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
      <GeminiDemandBanner notice={aiDemandNotice} />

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
              Images, PDFs &amp; Notes
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => openUploadWithFiles(null)}
          className="tactile-press inline-flex items-center gap-2 rounded-full accent-bg px-4 py-2 text-xs font-semibold text-white shadow-sm accent-shadow hover:accent-hover-bg"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Upload Source</span>
        </button>
      </div>

      {/* No classes helper banner */}
      {!loading && classes.length === 0 && (
        <div className="animate-pop-in flex flex-wrap items-center justify-between gap-3 rounded-2xl border accent-border accent-soft-bg px-4 py-3 text-xs accent-border accent-soft-bg">
          <p className="accent-text accent-text">
            No classes created yet—files can still be saved under{" "}
            <strong>Miscellaneous</strong>, or create classes in Tasks!
          </p>
          <Link
            href="/tasks"
            onClick={() => triggerHaptic("pop")}
            className="tactile-press rounded-full accent-bg px-3 py-1.5 font-semibold text-white hover:accent-hover-bg"
          >
            Add Classes
          </Link>
        </div>
      )}

      {/* Saved Summaries Feed for Active Class Tab */}
      {loading ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-zinc-200/70 bg-white/80 py-16 dark:border-zinc-800 dark:bg-zinc-900/50">
          <Loader2 className="h-6 w-6 animate-spin accent-text" />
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
              ? "scale-[1.01] accent-strong-border accent-soft-bg accent-border accent-soft-bg"
              : "border-zinc-200 bg-white/70 dark:border-zinc-800 dark:bg-zinc-900/40"
          }`}
        >
          <div
            className={`flex h-14 w-14 items-center justify-center rounded-2xl accent-soft-bg accent-text accent-soft-bg accent-text ${
              isDragging ? "animate-float-pulse" : ""
            }`}
          >
            <UploadCloud className="h-7 w-7" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            No study summaries in {activeClassDisplay.name} yet
          </h2>
          <p className="mt-1 max-w-md text-sm text-zinc-500 dark:text-zinc-400">
            Drop images, PDFs, or notes here (or use the bottom dock) to
            generate structured notes and key vocabulary with Gemini.
          </p>
          <button
            type="button"
            onClick={() => openUploadWithFiles(null)}
            className="tactile-press mt-5 inline-flex items-center gap-2 rounded-2xl accent-bg px-5 py-2.5 text-xs font-semibold text-white shadow-sm accent-shadow hover:accent-hover-bg"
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
                    <h2 className="line-clamp-1 text-base font-semibold text-zinc-900 group-hover:accent-text dark:text-zinc-50 group-hover:accent-text">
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
                        <span className="rounded-full accent-soft-bg px-2.5 py-0.5 text-[11px] font-medium accent-text accent-soft-bg accent-text">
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
                    className="tactile-press inline-flex items-center gap-1.5 text-xs font-semibold accent-text hover:accent-text accent-text"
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
        multiple={true}
        className="sr-only"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (picked.length > 0) {
            openUploadWithFiles(picked);
          }
        }}
      />

      {/* Bottom-Anchored Class Tabs + Upload Dock (above main BottomDock) */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(82px+env(safe-area-inset-bottom))] z-40 px-3 sm:bottom-[calc(88px+env(safe-area-inset-bottom))]">
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`pointer-events-auto mx-auto max-w-4xl space-y-2.5 rounded-3xl border bg-white/92 p-3 shadow-[0_10px_38px_-10px_rgba(0,0,0,0.18)] backdrop-blur-2xl transition-all dark:bg-zinc-900/92 dark:shadow-[0_12px_40px_-10px_rgba(0,0,0,0.68)] ${
            isDragging
              ? "scale-[1.015] accent-strong-border ring-2 accent-ring"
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
              fileInputRef.current?.click();
              triggerHaptic("light");
            }}
            className="tactile-press flex w-full items-center justify-between gap-3 rounded-2xl border border-dashed border-zinc-300/90 bg-zinc-50/80 px-4 py-2.5 text-left transition-colors hover:accent-border hover:accent-soft-bg dark:border-zinc-700 dark:bg-zinc-950/60 hover:accent-strong-border hover:accent-soft-bg"
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl accent-bg text-white shadow-xs accent-shadow">
                <UploadCloud className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {isDragging
                    ? "Drop files to summarize with Gemini"
                    : `Upload to ${activeClassDisplay.name}`}
                </p>
                <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                  Tap or drop images, PDFs, or notes
                </p>
              </div>
            </div>

            <span className="shrink-0 rounded-xl bg-white px-3 py-1.5 text-[11px] font-semibold accent-text ring-1 ring-zinc-200 dark:bg-zinc-900 accent-text dark:ring-zinc-700">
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
        title="Analyze & Save Sources"
        subtitle="Gemini will extract a structured study summary and key vocabulary for each file."
      >
        <form onSubmit={handleUploadSubmit} className="space-y-4">
          {/* File Drop / Picker */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Source Files (Images, PDFs, or Notes)
            </span>
            <label className="tactile-press flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-dashed border-zinc-300 bg-zinc-50 px-4 py-3.5 transition-colors hover:accent-border dark:border-zinc-700 dark:bg-zinc-900">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl accent-soft-bg accent-text accent-soft-bg accent-text">
                  <UploadCloud className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {uploadQueue.length > 0
                      ? `${uploadQueue.length} ${uploadQueue.length === 1 ? "file" : "files"} selected`
                      : "Choose files..."}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Photos (including HEIC), PDF, DOC, or TXT
                  </p>
                </div>
              </div>
              <span className="shrink-0 rounded-full bg-white px-3 py-1 text-xs font-semibold text-zinc-700 ring-1 ring-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:ring-zinc-700">
                Select
              </span>
              <input
                type="file"
                accept={ACCEPT_ATTR}
                multiple={true}
                disabled={uploading}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  if (files.length > 0) {
                    triggerHaptic("pop");
                    updateUploadQueue((current) => [
                      ...current,
                      ...makeUploadItems(files),
                    ]);
                  }
                }}
                className="sr-only"
              />
            </label>
          </div>

          {uploadQueue.length > 0 && (
            <ul className="max-h-64 space-y-2 overflow-y-auto" aria-label="Upload queue">
              {uploadQueue.map((item) => {
                const fileType = getQueueFileType(item.file);
                const typeMeta = getFileTypeMeta(fileType);
                const TypeIcon = typeMeta.icon;
                return (
                  <li
                    key={item.id}
                    className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    <TypeIcon className="h-4 w-4 shrink-0 text-zinc-500" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                        {item.file.name}
                      </p>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {formatBytes(item.file.size)}
                        {item.error ? ` · ${item.error}` : ""}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold ring-1 ${typeMeta.badgeClass}`}
                    >
                      {typeMeta.label}
                    </span>
                    <span
                      className={`shrink-0 text-[11px] font-medium ${
                        item.status === "Saved"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : item.status === "Error"
                            ? "text-rose-600 dark:text-rose-400"
                            : item.status === "Processing..."
                              ? "accent-text"
                              : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      {item.status}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${item.file.name}`}
                      title={`Remove ${item.file.name}`}
                      disabled={uploading && item.status !== "Queued"}
                      onClick={() =>
                        updateUploadQueue((current) =>
                          current.filter((queued) => queued.id !== item.id)
                        )
                      }
                      className="tactile-press rounded-full p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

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

          {uploading && (
            <div className="animate-pop-in space-y-2 rounded-2xl border accent-border accent-soft-bg p-3.5 accent-border accent-soft-bg">
              <div className="flex items-center gap-2 text-xs font-semibold accent-text accent-text">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Processing selected files sequentially...</span>
              </div>
              <div className="relative h-1.5 overflow-hidden rounded-full accent-soft-bg accent-soft-bg">
                <div className="animate-shimmer absolute inset-y-0 left-0 w-1/2 rounded-full bg-gradient-to-r from-transparent via-[var(--accent-primary)] to-transparent via-[var(--accent-primary)]" />
              </div>
            </div>
          )}

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={
                uploading || queuedUploadCount === 0
              }
              className="tactile-press inline-flex items-center gap-2 rounded-2xl accent-bg px-5 py-2.5 text-sm font-semibold text-white shadow-sm accent-shadow hover:accent-hover-bg disabled:opacity-50"
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>
                {uploading
                  ? "Processing..."
                  : queuedUploadCount > 0
                    ? `Process ${queuedUploadCount} ${queuedUploadCount === 1 ? "File" : "Files"}`
                    : "No files to process"}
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
                  <div className="rounded-2xl border accent-border accent-soft-bg p-4 accent-border accent-soft-bg">
                    <h3 className="text-xs font-semibold tracking-wide accent-text uppercase accent-text">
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
                              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full accent-bg" />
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
                            className="tactile-press flex w-full items-start justify-between gap-3 rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-3.5 text-left hover:accent-border hover:accent-soft-bg dark:border-zinc-800 dark:bg-zinc-900/70 hover:accent-strong-border"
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
                          <span className="font-semibold accent-text accent-text">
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
