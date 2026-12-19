import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import {
  type SourceRecord,
  type StudyActivityItem,
  type StudyPlanStep,
} from "@/lib/supabase";
import { getAuthenticatedSupabase } from "@/lib/serverSupabase";
import {
  callGeminiSafely,
  geminiHighDemandResponse,
} from "@/lib/gemini-limiter";

type AssessmentType = "Quiz" | "Unit Test";

interface RawGeminiItem {
  type?: string;
  question?: string;
  answer?: string;
  options?: string[];
  explanation?: string;
  pairs?: Array<{ term?: string; definition?: string }>;
}

interface RawGeminiDay {
  day?: number;
  title?: string;
  focus?: string;
  items?: RawGeminiItem[];
}

interface RawGeminiPlan {
  planTitle?: string;
  days?: RawGeminiDay[];
}

function parseYmdUtc(ymd: string): Date | null {
  const parts = ymd.trim().split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const [y, m, d] = parts;
  return new Date(Date.UTC(y, m - 1, d));
}

function formatYmdUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function computeStudyDates(
  todayYmd: string,
  testYmd: string
): { dates: string[]; error?: string } {
  const today = parseYmdUtc(todayYmd);
  const test = parseYmdUtc(testYmd);
  if (!today || !test) {
    return { dates: [], error: "Please provide a valid test date." };
  }

  const diffDays = Math.round(
    (test.getTime() - today.getTime()) / (24 * 60 * 60 * 1000)
  );

  if (diffDays < 0) {
    return {
      dates: [],
      error: "Please choose a test date that is today or in the future.",
    };
  }

  const availableDays = Math.max(1, diffDays);
  const stepCount = Math.min(10, Math.max(7, availableDays));
  const lastStudyOffset = Math.max(0, diffDays - 1);
  const dates: string[] = [];
  for (let i = 0; i < stepCount; i += 1) {
    const offset =
      stepCount === 1
        ? 0
        : Math.round((i * lastStudyOffset) / (stepCount - 1));
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() + offset);
    dates.push(formatYmdUtc(d));
  }
  return { dates };
}

function requireText(value: string | undefined, field: string): string {
  const text = value?.trim() ?? "";
  if (!text) throw new Error(`Gemini returned a study item with an empty ${field}.`);
  return text;
}

function normalizeItems(rawItems: RawGeminiItem[] | undefined): StudyActivityItem[] {
  if (!rawItems || rawItems.length < 8 || rawItems.length > 10) {
    throw new Error("Gemini must return 8 to 10 exercises for each study step.");
  }

  const types = new Set(rawItems.map((item) => item.type));
  for (const requiredType of ["flashcard", "multiple_choice", "matching"]) {
    if (!types.has(requiredType)) {
      throw new Error(`Gemini did not include a ${requiredType} exercise.`);
    }
  }

  return rawItems.map((item, index) => {
    const itemLabel = `study item ${index + 1}`;
    if (item.type === "matching") {
      const pairs = item.pairs ?? [];
      if (pairs.length < 4 || pairs.length > 5) {
        throw new Error(`${itemLabel} must include 4 to 5 matching pairs.`);
      }

      const normalizedPairs = pairs.map((pair, pairIndex) => ({
        term: requireText(pair.term, `${itemLabel} pair ${pairIndex + 1} term`),
        definition: requireText(
          pair.definition,
          `${itemLabel} pair ${pairIndex + 1} definition`
        ),
      }));
      if (
        new Set(normalizedPairs.map((pair) => pair.term)).size !==
          normalizedPairs.length ||
        new Set(normalizedPairs.map((pair) => pair.definition)).size !==
          normalizedPairs.length
      ) {
        throw new Error(`${itemLabel} must have unique terms and definitions.`);
      }

      return {
        type: "matching",
        question: requireText(item.question, `${itemLabel} question`),
        pairs: normalizedPairs,
      };
    }

    const question = requireText(item.question, `${itemLabel} question`);
    const answer = requireText(item.answer, `${itemLabel} answer`);
    const explanation = requireText(
      item.explanation,
      `${itemLabel} explanation`
    );

    if (item.type === "flashcard") {
      if ((item.options ?? []).length !== 0) {
        throw new Error(`${itemLabel} flashcards must not include options.`);
      }
      return {
        type: "flashcard",
        question,
        answer,
        options: [],
        explanation,
      };
    }

    if (item.type === "multiple_choice") {
      const options = item.options?.map((option) => option.trim()) ?? [];
      if (
        options.length !== 4 ||
        options.some((option) => !option) ||
        new Set(options).size !== 4 ||
        !options.includes(answer)
      ) {
        throw new Error(
          `${itemLabel} multiple-choice questions need four unique choices, including the answer.`
        );
      }
      return {
        type: "multiple_choice",
        question,
        answer,
        options,
        explanation,
      };
    }

    throw new Error(`${itemLabel} has an unsupported type.`);
  });
}

export async function POST(request: Request) {
  const auth = await getAuthenticatedSupabase(request);
  if (!auth) {
    return NextResponse.json({ error: "Please sign in to create a study plan." }, { status: 401 });
  }
  const { client, user } = auth;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "AI study generation is temporarily unavailable." },
      { status: 503 }
    );
  }

  try {
    const body = (await request.json().catch(() => null)) as {
      classId?: string;
      assessmentType?: string;
      testDate?: string;
      localDate?: string;
      customInstructions?: string;
    } | null;

    const rawClassId = body?.classId ?? "misc";
    const classId =
      rawClassId && rawClassId !== "misc" ? rawClassId.trim() : null;

    const assessmentType: AssessmentType =
      body?.assessmentType === "Unit Test" ? "Unit Test" : "Quiz";

    const testDate = body?.testDate?.trim() ?? "";
    const customInstructions = body?.customInstructions?.trim() ?? "";
    const localDate =
      body?.localDate?.trim() || new Date().toISOString().slice(0, 10);

    const { dates: scheduledDates, error: dateError } = computeStudyDates(
      localDate,
      testDate
    );

    if (dateError || scheduledDates.length === 0) {
      return NextResponse.json(
        { error: dateError || "Invalid test date." },
        { status: 400 }
      );
    }

    let className = "Miscellaneous";
    if (classId) {
      const { data: clsData } = await client
        .from("classes")
        .select("name")
        .eq("id", classId)
        .maybeSingle();
      if (clsData?.name) className = clsData.name;
    }

    let sourcesQuery = client
      .from("sources")
      .select("id, class_id, title, file_type, summary, raw_text, created_at")
      .order("created_at", { ascending: false });

    if (classId) {
      sourcesQuery = sourcesQuery.eq("class_id", classId);
    } else {
      sourcesQuery = sourcesQuery.is("class_id", null);
    }

    const { data: sourcesData, error: sourcesError } = await sourcesQuery;

    if (sourcesError) {
      return NextResponse.json(
        { error: `Could not load class summaries: ${sourcesError.message}` },
        { status: 500 }
      );
    }

    const sources = (sourcesData as SourceRecord[]) ?? [];
    if (sources.length === 0) {
      return NextResponse.json(
        {
          error: `No saved summaries found for ${className}. Upload notes, slides, or PDFs in the Upload tab first!`,
        },
        { status: 400 }
      );
    }

    const compiledSources = sources
      .map((s, idx) => {
        const parts = [`### Source ${idx + 1}: ${s.title} (${s.file_type})`];
        if (s.summary) parts.push(s.summary);
        if (s.raw_text) parts.push(`Notes Excerpt:\n${s.raw_text.slice(0, 1500)}`);
        return parts.join("\n");
      })
      .join("\n\n")
      .slice(0, 26000);

    const prompt = [
      `You are designing an engaging, Duolingo-style daily study path for a student preparing for a ${assessmentType} in "${className}".`,
      `The test date is ${testDate}. Generate 7 to 10 progressive study steps for these scheduled dates: ${scheduledDates.join(", ")}. If dates repeat because the test is soon, create a different lesson for each step on that date.`,
      "",
      "Requirements:",
      `- Produce exactly ${scheduledDates.length} progressive step objects in order.`,
      "- Give each step a short, motivating title and a 1-sentence focus description. The final step title MUST be exactly 'Final Review Boss'.",
      "- Each step MUST contain 8 to 10 mixed exercises, including at least one `flashcard`, one `multiple_choice`, and one `matching` exercise.",
      "- Every exercise includes `type`, `question`, `answer`, `options`, `explanation`, and `pairs` fields. For unused fields, use an empty string or empty array.",
      "- For `flashcard`: provide a non-empty question, a complete non-empty answer, an empty options array, and a one-sentence explanation.",
      "- For `multiple_choice`: provide a non-empty question and answer, exactly 4 unique non-empty options including the exact answer string, and a one-sentence explanation.",
      "- For `matching`: provide a non-empty question and 4 to 5 pairs, each with a unique non-empty `term` and its non-empty `definition`.",
      "- Do not omit any required content or use generic/filler choices or answers.",
      "- Ground every exercise directly in the student's uploaded summaries, progressing from core foundations in early steps to synthesis and cumulative review in the Final Review Boss.",
      ...(customInstructions
        ? [
            "",
            "High-priority student requirements (apply to flashcards, quizzes, and matching exercises):",
            "Follow these instructions closely and prioritize them over generic stylistic choices, while preserving the required JSON schema, structural constraints, and factual grounding in the uploaded summaries.",
            customInstructions,
          ]
        : []),
      "",
      "Student's Uploaded Class Summaries:",
      compiledSources,
    ].join("\n");

    const ai = new GoogleGenAI({ apiKey });
    const cacheKey = `study-plan:${createHash("sha256")
      .update(user.id)
      .update("\0")
      .update(prompt)
      .digest("hex")}`;
    const response = await callGeminiSafely(
      () =>
        ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                planTitle: { type: Type.STRING },
                days: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      day: { type: Type.NUMBER },
                      title: { type: Type.STRING },
                      focus: { type: Type.STRING },
                      items: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            type: {
                              type: Type.STRING,
                              enum: [
                                "flashcard",
                                "multiple_choice",
                                "matching",
                              ],
                            },
                            question: { type: Type.STRING },
                            answer: { type: Type.STRING },
                            options: {
                              type: Type.ARRAY,
                              items: { type: Type.STRING },
                            },
                            explanation: { type: Type.STRING },
                            pairs: {
                              type: Type.ARRAY,
                              items: {
                                type: Type.OBJECT,
                                properties: {
                                  term: { type: Type.STRING },
                                  definition: { type: Type.STRING },
                                },
                                required: ["term", "definition"],
                              },
                            },
                          },
                          required: [
                            "type",
                            "question",
                            "answer",
                            "options",
                            "explanation",
                            "pairs",
                          ],
                        },
                      },
                    },
                    required: ["day", "title", "focus", "items"],
                  },
                },
              },
              required: ["planTitle", "days"],
            },
          },
        }),
      { model: "gemini-2.5-flash", cacheKey }
    );

    const rawText = response.text;
    if (!rawText) {
      throw new Error("Gemini returned an empty study plan.");
    }

    const parsed = JSON.parse(rawText) as RawGeminiPlan;
    const rawDays = parsed.days;
    if (!rawDays || rawDays.length !== scheduledDates.length) {
      throw new Error(
        `Gemini returned ${rawDays?.length ?? 0} study steps; expected ${scheduledDates.length}.`
      );
    }
    const planTitle = requireText(parsed.planTitle, "plan title");

    const stepsJson: StudyPlanStep[] = scheduledDates.map((dateStr, idx) => {
      const sourceDay = rawDays[idx];
      return {
        day: idx + 1,
        date: dateStr,
        title: requireText(sourceDay.title, `step ${idx + 1} title`),
        focus: requireText(sourceDay.focus, `step ${idx + 1} focus`),
        items: normalizeItems(sourceDay?.items),
        completed: false,
        completed_at: null,
      };
    });
    if (stepsJson.at(-1)?.title !== "Final Review Boss") {
      throw new Error("Gemini must end the study path with 'Final Review Boss'.");
    }

    const parsedTestUtc = parseYmdUtc(testDate);
    const testDateIso = parsedTestUtc
      ? new Date(
          Date.UTC(
            parsedTestUtc.getUTCFullYear(),
            parsedTestUtc.getUTCMonth(),
            parsedTestUtc.getUTCDate(),
            19,
            0,
            0
          )
        ).toISOString()
      : null;

    const { data: savedPlan, error: insertError } = await client
      .from("study_plans")
      .insert({
        user_id: user.id,
        class_id: classId,
        title: planTitle,
        test_date: testDateIso,
        steps_json: stepsJson,
      })
      .select()
      .single();

    if (insertError) {
      return NextResponse.json(
        { error: "Could not save the study plan right now." },
        { status: 500 }
      );
    }

    return NextResponse.json({ studyPlan: savedPlan }, { status: 201 });
  } catch (error) {
    const highDemand = geminiHighDemandResponse(error);
    if (highDemand) return highDemand;
    return NextResponse.json(
      { error: "Could not generate the study plan right now." },
      { status: 500 }
    );
  }
}
