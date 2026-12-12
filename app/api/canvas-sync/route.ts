import { NextResponse } from "next/server";
import ICAL from "ical.js";
import { getAuthenticatedSupabase } from "@/lib/serverSupabase";

interface ParsedAssignment {
  title: string;
  dueDateIso: string | null;
  matchedCourseTag: string | null;
}

function normalizeIcsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.toLowerCase().startsWith("webcal://")) {
    return `https://${trimmed.slice("webcal://".length)}`;
  }
  return trimmed;
}

function icalTimeToIso(time: ICAL.Time | null | undefined): string | null {
  if (!time) return null;
  try {
    if (time.isDate) {
      // Noon/evening UTC keeps date-only assignments on the intended calendar day across US/EU timezones
      return new Date(
        Date.UTC(time.year, time.month - 1, time.day, 19, 0, 0)
      ).toISOString();
    }
    return time.toJSDate().toISOString();
  } catch {
    return null;
  }
}

function extractCourseTag(summary: string): string | null {
  const match = summary.match(/\[([^\]]+)\]\s*$/);
  return match ? match[1].trim() : null;
}

function normalizeKey(title: string, dueDateIso: string | null): string {
  const cleanTitle = title.trim().toLowerCase().replace(/\s+/g, " ");
  const datePart = dueDateIso ? dueDateIso.slice(0, 16) : "no-date";
  return `${cleanTitle}::${datePart}`;
}

export async function POST(request: Request) {
  try {
    const auth = await getAuthenticatedSupabase(request);
    if (!auth) {
      return NextResponse.json({ error: "Please sign in to sync Canvas." }, { status: 401 });
    }
    const { client, user } = auth;

    const body = (await request.json().catch(() => null)) as {
      url?: string;
      classId?: string | null;
    } | null;

    const rawUrl = body?.url;
    if (!rawUrl || typeof rawUrl !== "string") {
      return NextResponse.json(
        { error: "Please provide a Canvas .ics feed URL." },
        { status: 400 }
      );
    }

    const normalizedUrl = normalizeIcsUrl(rawUrl);
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(normalizedUrl);
    } catch {
      return NextResponse.json(
        { error: "That doesn't look like a valid URL." },
        { status: 400 }
      );
    }

    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
      return NextResponse.json(
        { error: "Only http://, https://, or webcal:// URLs are supported." },
        { status: 400 }
      );
    }

    const response = await fetch(parsedUrl.toString(), {
      headers: {
        Accept: "text/calendar, text/plain, */*",
        "User-Agent": "Palory-Canvas-Sync/1.0",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      return NextResponse.json(
        {
          error: `Could not fetch Canvas feed (HTTP ${response.status}). Check that the link is active.`,
        },
        { status: 502 }
      );
    }

    const icsText = await response.text();
    if (!icsText || !icsText.includes("BEGIN:VCALENDAR")) {
      return NextResponse.json(
        {
          error:
            "The URL did not return a valid iCalendar (.ics) feed. Make sure you copied your Canvas Calendar Feed URL.",
        },
        { status: 422 }
      );
    }

    const jcalData = ICAL.parse(icsText);
    const vcalendar = new ICAL.Component(jcalData);

    // Register embedded VTIMEZONE definitions if present
    for (const vtz of vcalendar.getAllSubcomponents("vtimezone")) {
      try {
        const tzid = vtz.getFirstPropertyValue("tzid");
        if (typeof tzid === "string" && !ICAL.TimezoneService.has(tzid)) {
          ICAL.TimezoneService.register(new ICAL.Timezone(vtz));
        }
      } catch {
        // Ignore malformed timezone blocks and fall back to default conversion
      }
    }

    const parsedAssignments: ParsedAssignment[] = [];

    for (const vevent of vcalendar.getAllSubcomponents("vevent")) {
      const event = new ICAL.Event(vevent);
      const title = (event.summary || "").trim();
      if (!title) continue;

      const timeForDue = event.startDate?.isDate
        ? event.startDate
        : event.endDate || event.startDate;

      parsedAssignments.push({
        title,
        dueDateIso: icalTimeToIso(timeForDue),
        matchedCourseTag: extractCourseTag(title),
      });
    }

    for (const vtodo of vcalendar.getAllSubcomponents("vtodo")) {
      const summaryVal = vtodo.getFirstPropertyValue("summary");
      const title = typeof summaryVal === "string" ? summaryVal.trim() : "";
      if (!title) continue;

      const dueProp =
        (vtodo.getFirstPropertyValue("due") as ICAL.Time | null) ??
        (vtodo.getFirstPropertyValue("dtstart") as ICAL.Time | null);

      parsedAssignments.push({
        title,
        dueDateIso: icalTimeToIso(dueProp),
        matchedCourseTag: extractCourseTag(title),
      });
    }

    if (parsedAssignments.length === 0) {
      return NextResponse.json({
        syncedCount: 0,
        skippedCount: 0,
        totalParsed: 0,
        tasks: [],
        message: "No assignments or events found in this Canvas feed.",
      });
    }

    const [{ data: classesData, error: classesError }, { data: existingTasks, error: tasksError }] =
      await Promise.all([
        client.from("classes").select("id, name"),
        client.from("tasks").select("title, due_date"),
      ]);

    if (classesError) {
      return NextResponse.json(
        { error: `Failed to load classes from Supabase: ${classesError.message}` },
        { status: 500 }
      );
    }

    if (tasksError) {
      return NextResponse.json(
        { error: `Failed to check existing tasks in Supabase: ${tasksError.message}` },
        { status: 500 }
      );
    }

    const existingKeys = new Set(
      (existingTasks ?? []).map((t) =>
        normalizeKey(
          t.title,
          t.due_date ? new Date(t.due_date).toISOString() : null
        )
      )
    );

    const classes = classesData ?? [];
    const fallbackClassId =
      typeof body?.classId === "string" && body.classId.length > 0
        ? body.classId
        : null;

    const resolveClassId = (courseTag: string | null): string | null => {
      if (!courseTag) return fallbackClassId;
      const needle = courseTag.toLowerCase();
      const matched = classes.find((c) => {
        const cname = c.name.toLowerCase();
        return cname === needle || needle.includes(cname) || cname.includes(needle);
      });
      return matched ? matched.id : fallbackClassId;
    };

    const rowsToInsert: {
      title: string;
      user_id: string;
      due_date: string | null;
      class_id: string | null;
      completed: boolean;
    }[] = [];

    let skippedCount = 0;

    for (const item of parsedAssignments) {
      const key = normalizeKey(item.title, item.dueDateIso);
      if (existingKeys.has(key)) {
        skippedCount += 1;
        continue;
      }
      existingKeys.add(key);

      rowsToInsert.push({
        title: item.title,
        user_id: user.id,
        due_date: item.dueDateIso,
        class_id: resolveClassId(item.matchedCourseTag),
        completed: false,
      });
    }

    if (rowsToInsert.length === 0) {
      return NextResponse.json({
        syncedCount: 0,
        skippedCount,
        totalParsed: parsedAssignments.length,
        tasks: [],
      });
    }

    const { data: insertedTasks, error: insertError } = await client
      .from("tasks")
      .insert(rowsToInsert)
      .select();

    if (insertError) {
      return NextResponse.json(
        { error: `Failed to save synced assignments: ${insertError.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      syncedCount: insertedTasks?.length ?? rowsToInsert.length,
      skippedCount,
      totalParsed: parsedAssignments.length,
      tasks: insertedTasks ?? [],
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unexpected error syncing Canvas.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
