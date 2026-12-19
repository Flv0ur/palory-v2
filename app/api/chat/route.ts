import { NextResponse } from "next/server";
import {
  GoogleGenAI,
  Type,
  createPartFromFunctionResponse,
  type Content,
  type FunctionDeclaration,
  type Part,
} from "@google/genai";
import { type ClassRecord, type EventRecord } from "@/lib/supabase";
import { getAuthenticatedSupabase } from "@/lib/serverSupabase";
import {
  callGeminiSafely,
  geminiHighDemandResponse,
} from "@/lib/gemini-limiter";

interface ChatMessageInput {
  role: "user" | "assistant";
  content: string;
}

interface SingleEventInput {
  title: string;
  start_time: string;
  end_time: string;
  class_name?: string;
}

interface RecurrenceRuleInput {
  title: string;
  class_name?: string;
  start_date: string;
  end_date: string;
  start_time_local: string;
  end_time_local: string;
  days_of_week: string[];
}

export interface AddedEventSummary {
  id: string;
  title: string;
  start_time: string;
  end_time: string;
  class_id: string | null;
}

const DAY_CODE_TO_INDEX: Record<string, number> = {
  SU: 0,
  SUN: 0,
  SUNDAY: 0,
  MO: 1,
  MON: 1,
  MONDAY: 1,
  TU: 2,
  TUE: 2,
  TUES: 2,
  TUESDAY: 2,
  WE: 3,
  WED: 3,
  WEDNESDAY: 3,
  TH: 4,
  THU: 4,
  THUR: 4,
  THURS: 4,
  THURSDAY: 4,
  FR: 5,
  FRI: 5,
  FRIDAY: 5,
  SA: 6,
  SAT: 6,
  SATURDAY: 6,
};

const MAX_RECURRING_INSTANCES = 120;

function parseLocalDateTimeWithOffset(
  dateStr: string,
  timeStr: string,
  timezoneOffsetMinutes: number
): Date | null {
  const dateParts = dateStr.trim().split("-").map(Number);
  const timeParts = timeStr.trim().split(":").map(Number);
  if (dateParts.length !== 3 || dateParts.some(Number.isNaN)) return null;
  if (timeParts.length < 2 || timeParts.some(Number.isNaN)) return null;

  const [year, month, day] = dateParts;
  const [hour, minute] = timeParts;

  // Date.UTC builds UTC timestamp for the wall-clock time; add timezoneOffsetMinutes
  // (JS getTimezoneOffset = UTC - local, e.g. +480 for PST) to convert local -> UTC.
  const utcMs =
    Date.UTC(year, month - 1, day, hour, minute, 0, 0) +
    timezoneOffsetMinutes * 60_000;
  return new Date(utcMs);
}

function parseIsoOrLocalDateTime(
  raw: string,
  timezoneOffsetMinutes: number
): Date | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hasExplicitZone = /([zZ]|[+-]\d{2}:\d{2})$/.test(trimmed);
  if (hasExplicitZone) {
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const [datePart, timePart = "09:00"] = trimmed.split("T");
  return parseLocalDateTimeWithOffset(
    datePart,
    timePart.slice(0, 5),
    timezoneOffsetMinutes
  );
}

function resolveClassId(
  className: string | undefined,
  classes: ClassRecord[]
): string | null {
  if (!className) return null;
  const needle = className.trim().toLowerCase();
  if (!needle || needle === "miscellaneous" || needle === "misc") {
    return null;
  }
  const exact = classes.find((c) => c.name.toLowerCase() === needle);
  if (exact) return exact.id;
  const partial = classes.find(
    (c) =>
      c.name.toLowerCase().includes(needle) ||
      needle.includes(c.name.toLowerCase())
  );
  return partial ? partial.id : null;
}

function expandRecurringEvents(
  rule: RecurrenceRuleInput,
  classes: ClassRecord[],
  timezoneOffsetMinutes: number
): {
  rows: {
    title: string;
    class_id: string | null;
    start_time: string;
    end_time: string;
    source: string;
  }[];
  error?: string;
} {
  const dayIndices = new Set<number>();
  for (const code of rule.days_of_week ?? []) {
    const idx = DAY_CODE_TO_INDEX[code.trim().toUpperCase()];
    if (idx !== undefined) dayIndices.add(idx);
  }

  if (dayIndices.size === 0) {
    return {
      rows: [],
      error: "No valid days_of_week provided for recurring event.",
    };
  }

  const startParts = rule.start_date.trim().split("-").map(Number);
  const endParts = rule.end_date.trim().split("-").map(Number);
  if (
    startParts.length !== 3 ||
    endParts.length !== 3 ||
    startParts.some(Number.isNaN) ||
    endParts.some(Number.isNaN)
  ) {
    return {
      rows: [],
      error: "start_date and end_date must be formatted as YYYY-MM-DD.",
    };
  }

  const cursor = new Date(
    Date.UTC(startParts[0], startParts[1] - 1, startParts[2])
  );
  const endUtc = new Date(Date.UTC(endParts[0], endParts[1] - 1, endParts[2]));

  if (endUtc.getTime() < cursor.getTime()) {
    return {
      rows: [],
      error: "end_date must be on or after start_date.",
    };
  }

  const classId = resolveClassId(rule.class_name, classes);
  const rows: {
    title: string;
    class_id: string | null;
    start_time: string;
    end_time: string;
    source: string;
  }[] = [];

  while (
    cursor.getTime() <= endUtc.getTime() &&
    rows.length < MAX_RECURRING_INSTANCES
  ) {
    if (dayIndices.has(cursor.getUTCDay())) {
      const yyyy = cursor.getUTCFullYear();
      const mm = String(cursor.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(cursor.getUTCDate()).padStart(2, "0");
      const dateStr = `${yyyy}-${mm}-${dd}`;

      const startDt = parseLocalDateTimeWithOffset(
        dateStr,
        rule.start_time_local || "09:00",
        timezoneOffsetMinutes
      );
      const endDt = parseLocalDateTimeWithOffset(
        dateStr,
        rule.end_time_local || "10:00",
        timezoneOffsetMinutes
      );

      if (startDt && endDt) {
        if (endDt.getTime() <= startDt.getTime()) {
          endDt.setTime(startDt.getTime() + 60 * 60_000);
        }
        rows.push({
          title: rule.title.trim(),
          class_id: classId,
          start_time: startDt.toISOString(),
          end_time: endDt.toISOString(),
          source: "ai-chat",
        });
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return { rows };
}

const addCalendarEventsDeclaration: FunctionDeclaration = {
  name: "add_calendar_events",
  description:
    "Insert one-time or recurring calendar events into the user's Supabase events table. For recurring patterns (e.g. 'every Tuesday until May 15'), prefer the `recurrence` object so every occurrence is generated accurately.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      events: {
        type: Type.ARRAY,
        description: "List of one-off or explicit events to insert.",
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: "Event title" },
            start_time: {
              type: Type.STRING,
              description:
                "Start datetime as YYYY-MM-DDTHH:MM:SS (local time) or ISO 8601",
            },
            end_time: {
              type: Type.STRING,
              description:
                "End datetime as YYYY-MM-DDTHH:MM:SS (local time) or ISO 8601",
            },
            class_name: {
              type: Type.STRING,
              description: "Optional matching class name or 'Miscellaneous'",
            },
          },
          required: ["title", "start_time", "end_time"],
        },
      },
      recurrence: {
        type: Type.OBJECT,
        description:
          "Use for recurring schedules like 'every Tuesday and Thursday until May 15'.",
        properties: {
          title: { type: Type.STRING, description: "Event title" },
          class_name: {
            type: Type.STRING,
            description: "Optional matching class name or 'Miscellaneous'",
          },
          start_date: {
            type: Type.STRING,
            description: "First date to consider (YYYY-MM-DD)",
          },
          end_date: {
            type: Type.STRING,
            description: "Inclusive last date (YYYY-MM-DD)",
          },
          start_time_local: {
            type: Type.STRING,
            description: "24-hour local start time (HH:MM), e.g. '16:00'",
          },
          end_time_local: {
            type: Type.STRING,
            description: "24-hour local end time (HH:MM), e.g. '17:30'",
          },
          days_of_week: {
            type: Type.ARRAY,
            description:
              "Days of week codes: SU, MO, TU, WE, TH, FR, SA",
            items: { type: Type.STRING },
          },
        },
        required: [
          "title",
          "start_date",
          "end_date",
          "start_time_local",
          "end_time_local",
          "days_of_week",
        ],
      },
    },
  },
};

const searchClassSourcesDeclaration: FunctionDeclaration = {
  name: "search_class_sources",
  description:
    "Search and retrieve the student's saved study summaries and notes from the Supabase sources table for a specific class (or across all classes).",
  parameters: {
    type: Type.OBJECT,
    properties: {
      class_name: {
        type: Type.STRING,
        description:
          "Name of the school class (or 'Miscellaneous'). Omit to search all classes.",
      },
      query: {
        type: Type.STRING,
        description:
          "Optional topic or keyword to filter matching source summaries.",
      },
    },
  },
};

export async function POST(request: Request) {
  const auth = await getAuthenticatedSupabase(request);
  if (!auth) {
    return NextResponse.json({ error: "Please sign in to use chat." }, { status: 401 });
  }
  const { client, user } = auth;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "AI chat is temporarily unavailable." },
      { status: 503 }
    );
  }

  const addedEvents: AddedEventSummary[] = [];
  const searchedClasses: string[] = [];

  try {
    const body = (await request.json().catch(() => null)) as {
      messages?: ChatMessageInput[];
      timezoneOffsetMinutes?: number;
      localDate?: string;
    } | null;

    const rawMessages = body?.messages ?? [];
    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
      return NextResponse.json(
        { error: "Please provide at least one chat message." },
        { status: 400 }
      );
    }

    const timezoneOffsetMinutes =
      typeof body?.timezoneOffsetMinutes === "number"
        ? body.timezoneOffsetMinutes
        : 0;
    const localDate =
      typeof body?.localDate === "string" && body.localDate.trim()
        ? body.localDate.trim()
        : new Date().toISOString().slice(0, 10);

    const { data: classesData } = await client
      .from("classes")
      .select("*")
      .order("created_at", { ascending: true });
    const classes = (classesData as ClassRecord[]) ?? [];

    const classListText =
      classes.length > 0
        ? classes.map((c) => `- ${c.name}`).join("\n")
        : "- (No custom classes yet; default to Miscellaneous)";

    const systemInstruction = [
      "You are Palory, a friendly, concise, and super helpful AI school assistant.",
      `Today's local date is ${localDate}.`,
      "The student's enrolled classes are:",
      classListText,
      "",
      "Capabilities & Tool Rules:",
      "- When the student asks to add, schedule, or put any event(s) or recurring practice/class/study session on their calendar, ALWAYS call `add_calendar_events`.",
      "- For recurring events (like 'soccer practice every Tuesday until May 15'), use the `recurrence` parameter in `add_calendar_events`. If the user specifies a month/day without a year that is earlier in the calendar year than today's date (e.g. today is December and they say 'until May 15'), use the upcoming year! If no time of day is specified, pick a sensible default (e.g. 16:00–17:00 for afternoon practice or 09:00–10:00) and mention it clearly.",
      "- When the student asks about their class notes, uploaded files, study materials, vocabulary, or summaries, ALWAYS call `search_class_sources` first so your answer is grounded in their actual saved Supabase sources.",
      "- After tools execute, summarize clearly what was added or found.",
    ].join("\n");

    const contents: Content[] = rawMessages
      .filter((m) => m.content && m.content.trim().length > 0)
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content.trim() }],
      }));

    const ai = new GoogleGenAI({ apiKey });
    let finalReply = "";

    for (let round = 0; round < 5; round += 1) {
      const response = await callGeminiSafely(
        () =>
          ai.models.generateContent({
            model: "gemini-2.5-flash-lite",
            contents,
            config: {
              systemInstruction,
              tools: [
                {
                  functionDeclarations: [
                    addCalendarEventsDeclaration,
                    searchClassSourcesDeclaration,
                  ],
                },
              ],
            },
          }),
        { model: "gemini-2.5-flash-lite" }
      );

      const functionCalls = response.functionCalls;
      if (!functionCalls || functionCalls.length === 0) {
        finalReply = response.text?.trim() || "Done!";
        break;
      }

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) {
        contents.push(modelContent);
      }

      const responseParts: Part[] = [];

      for (const call of functionCalls) {
        const callName = call.name ?? "";
        const callId = call.id ?? `${callName}-${round}`;
        const args = (call.args ?? {}) as Record<string, unknown>;

        if (callName === "add_calendar_events") {
          const rowsToInsert: {
            title: string;
            class_id: string | null;
            start_time: string;
            end_time: string;
            source: string;
          }[] = [];

          const explicitEvents = Array.isArray(args.events)
            ? (args.events as SingleEventInput[])
            : [];

          for (const ev of explicitEvents) {
            if (!ev?.title || !ev.start_time || !ev.end_time) continue;
            const startDt = parseIsoOrLocalDateTime(
              ev.start_time,
              timezoneOffsetMinutes
            );
            const endDt = parseIsoOrLocalDateTime(
              ev.end_time,
              timezoneOffsetMinutes
            );
            if (!startDt || !endDt) continue;
            if (endDt.getTime() <= startDt.getTime()) {
              endDt.setTime(startDt.getTime() + 60 * 60_000);
            }
            rowsToInsert.push({
              title: ev.title.trim(),
              class_id: resolveClassId(ev.class_name, classes),
              start_time: startDt.toISOString(),
              end_time: endDt.toISOString(),
              source: "ai-chat",
            });
          }

          if (args.recurrence && typeof args.recurrence === "object") {
            const expanded = expandRecurringEvents(
              args.recurrence as RecurrenceRuleInput,
              classes,
              timezoneOffsetMinutes
            );
            if (expanded.error && rowsToInsert.length === 0) {
              responseParts.push(
                createPartFromFunctionResponse(callId, callName, {
                  error: expanded.error,
                })
              );
              continue;
            }
            rowsToInsert.push(...expanded.rows);
          }

          if (rowsToInsert.length === 0) {
            responseParts.push(
              createPartFromFunctionResponse(callId, callName, {
                error:
                  "No valid events were generated. Check dates, times, or days_of_week.",
              })
            );
            continue;
          }

          const { data: inserted, error: insertError } = await client
            .from("events")
            .insert(rowsToInsert.map((row) => ({ ...row, user_id: user.id })))
            .select();

          if (insertError) {
            responseParts.push(
              createPartFromFunctionResponse(callId, callName, {
                error: `Database insert failed: ${insertError.message}`,
              })
            );
            continue;
          }

          const insertedEvents = (inserted as EventRecord[]) ?? [];
          for (const ev of insertedEvents) {
            addedEvents.push({
              id: ev.id,
              title: ev.title,
              start_time: ev.start_time,
              end_time: ev.end_time,
              class_id: ev.class_id,
            });
          }

          responseParts.push(
            createPartFromFunctionResponse(callId, callName, {
              output: {
                addedCount: insertedEvents.length,
                firstDate: insertedEvents[0]?.start_time,
                lastDate:
                  insertedEvents[insertedEvents.length - 1]?.start_time,
                titles: Array.from(
                  new Set(insertedEvents.map((e) => e.title))
                ),
              },
            })
          );
        } else if (callName === "search_class_sources") {
          const classNameArg =
            typeof args.class_name === "string" ? args.class_name.trim() : "";
          const queryArg =
            typeof args.query === "string"
              ? args.query.trim().toLowerCase()
              : "";

          let targetClassId: string | null | undefined;
          let resolvedLabel = "All Classes";

          if (classNameArg) {
            const lower = classNameArg.toLowerCase();
            if (lower === "miscellaneous" || lower === "misc") {
              targetClassId = null;
              resolvedLabel = "Miscellaneous";
            } else {
              const matchedId = resolveClassId(classNameArg, classes);
              if (matchedId) {
                targetClassId = matchedId;
                resolvedLabel =
                  classes.find((c) => c.id === matchedId)?.name ?? classNameArg;
              } else {
                resolvedLabel = classNameArg;
              }
            }
          }

          searchedClasses.push(resolvedLabel);

          let dbQuery = client
            .from("sources")
            .select("id, class_id, title, file_type, summary, raw_text, created_at")
            .order("created_at", { ascending: false })
            .limit(25);

          if (targetClassId === null) {
            dbQuery = dbQuery.is("class_id", null);
          } else if (typeof targetClassId === "string") {
            dbQuery = dbQuery.eq("class_id", targetClassId);
          }

          const { data: sourcesData, error: sourcesError } = await dbQuery;

          if (sourcesError) {
            responseParts.push(
              createPartFromFunctionResponse(callId, callName, {
                error: `Failed to fetch sources: ${sourcesError.message}`,
              })
            );
            continue;
          }

          const allRows = sourcesData ?? [];
          const filteredRows = queryArg
            ? allRows.filter((s) => {
                const haystack = `${s.title} ${s.summary ?? ""} ${s.raw_text ?? ""}`.toLowerCase();
                return haystack.includes(queryArg);
              })
            : allRows;

          const effectiveRows =
            filteredRows.length > 0 ? filteredRows : allRows;

          const payloadSources = effectiveRows.slice(0, 8).map((s) => ({
            id: s.id,
            title: s.title,
            file_type: s.file_type,
            class_name:
              classes.find((c) => c.id === s.class_id)?.name ?? "Miscellaneous",
            summary: s.summary,
            raw_text_excerpt: s.raw_text
              ? s.raw_text.slice(0, 1800)
              : null,
            created_at: s.created_at,
          }));

          responseParts.push(
            createPartFromFunctionResponse(callId, callName, {
              output: {
                className: resolvedLabel,
                matchedCount: payloadSources.length,
                sources: payloadSources,
              },
            })
          );
        } else {
          responseParts.push(
            createPartFromFunctionResponse(callId, callName, {
              error: `Unknown tool: ${callName}`,
            })
          );
        }
      }

      contents.push({
        role: "user",
        parts: responseParts,
      });
    }

    if (!finalReply) {
      finalReply =
        addedEvents.length > 0
          ? `Added ${addedEvents.length} event${addedEvents.length === 1 ? "" : "s"} to your calendar.`
          : "I processed your request.";
    }

    return NextResponse.json({
      reply: finalReply,
      addedEvents,
      searchedClasses: Array.from(new Set(searchedClasses)),
    });
  } catch (error) {
    const highDemand = geminiHighDemandResponse(error);
    if (highDemand && addedEvents.length > 0) {
      return NextResponse.json({
        reply: `Added ${addedEvents.length} event${addedEvents.length === 1 ? "" : "s"} to your calendar.`,
        addedEvents,
        searchedClasses: Array.from(new Set(searchedClasses)),
      });
    }
    if (highDemand) return highDemand;
    return NextResponse.json(
      { error: "Could not generate a chat response right now." },
      { status: 500 }
    );
  }
}
