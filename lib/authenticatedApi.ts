import { supabase } from "@/lib/supabase";

export async function getAuthenticatedApiHeaders(): Promise<
  Record<string, string>
> {
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    throw new Error(`Could not verify your session: ${error.message}`);
  }

  const accessToken = data.session?.access_token;
  if (!accessToken) {
    throw new Error("Please sign in again to continue.");
  }

  return { Authorization: `Bearer ${accessToken}` };
}
