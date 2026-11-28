// Cleans up a raw speech-to-text transcript before it's sent as a chat message. Browser speech
// recognition runs in English (see useVoiceInput.ts) and regularly mishears app-specific words
// (merchant names, GEL amounts, phone numbers) — this asks the model to infer what was actually
// said rather than sending the garbled transcript straight to the main chat loop.
// Deploy: supabase functions deploy clean-voice-transcript

import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = Deno.env.get("OPENAI_MODEL") || "gpt-6-luna";
const OPENAI_URL = (Deno.env.get("OPENAI_BASE_URL") || "https://api.openai.com/v1") + "/chat/completions";
const FETCH_TIMEOUT_MS = 12000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SYSTEM_PROMPT = `You clean up raw speech-to-text transcripts for Fino, a personal finance assistant app. The transcript came from English speech recognition and may contain mishearings — especially for merchant names (Netflix, Spotify, Gym), money amounts (GEL, lari, dollars), phone numbers, and finance-app terms (subscription, cancel, transfer, goal, budget, crypto, Solana).

Given the raw transcript, output ONLY your best guess at what the person actually said — corrected, concise, natural. No quotes, no explanation, no preamble. If a word is ambiguous, pick the most finance-app-plausible reading. If the transcript is already clear, return it essentially unchanged. Never invent a request the person didn't make — only fix likely mishearings of what's there.`;

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Missing Authorization header" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Not authenticated" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const apiKey = Deno.env.get("OPENAI_API_KEY");
    if (!apiKey) {
      return new Response(JSON.stringify({ error: "OPENAI_API_KEY is not configured on the server." }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { transcript } = (await req.json()) as { transcript?: string };
    if (!transcript || !transcript.trim()) {
      return new Response(JSON.stringify({ error: "transcript is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const res = await fetchWithTimeout(OPENAI_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: transcript },
        ],
        max_completion_tokens: 200,
        reasoning_effort: "none",
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error("clean-voice-transcript: OpenAI error", res.status, errText);
      // Fail soft — the raw transcript is still usable, just unpolished.
      return new Response(JSON.stringify({ cleaned: transcript }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const data = await res.json();
    const cleaned = (data?.choices?.[0]?.message?.content as string | undefined)?.trim() || transcript;

    return new Response(JSON.stringify({ cleaned }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("clean-voice-transcript error:", err);
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
