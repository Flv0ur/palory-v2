"use client";

import {
  startTransition,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import Link from "next/link";
import {
  ArrowRight,
  Award,
  Check,
  CheckCircle2,
  Clock,
  Flame,
  Flag,
  Layers,
  Loader2,
  Lock,
  Plus,
  RotateCw,
  Sparkles,
  Trash2,
  Trophy,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { GeminiDemandBanner } from "@/components/GeminiDemandBanner";
import { BottomSheet } from "@/components/BottomSheet";
import { useToast } from "@/components/ToastProvider";
import {
  MISC_CATEGORY,
  getClassDisplay,
  toLocalDateKey,
} from "@/lib/classUtils";
import { triggerHaptic } from "@/lib/haptics";
import { getAuthenticatedApiHeaders } from "@/lib/authenticatedApi";
import {
  fetchWithGeminiRetry,
  getAiErrorMessage,
  type GeminiDemandNotice,
} from "@/lib/gemini-client";
import {
  supabase,
  type ClassRecord,
  type SourceRecord,
  type StudyActivityItem,
  type StudyMatchingPair,
  type StudyPlanRecord,
  type StudyPlanStep,
} from "@/lib/supabase";

type AssessmentType = "Quiz" | "Unit Test";

interface LessonQueueItem {
  id: number;
  item: StudyActivityItem;
}

interface MatchingCard {
  pairIndex: number;
  label: string;
}

function defaultTestDateInput(): string {
  const d = new Date();
  d.setDate(d.getDate() + 5);
  return toLocalDateKey(d);
}

function formatShortDateYmd(ymd: string | undefined): string {
  if (!ymd) return "";
  const parts = ymd.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return ymd;
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function formatTestCountdown(
  testDateIso: string | null,
  todayKey: string
): string {
  if (!testDateIso || !todayKey) return "";
  const testKey = toLocalDateKey(testDateIso);
  const [ty, tm, td] = testKey.split("-").map(Number);
  const [ny, nm, nd] = todayKey.split("-").map(Number);
  const diffDays = Math.round(
    (Date.UTC(ty, tm - 1, td) - Date.UTC(ny, nm - 1, nd)) /
      (24 * 60 * 60 * 1000)
  );
  if (diffDays === 0) return "Test today";
  if (diffDays === 1) return "Test tomorrow";
  if (diffDays < 0) return "Past test date";
  return `${diffDays} days until test`;
}

function calculateStudyStreak(
  plans: StudyPlanRecord[],
  todayKey: string
): number {
  if (!todayKey) return 0;
  const activeDateKeys = new Set<string>();

  for (const plan of plans) {
    for (const step of plan.steps_json ?? []) {
      if (step.completed && step.completed_at) {
        activeDateKeys.add(toLocalDateKey(step.completed_at));
      }
    }
  }

  if (activeDateKeys.size === 0) return 0;

  const [year, month, day] = todayKey.split("-").map(Number);
  const today = new Date(year, month - 1, day);
  const yesterday = new Date(year, month - 1, day - 1);
  const yesterdayKey = toLocalDateKey(yesterday);

  // Streak is active if completed today or yesterday
  const cursor = new Date(today);
  if (!activeDateKeys.has(todayKey)) {
    if (!activeDateKeys.has(yesterdayKey)) {
      return 0;
    }
    cursor.setDate(cursor.getDate() - 1);
  }

  let streak = 0;
  while (activeDateKeys.has(toLocalDateKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function getObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function getText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeActivityItem(value: unknown): StudyActivityItem {
  const raw = getObject(value);
  const oldType = getText(raw.type).toLowerCase();
  if (oldType === "matching") {
    const pairs = Array.isArray(raw.pairs)
      ? raw.pairs
          .map((pair) => getObject(pair))
          .map((pair) => ({
            term: getText(pair.term),
            definition: getText(pair.definition),
          }))
          .filter((pair) => pair.term && pair.definition)
      : [];
    return {
      type: "matching",
      question: getText(raw.question) || "Match each term to its definition.",
      pairs,
    };
  }

  const isMultipleChoice =
    oldType === "multiple_choice" || oldType === "mcq";
  const legacyAnswer = getText(raw.answer) || getText(raw.back);
  const options = Array.isArray(raw.options)
    ? raw.options.map(getText).filter(Boolean).slice(0, 4)
    : [];
  const explanation =
    getText(raw.explanation) ||
    "This answer matches the key idea from your study notes.";

  if (isMultipleChoice) {
    const correctIndex =
      typeof raw.correctIndex === "number" &&
      Number.isInteger(raw.correctIndex) &&
      raw.correctIndex >= 0 &&
      raw.correctIndex < options.length
        ? raw.correctIndex
        : 0;
    while (options.length < 4) options.push(`Option ${options.length + 1}`);
    const answer =
      legacyAnswer ||
      options[correctIndex] ||
      "Review the key idea from your study notes.";
    if (!options.includes(answer)) options[0] = answer;

    return {
      type: "multiple_choice",
      question:
        getText(raw.question) ||
        getText(raw.front) ||
        "Which answer best describes this concept?",
      answer,
      options,
      explanation,
    };
  }

  return {
    type: "flashcard",
    question:
      getText(raw.question) ||
      getText(raw.front) ||
      "Review a key concept from this lesson.",
    answer:
      legacyAnswer ||
      explanation ||
      "Review your uploaded class notes for the complete answer.",
    options: [],
    explanation,
  };
}

function shuffle<T>(values: T[]): T[] {
  const shuffled = [...values];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [
      shuffled[swapIndex],
      shuffled[index],
    ];
  }
  return shuffled;
}

function getMatchingCards(pairs: StudyMatchingPair[]): {
  terms: MatchingCard[];
  definitions: MatchingCard[];
} {
  const cards = pairs.map((pair, pairIndex) => ({
    pairIndex,
    term: pair.term,
    definition: pair.definition,
  }));
  return {
    terms: shuffle(
      cards.map(({ pairIndex, term }) => ({ pairIndex, label: term }))
    ),
    definitions: shuffle(
      cards.map(({ pairIndex, definition }) => ({
        pairIndex,
        label: definition,
      }))
    ),
  };
}

function formatElapsedTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

function normalizeStudyPlan(plan: StudyPlanRecord): StudyPlanRecord {
  const rawSteps: unknown = plan.steps_json;
  const steps = Array.isArray(rawSteps) ? rawSteps : [];

  return {
    ...plan,
    steps_json: steps.map((value, index) => {
      const step = getObject(value);
      const rawItems = Array.isArray(step.items) ? step.items : [];
      return {
        day: typeof step.day === "number" ? step.day : index + 1,
        date: getText(step.date),
        title: getText(step.title) || `Day ${index + 1} Review`,
        focus:
          getText(step.focus) ||
          getText(step.description) ||
          "Practice the key ideas from this study day.",
        completed: step.completed === true,
        completed_at:
          typeof step.completed_at === "string" ? step.completed_at : null,
        score: typeof step.score === "number" ? step.score : undefined,
        accuracy_percent:
          typeof step.accuracy_percent === "number"
            ? step.accuracy_percent
            : undefined,
        xp_earned:
          typeof step.xp_earned === "number" ? step.xp_earned : undefined,
        items:
          rawItems.length > 0
            ? rawItems.map(normalizeActivityItem)
            : [
                {
                  type: "flashcard",
                  question: "Review a key idea from this study day.",
                  answer:
                    "This saved day has no cards yet. Generate a new study path to get a complete lesson.",
                  options: [],
                  explanation:
                    "Reviewing saved class material helps strengthen recall.",
                },
              ],
      };
    }),
  };
}

function getNodeOffsetPx(index: number): number {
  return Math.round(Math.sin(index * 0.95) * 56);
}

export default function StudyPage() {
  const { showToast } = useToast();

  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [studyPlans, setStudyPlans] = useState<StudyPlanRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [aiDemandNotice, setAiDemandNotice] =
    useState<GeminiDemandNotice | null>(null);

  const [activePlanId, setActivePlanId] = useState<string | null>(null);

  // Generator form state
  const [generatorSheetOpen, setGeneratorSheetOpen] = useState(false);
  const [genClassId, setGenClassId] = useState<string>("misc");
  const [genAssessmentType, setGenAssessmentType] =
    useState<AssessmentType>("Quiz");
  const [todayDate, setTodayDate] = useState("");
  const [genTestDate, setGenTestDate] = useState("");
  const [genCustomInstructions, setGenCustomInstructions] = useState("");
  const [generating, setGenerating] = useState(false);

  // Active lesson modal state
  const [sessionDayIndex, setSessionDayIndex] = useState<number | null>(null);
  const [itemIndex, setItemIndex] = useState(0);
  const [totalItemCount, setTotalItemCount] = useState(0);
  const [accuracyTotalUnits, setAccuracyTotalUnits] = useState(0);
  const [lessonQueue, setLessonQueue] = useState<LessonQueueItem[]>([]);
  const [flipped, setFlipped] = useState(false);
  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [mcqChecked, setMcqChecked] = useState(false);
  const [correctAnswersCount, setCorrectAnswersCount] = useState(0);
  const [pendingCompletionScore, setPendingCompletionScore] = useState<
    number | null
  >(null);
  const [xpEarned, setXpEarned] = useState(0);
  const [sessionFinished, setSessionFinished] = useState(false);
  const [savingProgress, setSavingProgress] = useState(false);
  const [deletingPlanId, setDeletingPlanId] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [retriedItemIds, setRetriedItemIds] = useState<Set<number>>(
    () => new Set()
  );
  const [matchingTerms, setMatchingTerms] = useState<MatchingCard[]>([]);
  const [matchingDefinitions, setMatchingDefinitions] = useState<
    MatchingCard[]
  >([]);
  const [selectedMatchingTerm, setSelectedMatchingTerm] = useState<
    number | null
  >(null);
  const [matchedPairIndexes, setMatchedPairIndexes] = useState<number[]>([]);
  const [failedMatchingPairIds, setFailedMatchingPairIds] = useState<
    Set<string>
  >(() => new Set());
  const [wrongMatch, setWrongMatch] = useState<{
    termIndex: number;
    definitionIndex: number;
  } | null>(null);
  const [matchingAdvancing, setMatchingAdvancing] = useState(false);

  useEffect(() => {
    const now = new Date();
    const currentDate = toLocalDateKey(now);
    startTransition(() => {
      setTodayDate(currentDate);
      setGenTestDate(defaultTestDateInput());
    });
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function fetchInitial() {
      const [classesRes, sourcesRes, plansRes] = await Promise.all([
        supabase
          .from("classes")
          .select("*")
          .order("created_at", { ascending: true }),
        supabase
          .from("sources")
          .select("id, class_id, title, file_type, summary, raw_text, created_at"),
        supabase
          .from("study_plans")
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
          setGenClassId(loadedClasses[0].id);
        }
      }

      if (!sourcesRes.error) {
        setSources((sourcesRes.data as SourceRecord[]) ?? []);
      }

      const loadedPlans = ((plansRes.data as StudyPlanRecord[]) ?? []).map(
        normalizeStudyPlan
      );
      if (plansRes.error) {
        showToast(
          `Could not load study plans: ${plansRes.error.message}`,
          "error"
        );
      } else {
        setStudyPlans(loadedPlans);
        if (loadedPlans.length > 0) {
          setActivePlanId(loadedPlans[0].id);
        }
      }

      setLoading(false);
    }

    fetchInitial();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const activePlan = useMemo(
    () => studyPlans.find((p) => p.id === activePlanId) ?? studyPlans[0] ?? null,
    [studyPlans, activePlanId]
  );

  const activeClassDisplay = useMemo(
    () => getClassDisplay(activePlan?.class_id ?? null, classes),
    [activePlan, classes]
  );

  const dayStreak = useMemo(
    () => calculateStudyStreak(studyPlans, todayDate),
    [studyPlans, todayDate]
  );

  const sourcesCountByClass = useMemo(() => {
    const map: Record<string, number> = { misc: 0 };
    for (const s of sources) {
      if (!s.class_id) map.misc += 1;
      else map[s.class_id] = (map[s.class_id] ?? 0) + 1;
    }
    return map;
  }, [sources]);

  const steps: StudyPlanStep[] = useMemo(
    () => (Array.isArray(activePlan?.steps_json) ? activePlan.steps_json : []),
    [activePlan]
  );

  const completedStepsCount = useMemo(
    () => steps.filter((s) => s.completed).length,
    [steps]
  );

  const firstUnlockedIndex = useMemo(() => {
    const idx = steps.findIndex((s) => !s.completed);
    return idx === -1 ? steps.length : idx;
  }, [steps]);

  const prepareMatchingExercise = (entry: LessonQueueItem | undefined) => {
    const item = entry?.item;
    if (item?.type === "matching") {
      const cards = getMatchingCards(item.pairs);
      setMatchingTerms(cards.terms);
      setMatchingDefinitions(cards.definitions);
    } else {
      setMatchingTerms([]);
      setMatchingDefinitions([]);
    }
    setSelectedMatchingTerm(null);
    setMatchedPairIndexes([]);
    setWrongMatch(null);
    setMatchingAdvancing(false);
  };

  const handleGenerateStudyPath = async (e: FormEvent) => {
    e.preventDefault();
    if (!genTestDate) {
      triggerHaptic("error");
      showToast("Pick your quiz or unit test date.", "error");
      return;
    }

    setGenerating(true);
    triggerHaptic("medium");

    try {
      const requestBody = JSON.stringify({
        classId: genClassId,
        assessmentType: genAssessmentType,
        testDate: genTestDate,
        localDate: todayDate || toLocalDateKey(new Date()),
        customInstructions: genCustomInstructions,
      });
      const res = await fetchWithGeminiRetry(
        async () =>
          fetch("/api/study-plan", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(await getAuthenticatedApiHeaders()),
            },
            body: requestBody,
          }),
        setAiDemandNotice
      );

      if (!res.ok) {
        setGenerating(false);
        showToast(
          await getAiErrorMessage(
            res,
            "Could not generate the study path. Please try again."
          ),
          "error"
        );
        return;
      }

      const payload = (await res.json().catch(() => null)) as {
        studyPlan?: StudyPlanRecord;
      } | null;

      if (!payload?.studyPlan) {
        setGenerating(false);
        showToast(
          "Could not generate the study path. Please try again.",
          "error"
        );
        return;
      }

      const created = normalizeStudyPlan(payload.studyPlan);
      setStudyPlans((prev) => [created, ...prev]);
      setActivePlanId(created.id);
      setGenerating(false);
      setGeneratorSheetOpen(false);
      triggerHaptic("upload");
      showToast(`Generated "${created.title}"!`, "success");
    } catch {
      setGenerating(false);
      setAiDemandNotice(null);
      showToast("Could not connect to Palory. Please try again.", "error");
    }
  };

  const handleDeletePlan = async (plan: StudyPlanRecord) => {
    triggerHaptic("heavy");
    setDeletingPlanId(plan.id);

    const { error } = await supabase
      .from("study_plans")
      .delete()
      .eq("id", plan.id);

    setDeletingPlanId(null);

    if (error) {
      showToast(`Could not delete study path: ${error.message}`, "error");
      return;
    }

    const remaining = studyPlans.filter((p) => p.id !== plan.id);
    setStudyPlans(remaining);
    if (activePlanId === plan.id) {
      setActivePlanId(remaining[0]?.id ?? null);
    }
    showToast(`Deleted "${plan.title}"`, "info");
  };

  const openLessonNode = (idx: number) => {
    const isUnlocked = idx <= firstUnlockedIndex;
    if (!isUnlocked) {
      triggerHaptic("warning");
      showToast(
        `Complete Day ${firstUnlockedIndex + 1} first to unlock Day ${idx + 1}!`,
        "info"
      );
      return;
    }

    triggerHaptic("pop");
    const items = (steps[idx]?.items ?? []).map(normalizeActivityItem);
    const queue = items.map((item, id) => ({ id, item }));
    const totalUnits = items.reduce(
      (count, item) =>
        count + (item.type === "matching" ? item.pairs.length : 1),
      0
    );
    setSessionDayIndex(idx);
    setItemIndex(0);
    setTotalItemCount(items.length);
    setAccuracyTotalUnits(totalUnits);
    setLessonQueue(queue);
    setFlipped(false);
    setSelectedOption(null);
    setMcqChecked(false);
    setCorrectAnswersCount(0);
    setPendingCompletionScore(null);
    setXpEarned(0);
    setElapsedSeconds(0);
    setRetriedItemIds(new Set());
    setFailedMatchingPairIds(new Set());
    prepareMatchingExercise(queue[0]);
    setSessionFinished(false);
  };

  useEffect(() => {
    if (sessionDayIndex === null) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !savingProgress) {
        setSessionDayIndex(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [sessionDayIndex, savingProgress]);

  useEffect(() => {
    if (
      sessionDayIndex === null ||
      sessionFinished
    ) {
      return;
    }
    const startedAt = performance.now();
    startTransition(() => setElapsedSeconds(0));
    const intervalId = window.setInterval(() => {
      setElapsedSeconds(Math.floor((performance.now() - startedAt) / 1000));
    }, 1000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [sessionDayIndex, sessionFinished]);

  useEffect(() => {
    if (!wrongMatch) return;
    const timeoutId = window.setTimeout(() => setWrongMatch(null), 600);
    return () => window.clearTimeout(timeoutId);
  }, [wrongMatch]);

  const currentStep =
    sessionDayIndex !== null ? (steps[sessionDayIndex] ?? null) : null;
  const currentItems = lessonQueue;
  const currentQueueItem = currentItems[0] ?? null;
  const currentItem = currentQueueItem?.item ?? null;

  const handleSelectMatchingTerm = (pairIndex: number) => {
    if (
      matchedPairIndexes.includes(pairIndex) ||
      matchingAdvancing ||
      currentItem?.type !== "matching"
    ) {
      return;
    }
    triggerHaptic("selection");
    setSelectedMatchingTerm((selected) =>
      selected === pairIndex ? null : pairIndex
    );
  };

  const handleSelectMatchingDefinition = (pairIndex: number) => {
    if (
      selectedMatchingTerm === null ||
      currentItem?.type !== "matching" ||
      matchedPairIndexes.includes(pairIndex) ||
      matchingAdvancing ||
      !currentQueueItem
    ) {
      return;
    }

    if (selectedMatchingTerm === pairIndex) {
      triggerHaptic("success");
      const nextMatched = [...matchedPairIndexes, pairIndex];
      setMatchedPairIndexes(nextMatched);
      const matchId = `${currentQueueItem.id}:${pairIndex}`;
      const firstTry = !failedMatchingPairIds.has(matchId);
      setSelectedMatchingTerm(null);

      if (nextMatched.length === currentItem.pairs.length) {
        setMatchingAdvancing(true);
        window.setTimeout(() => {
          void handleAdvanceItem(firstTry ? 1 : 0);
        }, 650);
      } else if (firstTry) {
        setCorrectAnswersCount((count) => count + 1);
      }
      return;
    }

    triggerHaptic("error");
    setFailedMatchingPairIds((failed) => {
      const next = new Set(failed);
      next.add(`${currentQueueItem.id}:${selectedMatchingTerm}`);
      next.add(`${currentQueueItem.id}:${pairIndex}`);
      return next;
    });
    setWrongMatch({
      termIndex: selectedMatchingTerm,
      definitionIndex: pairIndex,
    });
    setSelectedMatchingTerm(null);
  };

  const completeDayInSupabase = async (
    dayIdx: number,
    finalScore: number,
    finalXp: number,
    accuracyPercent: number
  ): Promise<boolean> => {
    if (!activePlan) return false;
    setSavingProgress(true);

    const updatedSteps = steps.map((step, i) =>
      i === dayIdx
        ? {
            ...step,
            completed: true,
            completed_at: step.completed_at || new Date().toISOString(),
            score: finalScore,
            accuracy_percent: accuracyPercent,
            xp_earned: finalXp,
          }
        : step
    );

    // Optimistic update
    setStudyPlans((prev) =>
      prev.map((p) =>
        p.id === activePlan.id ? { ...p, steps_json: updatedSteps } : p
      )
    );

    const { error } = await supabase
      .from("study_plans")
      .update({ steps_json: updatedSteps })
      .eq("id", activePlan.id);

    setSavingProgress(false);

    if (error) {
      setStudyPlans((prev) =>
        prev.map((plan) =>
          plan.id === activePlan.id ? { ...plan, steps_json: steps } : plan
        )
      );
      showToast(`Could not save progress: ${error.message}`, "error");
      return false;
    }

    triggerHaptic("upload");
    const unlockedNext = dayIdx + 1 < updatedSteps.length;
    showToast(
      unlockedNext
        ? `Day ${dayIdx + 1} complete! Day ${dayIdx + 2} unlocked.`
        : `Path complete! You crushed all ${updatedSteps.length} days!`,
      "success"
    );
    return true;
  };

  const handleAdvanceItem = async (firstTryCorrectUnits: number) => {
    const updatedScore =
      currentItems.length <= 1 && pendingCompletionScore !== null
        ? pendingCompletionScore
        : correctAnswersCount + firstTryCorrectUnits;

    if (currentItems.length <= 1) {
      if (sessionDayIndex === null) return;
      setPendingCompletionScore(updatedScore);
      const finalXp = 50 + updatedScore * 10;
      const accuracyPercent = accuracyTotalUnits
        ? Math.round((updatedScore / accuracyTotalUnits) * 100)
        : 0;
      const saved = await completeDayInSupabase(
        sessionDayIndex,
        updatedScore,
        finalXp,
        accuracyPercent
      );
      if (!saved) {
        setMatchingAdvancing(false);
        return;
      }
      setPendingCompletionScore(null);
      setCorrectAnswersCount(updatedScore);
      setItemIndex(totalItemCount);
      setLessonQueue([]);
      setXpEarned(finalXp);
      setSessionFinished(true);
      return;
    }

    triggerHaptic("pop");
    setCorrectAnswersCount(updatedScore);
    const nextQueue = currentItems.slice(1);
    setLessonQueue(nextQueue);
    setItemIndex((prev) => prev + 1);
    prepareMatchingExercise(nextQueue[0]);
    setFlipped(false);
    setSelectedOption(null);
    setMcqChecked(false);
  };

  const handlePracticeAgain = () => {
    if (!currentItem || !currentQueueItem) return;
    triggerHaptic("selection");
    setRetriedItemIds((retried) => new Set(retried).add(currentQueueItem.id));
    setLessonQueue((queue) => [...queue.slice(1), currentQueueItem]);
    setFlipped(false);
  };

  const handleCheckAnswer = () => {
    if (
      selectedOption === null ||
      !currentItem ||
      currentItem.type !== "multiple_choice"
    ) {
      return;
    }
    const isCorrect = currentItem.options[selectedOption] === currentItem.answer;
    setMcqChecked(true);
    triggerHaptic(isCorrect ? "success" : "error");
  };

  const handleSelectMcqOption = (optIdx: number) => {
    if (
      mcqChecked ||
      !currentItem ||
      currentItem.type !== "multiple_choice"
    ) {
      return;
    }
    setSelectedOption(optIdx);
    triggerHaptic("selection");
  };

  const selectedSourceCount = sourcesCountByClass[genClassId] ?? 0;

  const generatorForm = (
    <form onSubmit={handleGenerateStudyPath} className="space-y-4">
      <div className="space-y-1.5">
        <label
          htmlFor="study-class-select"
          className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
        >
          School Class
        </label>
        <select
          id="study-class-select"
          disabled={generating}
          value={genClassId}
          onChange={(e) => {
            triggerHaptic("selection");
            setGenClassId(e.target.value);
          }}
          className="w-full rounded-2xl border border-zinc-200 bg-white dark:bg-zinc-900 px-4 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:accent-strong-border focus:bg-white dark:focus:bg-zinc-800 focus:outline-none dark:border-zinc-700"
        >
          {classes.map((cls) => (
            <option key={cls.id} value={cls.id}>
              {cls.name} ({sourcesCountByClass[cls.id] ?? 0} saved summaries)
            </option>
          ))}
          <option value="misc">
            {MISC_CATEGORY.name} ({sourcesCountByClass.misc ?? 0} saved
            summaries)
          </option>
        </select>

        {selectedSourceCount === 0 && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400">
            This class has no saved summaries yet.{" "}
            <Link
              href="/upload"
              onClick={() => triggerHaptic("pop")}
              className="font-semibold underline"
            >
              Upload a file first
            </Link>{" "}
            so Gemini can build questions from your notes.
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
          Assessment Type
        </span>
        <div className="grid grid-cols-2 gap-2 rounded-2xl bg-zinc-100 p-1 dark:bg-zinc-900">
          {(["Quiz", "Unit Test"] as const).map((kind) => {
            const active = genAssessmentType === kind;
            return (
              <button
                key={kind}
                type="button"
                disabled={generating}
                onClick={() => {
                  triggerHaptic("pop");
                  setGenAssessmentType(kind);
                }}
                className={`tactile-press rounded-xl py-2 text-xs font-semibold transition-all ${
                  active
                    ? "bg-white accent-text shadow-xs dark:bg-zinc-800 accent-text"
                    : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                }`}
              >
                {kind}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="study-test-date"
          className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
        >
          Test Date
        </label>
        <input
          id="study-test-date"
          type="date"
          disabled={generating}
          value={genTestDate}
          min={todayDate || undefined}
          onChange={(e) => {
            triggerHaptic("selection");
            setGenTestDate(e.target.value);
          }}
          className="w-full rounded-2xl border border-zinc-200 bg-white dark:bg-zinc-900 px-4 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:accent-strong-border focus:bg-white dark:focus:bg-zinc-800 focus:outline-none dark:border-zinc-700"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="study-custom-instructions"
          className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
        >
          Custom Focus &amp; Instructions
        </label>
        <textarea
          id="study-custom-instructions"
          disabled={generating}
          value={genCustomInstructions}
          onChange={(e) => setGenCustomInstructions(e.target.value)}
          placeholder="Tell Gemini what to focus on — e.g., “Focus on chapters 4–5 formulas, make multiple-choice questions harder, include step-by-step explanations”"
          rows={3}
          className="w-full resize-y rounded-2xl border border-zinc-200 bg-white px-4 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-500 focus:accent-strong-border focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
        />
      </div>

      {generating && (
        <div className="animate-pop-in space-y-2 rounded-2xl border accent-border accent-soft-bg p-3.5 accent-border accent-soft-bg">
          <div className="flex items-center gap-2 text-xs font-semibold accent-text accent-text">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>
              Building 7-10 progressive lessons with 8-10 exercises each...
            </span>
          </div>
          <div className="relative h-1.5 overflow-hidden rounded-full accent-soft-bg accent-soft-bg">
            <div className="animate-shimmer absolute inset-y-0 left-0 w-1/2 rounded-full bg-gradient-to-r from-transparent via-[var(--accent-primary)] to-transparent via-[var(--accent-primary)]" />
          </div>
        </div>
      )}

      <button
        type="submit"
        disabled={generating}
        className="tactile-press flex w-full items-center justify-center gap-2 rounded-2xl accent-bg px-5 py-3 text-sm font-semibold text-white shadow-sm accent-shadow hover:accent-hover-bg disabled:opacity-60"
      >
        {generating ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Sparkles className="h-4 w-4" />
        )}
        <span>{generating ? "Generating Path..." : "Generate Study Path"}</span>
      </button>
    </form>
  );

  return (
    <div className="space-y-6 pb-28">
      <GeminiDemandBanner notice={aiDemandNotice} />

      {/* Header with Live Streak Badge */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Study
          </h1>
          <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
            Daily lessons with flashcards, quizzes, and matching practice.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div
            key={dayStreak}
            className={`animate-check-pop inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold shadow-2xs ${
              dayStreak > 0
                ? "border-amber-500/30 bg-amber-50 text-amber-700 dark:border-amber-500/35 dark:bg-amber-950/50 dark:text-amber-300"
                : "border-zinc-200 bg-white text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
            }`}
          >
            <Flame
              className={`h-4 w-4 ${
                dayStreak > 0
                  ? "fill-amber-500 text-amber-500"
                  : "text-zinc-400"
              }`}
            />
            <span>
              {dayStreak} Day Streak
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              setGeneratorSheetOpen(true);
            }}
            className="tactile-press inline-flex items-center gap-1.5 rounded-full accent-bg px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm accent-shadow hover:accent-hover-bg"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Path</span>
          </button>
        </div>
      </div>

      {/* Main Content */}
      {loading ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-zinc-200/70 bg-white/80 py-16 dark:border-zinc-800 dark:bg-zinc-900/50">
          <Loader2 className="h-6 w-6 animate-spin accent-text" />
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Loading your study paths...
          </p>
        </div>
      ) : !activePlan ? (
        <div className="animate-pop-in mx-auto max-w-lg rounded-3xl border border-zinc-200/85 bg-white p-6 shadow-xs sm:p-8 dark:border-zinc-800 dark:bg-zinc-900/80">
          <div className="mb-5 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[var(--accent-primary)] to-[var(--accent-hover)] text-white shadow-sm accent-shadow">
              <Trophy className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                Create Your First Study Path
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Pick a class, choose Quiz or Unit Test, and set your test date.
              </p>
            </div>
          </div>
          {generatorForm}
        </div>
      ) : (
        <div className="space-y-6">
          {/* Active Study Plan Banner */}
          <div className="animate-pop-in flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-zinc-200/85 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/80">
            <div className="flex min-w-0 items-center gap-3.5">
              <div
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-white shadow-sm"
                style={{ backgroundColor: activeClassDisplay.color }}
              >
                <Layers className="h-5.5 w-5.5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: activeClassDisplay.color }}
                    />
                    {activeClassDisplay.name}
                  </span>
                  {activePlan.test_date && (
                    <span className="rounded-full accent-soft-bg px-2.5 py-0.5 text-[11px] font-semibold accent-text accent-soft-bg accent-text">
                      {formatTestCountdown(activePlan.test_date, todayDate)}
                    </span>
                  )}
                </div>
                <h2 className="mt-1 truncate text-lg font-semibold text-zinc-900 dark:text-zinc-50">
                  {activePlan.title}
                </h2>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="text-right">
                <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {completedStepsCount} / {steps.length} Days
                </p>
                <div className="mt-1.5 h-2 w-28 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                  <div
                    className="h-full rounded-full transition-all duration-500 ease-[cubic-bezier(0.22,1.35,0.36,1)]"
                    style={{
                      width: `${
                        steps.length > 0
                          ? Math.round((completedStepsCount / steps.length) * 100)
                          : 0
                      }%`,
                      backgroundColor: activeClassDisplay.color,
                    }}
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={deletingPlanId === activePlan.id}
                onClick={() => handleDeletePlan(activePlan)}
                aria-label={`Delete "${activePlan.title}"`}
                className="tactile-press inline-flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-200 text-zinc-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:border-zinc-800 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
              >
                {deletingPlanId === activePlan.id ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {/* Duolingo-Style Winding Path */}
          <div className="relative mx-auto flex max-w-md flex-col items-center py-6">
            {steps.map((step, idx) => {
              const offset = getNodeOffsetPx(idx);
              const nextOffset =
                idx + 1 < steps.length ? getNodeOffsetPx(idx + 1) : 0;
              const isCompleted = Boolean(step.completed);
              const isCurrent = idx === firstUnlockedIndex;
              const isLocked = idx > firstUnlockedIndex;

              return (
                <div
                  key={`${activePlan.id}-day-${idx}`}
                  className="relative flex w-full flex-col items-center"
                >
                  {/* Node + Label */}
                  <div
                    style={{
                      transform: `translateX(${offset}px)`,
                      animationDelay: `${Math.min(idx * 45, 320)}ms`,
                    }}
                    className="animate-pop-in relative z-10 flex flex-col items-center"
                  >
                    {isCurrent && (
                      <div className="animate-float-pulse mb-2 rounded-full bg-zinc-900 px-3 py-1 text-[10px] font-bold tracking-wider text-white uppercase shadow-md dark:bg-zinc-100 dark:text-zinc-900">
                        Start Day {idx + 1}
                      </div>
                    )}

                    <div className="relative">
                      {isCurrent && (
                        <span
                          aria-hidden="true"
                          className="absolute -inset-2.5 animate-pulse rounded-full opacity-25"
                          style={{ backgroundColor: activeClassDisplay.color }}
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => openLessonNode(idx)}
                        aria-label={`Day ${idx + 1}: ${step.title}`}
                        className={`relative flex h-20 w-20 items-center justify-center rounded-full border-b-[6px] transition-all duration-200 ease-[cubic-bezier(0.22,1.35,0.36,1)] active:translate-y-[4px] active:border-b-0 ${
                          isLocked
                            ? "cursor-not-allowed border-zinc-300 bg-zinc-200 text-zinc-400 dark:border-zinc-800 dark:bg-zinc-800/80 dark:text-zinc-500"
                            : "cursor-pointer text-white shadow-lg hover:scale-105"
                        }`}
                        style={
                          !isLocked
                            ? isCompleted
                              ? {
                                  backgroundColor: "#10b981",
                                  borderColor: "#047857",
                                }
                              : {
                                  backgroundColor: activeClassDisplay.color,
                                  borderColor: "rgba(0,0,0,0.28)",
                                }
                            : undefined
                        }
                      >
                        {isCompleted ? (
                          <Check className="h-8 w-8" strokeWidth={3} />
                        ) : isLocked ? (
                          <Lock className="h-6 w-6" strokeWidth={2.2} />
                        ) : (
                          <Sparkles className="h-8 w-8" strokeWidth={2.2} />
                        )}
                      </button>
                    </div>

                    {/* Step Caption Pill */}
                    <button
                      type="button"
                      onClick={() => openLessonNode(idx)}
                      className={`tactile-press mt-2.5 max-w-[210px] rounded-2xl border px-3.5 py-2 text-center shadow-2xs ${
                        isLocked
                          ? "border-zinc-200/70 bg-zinc-50/70 text-zinc-400 dark:border-zinc-800/70 dark:bg-zinc-900/40 dark:text-zinc-500"
                          : "border-zinc-200/90 bg-white text-zinc-800 hover:accent-border dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                      }`}
                    >
                      <p className="text-[10px] font-semibold tracking-wide text-zinc-400 uppercase dark:text-zinc-500">
                        Day {idx + 1}
                        {step.date ? ` · ${formatShortDateYmd(step.date)}` : ""}
                                        {isCompleted &&
                                        typeof step.accuracy_percent === "number"
                                          ? ` · ${step.accuracy_percent}%`
                          : ""}
                      </p>
                      <p className="mt-0.5 line-clamp-1 text-xs font-semibold">
                        {step.title}
                      </p>
                    </button>
                  </div>

                  {/* Curved SVG Path Connector to Next Node */}
                  <svg
                    aria-hidden="true"
                    viewBox="-140 0 280 64"
                    className="pointer-events-none h-14 w-[280px] overflow-visible"
                  >
                    <path
                      d={`M ${offset} 0 C ${offset} 32, ${nextOffset} 32, ${nextOffset} 64`}
                      fill="none"
                      stroke={isCompleted ? "#10b981" : "currentColor"}
                      strokeWidth="4"
                      strokeDasharray={isCompleted ? undefined : "7 7"}
                      strokeLinecap="round"
                      className={
                        isCompleted
                          ? "opacity-75"
                          : "text-zinc-200 dark:text-zinc-800"
                      }
                    />
                  </svg>
                </div>
              );
            })}

            {/* Final Test Day Trophy Node */}
            <div className="animate-pop-in flex flex-col items-center">
              <div
                className={`flex h-20 w-20 items-center justify-center rounded-full border-b-[6px] shadow-md ${
                  completedStepsCount === steps.length && steps.length > 0
                    ? "border-amber-600 bg-amber-400 text-amber-950"
                    : "border-zinc-300 bg-zinc-100 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
                }`}
              >
                <Flag className="h-7 w-7" />
              </div>
              <div className="mt-2.5 rounded-2xl border border-zinc-200/80 bg-white px-4 py-2 text-center shadow-2xs dark:border-zinc-800 dark:bg-zinc-900">
                <p className="text-[10px] font-semibold tracking-wide accent-text uppercase accent-text">
                  Goal
                </p>
                <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  Test Day
                  {activePlan.test_date
                    ? ` · ${formatShortDateYmd(toLocalDateKey(activePlan.test_date))}`
                    : ""}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bottom-Anchored Study Path Switcher & Generator Dock */}
      {studyPlans.length > 0 && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(82px+env(safe-area-inset-bottom))] z-40 px-3 sm:bottom-[calc(88px+env(safe-area-inset-bottom))]">
          <div className="pointer-events-auto mx-auto flex max-w-4xl items-center gap-2 rounded-3xl border border-zinc-200/85 bg-white/92 p-2.5 shadow-[0_10px_38px_-10px_rgba(0,0,0,0.18)] backdrop-blur-2xl dark:border-zinc-800/90 dark:bg-zinc-900/92 dark:shadow-[0_12px_40px_-10px_rgba(0,0,0,0.68)]">
            <div className="no-scrollbar flex flex-1 items-center gap-1.5 overflow-x-auto">
              {studyPlans.map((plan) => {
                const selected = activePlan?.id === plan.id;
                const cls = getClassDisplay(plan.class_id, classes);
                const planSteps = Array.isArray(plan.steps_json)
                  ? plan.steps_json
                  : [];
                const done = planSteps.filter((s) => s.completed).length;

                return (
                  <button
                    key={plan.id}
                    type="button"
                    onClick={() => {
                      triggerHaptic("pop");
                      setActivePlanId(plan.id);
                    }}
                    className={`tactile-press inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium transition-all ${
                      selected
                        ? "bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900"
                        : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200/80 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/20"
                      style={{ backgroundColor: cls.color }}
                    />
                    <span className="max-w-[140px] truncate">{plan.title}</span>
                    <span className="opacity-65">
                      {done}/{planSteps.length}
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                setGeneratorSheetOpen(true);
              }}
              className="tactile-press inline-flex shrink-0 items-center gap-1.5 rounded-2xl accent-bg px-3.5 py-2 text-xs font-semibold text-white shadow-sm accent-shadow hover:accent-hover-bg"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Path</span>
            </button>
          </div>
        </div>
      )}

      {/* Generate Study Path Bottom Sheet */}
      <BottomSheet
        open={generatorSheetOpen}
        onClose={() => {
          if (!generating) setGeneratorSheetOpen(false);
        }}
        title="Generate Study Path"
        subtitle="Create a daily Duolingo-style path from your saved class summaries."
      >
        {generatorForm}
      </BottomSheet>

      {sessionDayIndex !== null && currentStep && (
        <div className="fixed inset-0 z-50 flex flex-col bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
          <header className="w-full border-b border-zinc-200/80 bg-white/90 px-4 pb-4 pt-[max(1rem,env(safe-area-inset-top))] backdrop-blur-xl dark:border-zinc-800 dark:bg-zinc-950/90 sm:px-8">
            <div className="mx-auto max-w-3xl">
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  disabled={savingProgress}
                  onClick={() => setSessionDayIndex(null)}
                  aria-label="Exit lesson"
                  className="tactile-press flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
                <div className="min-w-0 flex-1 text-center">
                  <p className="truncate text-sm font-bold">
                    Day {sessionDayIndex + 1} · {currentStep.title}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {currentStep.focus}
                  </p>
                </div>
                <div className="w-14 shrink-0 text-right text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                  <p>{formatElapsedTime(elapsedSeconds)}</p>
                  <p className="mt-0.5">
                    {sessionFinished
                      ? `${totalItemCount}/${totalItemCount}`
                      : `${Math.min(itemIndex + 1, totalItemCount)}/${totalItemCount}`}
                  </p>
                </div>
              </div>
              <div
                role="progressbar"
                aria-label="Lesson progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={
                  sessionFinished
                    ? 100
                    : Math.round(
                        (itemIndex / Math.max(1, totalItemCount)) * 100
                      )
                }
                className="mt-4 h-3 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"
              >
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[var(--accent-primary)] via-[var(--accent-primary)] to-emerald-400 transition-[width] duration-500 ease-[cubic-bezier(0.22,1.35,0.36,1)]"
                  style={{
                    width: `${
                      sessionFinished
                        ? 100
                        : Math.round(
                            (itemIndex / Math.max(1, totalItemCount)) * 100
                          )
                    }%`,
                  }}
                />
              </div>
            </div>
          </header>

          <main className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4 py-6 sm:px-8">
            {sessionFinished ? (
              <div className="animate-pop-in w-full max-w-lg space-y-6 text-center">
                <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-[2rem] bg-gradient-to-br from-amber-300 via-orange-400 to-rose-500 text-white shadow-xl shadow-orange-500/25">
                  <Award className="animate-check-pop h-12 w-12" />
                </div>
                <div>
                  <p className="text-xs font-bold tracking-[0.2em] text-emerald-600 uppercase dark:text-emerald-400">
                    Lesson complete
                  </p>
                  <h2 className="mt-2 text-3xl font-black tracking-tight sm:text-4xl">
                    Lesson Complete!
                  </h2>
                  <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
                    Your progress is saved. The next path node is unlocked.
                  </p>
                </div>
                <div className="grid grid-cols-3 gap-2 sm:gap-3">
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/40">
                    <CheckCircle2 className="mx-auto h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                    <p className="mt-2 text-xl font-black text-emerald-700 dark:text-emerald-300">
                      {accuracyTotalUnits
                        ? Math.round(
                            (correctAnswersCount / accuracyTotalUnits) * 100
                          )
                        : 0}
                      %
                    </p>
                    <p className="mt-1 text-[10px] font-bold text-emerald-700/70 dark:text-emerald-300/70">
                      Accuracy
                    </p>
                  </div>
                  <div className="rounded-2xl border accent-border accent-soft-bg p-3 accent-border accent-soft-bg">
                    <Clock className="mx-auto h-5 w-5 accent-text accent-text" />
                    <p className="mt-2 text-xl font-black accent-text accent-text">
                      {formatElapsedTime(elapsedSeconds)}
                    </p>
                    <p className="mt-1 text-[10px] font-bold accent-text accent-text">
                      Time Taken
                    </p>
                  </div>
                  <div className="rounded-2xl border border-amber-300/70 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/40">
                    <Zap className="mx-auto h-5 w-5 fill-amber-400 text-amber-500" />
                    <p className="mt-2 text-xl font-black text-amber-800 dark:text-amber-200">
                      +{xpEarned}
                    </p>
                    <p className="mt-1 text-[10px] font-bold text-amber-800/70 dark:text-amber-200/70">
                      XP Earned
                    </p>
                  </div>
                </div>
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("pop");
                      setSessionDayIndex(null);
                    }}
                    className="tactile-press inline-flex w-full items-center justify-center gap-2 rounded-2xl accent-bg px-5 py-3.5 text-sm font-bold text-white shadow-md accent-shadow hover:accent-hover-bg"
                  >
                    <ArrowRight className="h-4 w-4" />
                    <span>Back to Study Path</span>
                  </button>
                </div>
              </div>
            ) : currentItem?.type === "flashcard" ? (
              <div key={`${itemIndex}-${currentItem.question}`} className="animate-pop-in w-full max-w-2xl">
                <div className="mb-4 flex justify-center">
                  <span className="inline-flex items-center gap-2 rounded-full accent-soft-bg px-3 py-1.5 text-xs font-bold accent-text accent-soft-bg accent-text">
                    <RotateCw className="h-3.5 w-3.5" />
                    Flashcard
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("pop");
                    setFlipped((value) => !value);
                  }}
                  aria-label={flipped ? "Show question" : "Reveal answer"}
                  className={`tactile-card flex min-h-[min(52vh,380px)] w-full flex-col items-center justify-center rounded-[2rem] border p-8 text-center shadow-xl ${
                    flipped
                      ? "border-emerald-300 bg-gradient-to-br from-emerald-50 to-white dark:border-emerald-800 dark:from-emerald-950/50 dark:to-zinc-900"
                      : "border-zinc-200 bg-white hover:accent-border dark:border-zinc-800 dark:bg-zinc-900"
                  }`}
                >
                  <span className="text-[11px] font-extrabold tracking-[0.2em] text-zinc-400 uppercase">
                    {flipped ? "Answer" : "Question"}
                  </span>
                  <p className="mt-5 max-w-xl text-xl leading-relaxed font-semibold sm:text-2xl">
                    {flipped ? currentItem.answer : currentItem.question}
                  </p>
                  <span className="mt-7 text-xs text-zinc-400">
                    Tap card to {flipped ? "see question" : "flip and reveal answer"}
                  </span>
                </button>
              </div>
            ) : currentItem?.type === "multiple_choice" ? (
              <div key={`${itemIndex}-${currentItem.question}`} className="animate-pop-in w-full max-w-2xl">
                <div className="mb-5 flex justify-center">
                  <span className="inline-flex items-center gap-2 rounded-full accent-soft-bg px-3 py-1.5 text-xs font-bold accent-text accent-soft-bg accent-text">
                    <Sparkles className="h-3.5 w-3.5" />
                    Multiple Choice
                  </span>
                </div>
                <h2 className="mb-6 text-center text-xl leading-relaxed font-bold sm:text-2xl">
                  {currentItem.question}
                </h2>
                <div className="space-y-3">
                  {currentItem.options.map((option, optionIndex) => {
                    const isSelected = selectedOption === optionIndex;
                    const isCorrect =
                      option === currentItem.answer && mcqChecked;
                    const isWrongSelection =
                      mcqChecked && isSelected && !isCorrect;
                    const style = isCorrect
                      ? "border-emerald-500 bg-emerald-50 text-emerald-900 ring-2 ring-emerald-500/20 dark:bg-emerald-950/50 dark:text-emerald-100"
                      : isWrongSelection
                        ? "border-rose-500 bg-rose-50 text-rose-900 ring-2 ring-rose-500/20 dark:bg-rose-950/50 dark:text-rose-100"
                        : isSelected
                          ? "accent-strong-border accent-soft-bg accent-text ring-2 accent-ring accent-soft-bg accent-text"
                          : "border-zinc-200 bg-white text-zinc-800 hover:accent-border dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200";
                    return (
                      <button
                        key={`${option}-${optionIndex}`}
                        type="button"
                        disabled={mcqChecked}
                        onClick={() => handleSelectMcqOption(optionIndex)}
                        className={`tactile-press flex w-full items-center gap-3 rounded-2xl border px-4 py-4 text-left text-sm font-semibold transition-colors sm:px-5 ${style}`}
                      >
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/80 text-xs font-black text-zinc-500 ring-1 ring-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700">
                          {String.fromCharCode(65 + optionIndex)}
                        </span>
                        <span className="flex-1">{option}</span>
                        {isCorrect && (
                          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        )}
                        {isWrongSelection && (
                          <XCircle className="h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : currentItem?.type === "matching" ? (
              <div
                key={`${currentQueueItem?.id}-${currentItem.question}`}
                className="animate-pop-in w-full max-w-3xl"
              >
                <div className="mb-5 text-center">
                  <span className="inline-flex items-center gap-2 rounded-full accent-soft-bg px-3 py-1.5 text-xs font-bold accent-text accent-soft-bg accent-text">
                    <Layers className="h-3.5 w-3.5" />
                    Matching · {matchedPairIndexes.length}/{currentItem.pairs.length}
                  </span>
                  <h2 className="mt-4 text-xl leading-relaxed font-bold sm:text-2xl">
                    {currentItem.question}
                  </h2>
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                    Select a term, then tap its matching definition.
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-5">
                  <div className="space-y-2.5">
                    <p className="px-1 text-[10px] font-extrabold tracking-[0.16em] text-zinc-400 uppercase">
                      Terms
                    </p>
                    {matchingTerms.map((card) => {
                      const matched = matchedPairIndexes.includes(
                        card.pairIndex
                      );
                      const isSelected =
                        selectedMatchingTerm === card.pairIndex;
                      const isWrong =
                        wrongMatch?.termIndex === card.pairIndex;
                      const colorClass = matched
                        ? "border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                        : isWrong
                          ? "animate-check-pop border-rose-500 bg-rose-50 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                          : isSelected
                            ? "accent-strong-border accent-soft-bg accent-text ring-2 accent-ring accent-soft-bg accent-text"
                            : "border-zinc-200 bg-white text-zinc-800 hover:accent-border dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200";
                      return (
                        <button
                          key={card.pairIndex}
                          type="button"
                          disabled={matched || matchingAdvancing}
                          onClick={() =>
                            handleSelectMatchingTerm(card.pairIndex)
                          }
                          className={`tactile-press min-h-16 w-full rounded-2xl border px-3 py-3 text-left text-xs font-semibold transition-colors sm:px-4 sm:text-sm ${colorClass}`}
                        >
                          {card.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="space-y-2.5">
                    <p className="px-1 text-[10px] font-extrabold tracking-[0.16em] text-zinc-400 uppercase">
                      Definitions
                    </p>
                    {matchingDefinitions.map((card) => {
                      const matched = matchedPairIndexes.includes(
                        card.pairIndex
                      );
                      const isWrong =
                        wrongMatch?.definitionIndex === card.pairIndex;
                      const colorClass = matched
                        ? "border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                        : isWrong
                          ? "animate-check-pop border-rose-500 bg-rose-50 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                          : "border-zinc-200 bg-white text-zinc-800 hover:accent-border dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200";
                      return (
                        <button
                          key={card.pairIndex}
                          type="button"
                          disabled={
                            selectedMatchingTerm === null ||
                            matched ||
                            matchingAdvancing
                          }
                          onClick={() =>
                            handleSelectMatchingDefinition(card.pairIndex)
                          }
                          className={`tactile-press min-h-16 w-full rounded-2xl border px-3 py-3 text-left text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-70 sm:px-4 sm:text-sm ${colorClass}`}
                        >
                          {card.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {pendingCompletionScore !== null &&
                  currentItems.length === 1 && (
                    <button
                      type="button"
                      disabled={savingProgress}
                      onClick={() => handleAdvanceItem(0)}
                      className="tactile-press mt-5 w-full rounded-2xl accent-bg px-5 py-3.5 text-sm font-bold text-white disabled:opacity-60"
                    >
                      {savingProgress ? "Saving progress..." : "Retry saving completion"}
                    </button>
                  )}
              </div>
            ) : null}
          </main>

          {!sessionFinished && currentItem?.type === "flashcard" && (
            <footer className="border-t border-zinc-200/80 bg-white/95 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 backdrop-blur-xl dark:border-zinc-800 dark:bg-zinc-950/95 sm:px-8">
              <div className="mx-auto flex max-w-2xl gap-3">
                {!flipped ? (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("pop");
                      setFlipped(true);
                    }}
                    className="tactile-press flex w-full items-center justify-center gap-2 rounded-2xl accent-bg px-5 py-3.5 text-sm font-bold text-white hover:accent-hover-bg"
                  >
                    <RotateCw className="h-4 w-4" />
                    Flip to reveal
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handlePracticeAgain}
                      className="tactile-press flex-1 rounded-2xl border-2 border-zinc-200 bg-white px-4 py-3.5 text-sm font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      Practice again
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleAdvanceItem(
                          currentQueueItem &&
                            !retriedItemIds.has(currentQueueItem.id)
                            ? 1
                            : 0
                        )
                      }
                      disabled={savingProgress}
                      className="tactile-press flex-1 rounded-2xl bg-emerald-600 px-4 py-3.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-60"
                    >
                      Got it
                    </button>
                  </>
                )}
              </div>
            </footer>
          )}

          {!sessionFinished && currentItem?.type === "multiple_choice" && (
            <footer
              className={`border-t px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 ${
                mcqChecked
                  ? currentItem.options[selectedOption ?? -1] ===
                    currentItem.answer
                    ? "border-emerald-300 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/80"
                    : "border-rose-300 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/80"
                  : "border-zinc-200/80 bg-white/95 backdrop-blur-xl dark:border-zinc-800 dark:bg-zinc-950/95"
              }`}
            >
              <div className="mx-auto max-w-2xl">
                {mcqChecked ? (
                  <div className="animate-pop-in space-y-3">
                    <div className="flex items-center gap-2 text-sm font-extrabold">
                      {currentItem.options[selectedOption ?? -1] ===
                      currentItem.answer ? (
                        <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <XCircle className="h-5 w-5 text-rose-600 dark:text-rose-400" />
                      )}
                      <span>
                        {currentItem.options[selectedOption ?? -1] ===
                        currentItem.answer
                          ? "Correct!"
                          : "Not quite"}
                      </span>
                    </div>
                    <p className="text-sm leading-relaxed">
                      <strong>Answer:</strong> {currentItem.answer}
                    </p>
                    <p className="text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                      {currentItem.explanation}
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        handleAdvanceItem(
                          currentItem.options[selectedOption ?? -1] ===
                            currentItem.answer
                            ? 1
                            : 0
                        )
                      }
                      disabled={savingProgress}
                      className="tactile-press flex w-full items-center justify-center gap-2 rounded-2xl accent-bg px-5 py-3.5 text-sm font-bold text-white shadow-sm hover:accent-hover-bg disabled:opacity-60"
                    >
                      {savingProgress ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <ArrowRight className="h-4 w-4" />
                      )}
                      <span>
                        {currentItems.length === 1
                          ? "Complete Day"
                          : "Continue"}
                      </span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={selectedOption === null}
                    onClick={handleCheckAnswer}
                    className="tactile-press flex w-full items-center justify-center rounded-2xl accent-bg px-5 py-3.5 text-sm font-bold text-white shadow-sm hover:accent-hover-bg disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    Check
                  </button>
                )}
              </div>
            </footer>
          )}
        </div>
      )}
    </div>
  );
}
