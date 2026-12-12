import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY environment variables."
  );
}

export interface ClassRecord {
  id: string;
  name: string;
  color: string;
  created_at: string;
}

export interface TaskRecord {
  id: string;
  class_id: string | null;
  title: string;
  due_date: string | null;
  completed: boolean;
  created_at: string;
}

export interface EventRecord {
  id: string;
  class_id: string | null;
  title: string;
  start_time: string;
  end_time: string;
  source: string;
  created_at: string;
}

export interface SourceRecord {
  id: string;
  class_id: string | null;
  title: string;
  file_type: string;
  summary: string | null;
  raw_text: string | null;
  created_at: string;
}

export interface StudyMatchingPair {
  term: string;
  definition: string;
}

export type StudyActivityItem =
  | {
      type: "flashcard" | "multiple_choice";
      question: string;
      answer: string;
      options: string[];
      explanation: string;
    }
  | {
      type: "matching";
      question: string;
      pairs: StudyMatchingPair[];
    };

export interface StudyPlanStep {
  day?: number;
  title: string;
  focus?: string;
  description?: string;
  completed?: boolean;
  completed_at?: string | null;
  date?: string;
  score?: number;
  accuracy_percent?: number;
  xp_earned?: number;
  items: StudyActivityItem[];
}

export interface StudyPlanRecord {
  id: string;
  class_id: string | null;
  title: string;
  test_date: string | null;
  steps_json: StudyPlanStep[];
  created_at: string;
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
