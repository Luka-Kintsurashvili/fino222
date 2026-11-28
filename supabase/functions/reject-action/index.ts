// Called directly by the Skip button in chat — never by the chat/LLM loop.
// Deploy: supabase functions deploy reject-action

import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders, jsonError, jsonOk } from "../_shared/tbcClient.ts";
import { rejectPendingAction } from "../_shared/mockPayments.ts";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return jsonError("Missing Authorization header", 401);

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) return jsonError("Not authenticated", 401);

    const body = await req.json().catch(() => ({}));
    const actionId = typeof body.actionId === "string" ? body.actionId : "";
    if (!actionId) return jsonError("actionId is required", 400);

    const result = await rejectPendingAction(supabase, user.id, actionId);
    if (result.error) return jsonError(result.error, 400);

    return jsonOk({ ok: true });
  } catch (e) {
    console.error("Unhandled error in reject-action function:", e);
    return jsonError(e instanceof Error ? e.message : String(e), 500);
  }
});
