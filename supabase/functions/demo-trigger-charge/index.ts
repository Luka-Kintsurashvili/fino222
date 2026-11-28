// Demo-only control: simulates a merchant trying to charge the card right now,
// so the held-charge flow can be shown live instead of waiting for a real schedule.
// Deploy: supabase functions deploy demo-trigger-charge

import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders, jsonError, jsonOk } from "../_shared/tbcClient.ts";
import { triggerHeldCharge } from "../_shared/mockPayments.ts";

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
    const merchant = typeof body.merchant === "string" ? body.merchant.trim() : "";
    const amount = typeof body.amount === "number" ? body.amount : 0;
    if (!merchant || amount <= 0) return jsonError("merchant and a positive amount are required", 400);

    const result = await triggerHeldCharge(supabase, user.id, { merchant, amount });
    if (result.error) return jsonError(result.error, 400);

    return jsonOk({ autoDeclined: result.autoDeclined, card: result.card, merchant, amount });
  } catch (e) {
    console.error("Unhandled error in demo-trigger-charge function:", e);
    return jsonError(e instanceof Error ? e.message : String(e), 500);
  }
});
