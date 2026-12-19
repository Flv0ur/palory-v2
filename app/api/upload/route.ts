import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import {
  FileState,
  GoogleGenAI,
  Type,
  createPartFromBase64,
  createPartFromUri,
  createUserContent,
  type Content,
  type File as GenAIFile,
  type Part,
} from "@google/genai";
import { getAuthenticatedSupabase } from "@/lib/serverSupabase";
import {
  callGeminiSafely,
  geminiHighDemandResponse,
  getCachedGeminiValue,
} from "@/lib/gemini-limiter";

type SupportedFileCategory = "image" | "pdf" | "doc" | "audio" | "video";

interface StructuredStudyPayload {
  overview: string;
  keyConcepts: { heading: string; points: string[] }[];
  keyVocabulary: { term: string; definition: string }[];
  studyQuestions: string[];
  extractedText: string;
}

const EXTENSION_MIME_MAP: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  mp3: "audio/mp3",
  wav: "audio/wav",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  flac: "audio/flac",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mpeg: "video/mpeg",
  mpg: "video/mpeg",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
};

const INLINE_IMAGE_BYTE_LIMIT = 3.5 * 1024 * 1024;

function resolveMimeType(file: File): string {
  if (file.type && file.type !== "application/octet-stream") {
    return file.type;
  }
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_MIME_MAP[ext] ?? "";
}

function classifyFileType(mimeType: string): SupportedFileCategory | null {
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("text/")) return "doc";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return null;
}

function stripExtension(filename: string): string {
  return filename.replace(/\.[^/.]+$/, "").trim() || filename;
}

function formatStudyMarkdown(data: StructuredStudyPayload): string {
  const lines: string[] = [];

  lines.push("## Overview");
  lines.push(data.overview.trim());
  lines.push("");

  if (data.keyConcepts.length > 0) {
    lines.push("## Key Concepts");
    for (const section of data.keyConcepts) {
      lines.push(`### ${section.heading.trim()}`);
      for (const point of section.points) {
        lines.push(`- ${point.trim()}`);
      }
      lines.push("");
    }
  }

  if (data.keyVocabulary.length > 0) {
    lines.push("## Key Vocabulary");
    for (const item of data.keyVocabulary) {
      lines.push(`- **${item.term.trim()}**: ${item.definition.trim()}`);
    }
    lines.push("");
  }

  if (data.studyQuestions.length > 0) {
    lines.push("## Review Questions");
    data.studyQuestions.forEach((question, index) => {
      lines.push(`${index + 1}. ${question.trim()}`);
    });
  }

  return lines.join("\n").trim();
}

async function waitForFileActive(
  ai: GoogleGenAI,
  initialFile: GenAIFile
): Promise<GenAIFile> {
  let current = initialFile;
  const maxAttempts = 40;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (current.state === FileState.ACTIVE || !current.state) {
      return current;
    }
    if (current.state === FileState.FAILED) {
      throw new Error(
        current.error?.message || "Gemini could not process the uploaded file."
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (!current.name) {
      throw new Error("Uploaded file reference is missing a resource name.");
    }
    const fileName = current.name;
    current = await callGeminiSafely(() => ai.files.get({ name: fileName }), {
      model: "gemini-2.5-flash",
      countQuota: false,
    });
  }

  throw new Error("Timed out waiting for Gemini to process the uploaded file.");
}

export async function POST(request: Request) {
  const auth = await getAuthenticatedSupabase(request);
  if (!auth) {
    return NextResponse.json({ error: "Please sign in to upload files." }, { status: 401 });
  }
  const { client, user } = auth;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "AI processing is temporarily unavailable." },
      { status: 503 }
    );
  }

  let uploadedRemoteName: string | undefined;
  const ai = new GoogleGenAI({ apiKey });

  try {
    const formData = await request.formData();
    const fileEntry = formData.get("file");
    const rawClassId = formData.get("classId");
    const rawTitle = formData.get("title");

    if (!(fileEntry instanceof File) || fileEntry.size === 0) {
      return NextResponse.json(
        { error: "Please attach a non-empty image, PDF, audio, or video file." },
        { status: 400 }
      );
    }

    const mimeType = resolveMimeType(fileEntry);
    const fileCategory = classifyFileType(mimeType);
    if (!fileCategory) {
      return NextResponse.json(
        {
          error:
            "Unsupported file type. Upload an image, PDF, audio, or video file.",
        },
        { status: 400 }
      );
    }

    const classId =
      typeof rawClassId === "string" &&
      rawClassId.trim().length > 0 &&
      rawClassId !== "misc"
        ? rawClassId.trim()
        : null;

    const title =
      typeof rawTitle === "string" && rawTitle.trim().length > 0
        ? rawTitle.trim()
        : stripExtension(fileEntry.name);

    const prompt = [
      "You are an expert academic study assistant helping a student master their class material.",
      `Analyze this ${fileCategory} source titled "${title}".`,
      "Return accurate, well-structured study notes grounded directly in the file content:",
      "1) overview: A clear 2-4 sentence summary of the main topic and takeaways.",
      "2) keyConcepts: 2 to 6 logical sections, each with a concise heading and 2 to 5 concrete bullet points.",
      "3) keyVocabulary: 4 to 12 essential terms, concepts, or formulas with crisp definitions.",
      "4) studyQuestions: 2 to 4 short self-check questions based on the material.",
      "5) extractedText: A clean transcript, OCR text, or comprehensive factual outline of the source content.",
    ].join("\n");

    let noteText: string | null = null;
    let fileBytes: ArrayBuffer | null = null;
    if (fileCategory === "doc") {
      noteText = await fileEntry.text();
      if (!noteText.trim()) {
        return NextResponse.json(
          { error: "The notes file is empty." },
          { status: 400 }
        );
      }
    } else {
      fileBytes = await fileEntry.arrayBuffer();
    }

    const sourceContent =
      noteText ?? (fileBytes ? Buffer.from(fileBytes) : Buffer.alloc(0));
    const cacheKey = `upload:${createHash("sha256")
      .update(user.id)
      .update("\0")
      .update(prompt)
      .update("\0")
      .update(mimeType)
      .update("\0")
      .update(sourceContent)
      .digest("hex")}`;
    const cachedResponse =
      getCachedGeminiValue<{ text?: string }>(cacheKey);
    let rawJson = cachedResponse?.text;

    if (!rawJson) {
      let contents: Content;
      if (fileCategory === "doc") {
        contents = createUserContent(
          `${prompt}\n\nSource note contents:\n${noteText}`
        );
      } else {
        const arrayBuffer = fileBytes;
        if (!arrayBuffer) {
          throw new Error("The uploaded file could not be read.");
        }
        let mediaPart: Part;

        if (
          fileCategory === "image" &&
          fileEntry.size < INLINE_IMAGE_BYTE_LIMIT
        ) {
          const base64 = Buffer.from(arrayBuffer).toString("base64");
          mediaPart = createPartFromBase64(base64, mimeType);
        } else {
          const blob = new Blob([arrayBuffer], { type: mimeType });
          const uploaded = await callGeminiSafely(
            () =>
              ai.files.upload({
                file: blob,
                config: {
                  mimeType,
                  displayName: title,
                },
              }),
            { model: "gemini-2.5-flash", countQuota: false }
          );
          uploadedRemoteName = uploaded.name;

          const activeFile = await waitForFileActive(ai, uploaded);
          if (!activeFile.uri) {
            throw new Error("Gemini did not return a URI for the uploaded file.");
          }

          mediaPart = createPartFromUri(
            activeFile.uri,
            activeFile.mimeType || mimeType
          );
        }
        contents = createUserContent([mediaPart, prompt]);
      }

      const response = await callGeminiSafely(
        () =>
          ai.models.generateContent({
            model: "gemini-2.5-flash",
            contents,
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  overview: { type: Type.STRING },
                  keyConcepts: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        heading: { type: Type.STRING },
                        points: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                      },
                      required: ["heading", "points"],
                    },
                  },
                  keyVocabulary: {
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
                  studyQuestions: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  extractedText: { type: Type.STRING },
                },
                required: [
                  "overview",
                  "keyConcepts",
                  "keyVocabulary",
                  "studyQuestions",
                  "extractedText",
                ],
              },
            },
          }),
        { model: "gemini-2.5-flash", cacheKey }
      );
      rawJson = response.text;
    }
    if (!rawJson) {
      throw new Error("Gemini returned an empty response.");
    }

    const parsed = JSON.parse(rawJson) as StructuredStudyPayload;
    const summaryMarkdown = formatStudyMarkdown(parsed);

    const { data: savedSource, error: insertError } = await client
      .from("sources")
      .insert({
        user_id: user.id,
        class_id: classId,
        title,
        file_type: fileCategory,
        summary: summaryMarkdown,
        raw_text: parsed.extractedText?.trim() || null,
      })
      .select()
      .single();

    if (insertError) {
      return NextResponse.json(
        { error: "Could not save the summary right now." },
        { status: 500 }
      );
    }

    return NextResponse.json({ source: savedSource }, { status: 201 });
  } catch (error) {
    const highDemand = geminiHighDemandResponse(error);
    if (highDemand) return highDemand;
    return NextResponse.json(
      { error: "Could not process the uploaded file right now." },
      { status: 500 }
    );
  } finally {
    if (uploadedRemoteName) {
      const remoteName = uploadedRemoteName;
      try {
        await callGeminiSafely(
          () => ai.files.delete({ name: remoteName }),
          { model: "gemini-2.5-flash", countQuota: false }
        );
      } catch {
        console.warn("Could not delete the temporary Gemini upload file.");
      }
    }
  }
}
