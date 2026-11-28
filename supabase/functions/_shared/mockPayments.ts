// Hack Days Georgia 2026: "nothing gets charged without your yes."
// This module only ever PROPOSES a money-moving action (a row in pending_actions).
// Execution happens exclusively in approve-action, which is called directly by the
// UI's Approve button — never by the chat model. The chat tools in tools.ts can only
// call the `propose*`/`trigger*` functions below; there is deliberately no `execute`
// or `approve` export here that a tool handler could reach.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { PendingActionCard, PendingActionType } from "./tools.ts";

export const PER_ACTION_LIMIT_GEL = 200;

export interface MockContact {
  name: string;
  /** Georgian mobile number — real Georgian banking apps already let you send by number, so this isn't a stretch. */
  phone: string;
}

// Seeded, fictional contact book — two "მირიან"s on purpose, so a bare first-name
// match is ambiguous and the agent has to ask instead of guessing who gets the money.
// Georgian script for names, since that's what users actually type (the app's system prompt and UI are in Georgian).
export const MOCK_CONTACTS: MockContact[] = [
  { name: "მირიან ბერიძე", phone: "+995 555 12 34 56" },
  { name: "მირიან ლომიძე", phone: "+995 555 98 76 54" },
  { name: "ნიკა გელაშვილი", phone: "+995 599 11 22 33" },
  { name: "ანა ტაბატაძე", phone: "+995 577 44 55 66" },
];

function digitsOnly(s: string): string {
  return s.replace(/\D/g, "");
}

/** Matches by name substring OR phone number (any formatting) — a number is always unambiguous, unlike a name. */
export function findContacts(query: string): MockContact[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const qDigits = digitsOnly(query);
  return MOCK_CONTACTS.filter((c) => {
    if (c.name.toLowerCase().includes(q)) return true;
    if (qDigits.length >= 4 && digitsOnly(c.phone).includes(qDigits)) return true;
    return false;
  });
}

async function getMainAccount(supabase: SupabaseClient, userId: string) {
  const { data, error } = await supabase
    .from("bank_accounts")
    .select("id, balance, nickname")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as { id: string; balance: number; nickname: string } | null;
}

interface ProposeResult {
  error?: string;
  card?: PendingActionCard;
}

export async function proposeTransfer(
  supabase: SupabaseClient,
  userId: string,
  input: { recipientQuery: string; amount: number; reason?: string }
): Promise<ProposeResult> {
  const { recipientQuery, amount, reason } = input;
  if (amount <= 0) return { error: "Error: amount must be a positive number." };
  if (amount > PER_ACTION_LIMIT_GEL) {
    return { error: `Error: ${amount} GEL is over the ${PER_ACTION_LIMIT_GEL} GEL per-action limit. Propose a smaller amount, or tell the user to do this one from the Wallet tab directly.` };
  }

  const matches = findContacts(recipientQuery);
  if (matches.length === 0) {
    return { error: `Error: no contact matching "${recipientQuery}" was found by name or phone number. Ask the user for the exact name or number.` };
  }
  if (matches.length > 1) {
    const listing = matches.map((m) => `${m.name} (${m.phone})`).join(", ");
    return { error: `Ambiguous recipient — more than one contact matches "${recipientQuery}": ${listing}. Ask the user which one they mean, or ask for the phone number directly, before proposing anything.` };
  }

  const account = await getMainAccount(supabase, userId);
  if (!account) return { error: "Error: no bank account found to send money from." };
  if (account.balance < amount) return { error: `Error: insufficient balance — the account only has ${account.balance} GEL.` };

  const { data, error } = await supabase
    .from("pending_actions")
    .insert({
      user_id: userId,
      type: "transfer",
      amount,
      recipient_name: matches[0].name,
      reason: reason ?? null,
      from_account_id: account.id,
    })
    .select()
    .single();
  if (error) return { error: `Error: ${error.message}` };

  return { card: toCard(data) };
}

export async function proposeSubscriptionCancel(
  supabase: SupabaseClient,
  userId: string,
  input: { merchant: string }
): Promise<ProposeResult> {
  const merchant = input.merchant.trim();
  if (!merchant) return { error: "Error: merchant is required." };

  const { data: existing } = await supabase.from("merchant_blocklist").select("id").eq("user_id", userId).eq("merchant", merchant).maybeSingle();
  if (existing) return { error: `${merchant} is already blocked — it can't charge this account again.` };

  const { data, error } = await supabase
    .from("pending_actions")
    .insert({ user_id: userId, type: "subscription_cancel", merchant })
    .select()
    .single();
  if (error) return { error: `Error: ${error.message}` };

  return { card: toCard(data) };
}

/** Demo-only: simulates a merchant trying to charge the card right now. Auto-declines silently if already blocked. */
export async function triggerHeldCharge(
  supabase: SupabaseClient,
  userId: string,
  input: { merchant: string; amount: number }
): Promise<{ autoDeclined: boolean; card?: PendingActionCard; error?: string }> {
  const { merchant, amount } = input;

  const { data: blocked } = await supabase.from("merchant_blocklist").select("id").eq("user_id", userId).eq("merchant", merchant).maybeSingle();
  if (blocked) return { autoDeclined: true };

  const account = await getMainAccount(supabase, userId);
  if (!account) return { autoDeclined: false, error: "No bank account found." };

  const { data, error } = await supabase
    .from("pending_actions")
    .insert({ user_id: userId, type: "held_charge", merchant, amount, from_account_id: account.id })
    .select()
    .single();
  if (error) return { autoDeclined: false, error: error.message };

  return { autoDeclined: false, card: toCard(data) };
}

export interface ResolveResult {
  error?: string;
  receipt?: { type: PendingActionType; amount?: number; merchant?: string; recipientName?: string; newBalance?: number };
}

/** Called ONLY from approve-action, which the UI hits directly — never reachable from the chat/LLM path.
 * `accountId` is the card the user picked on the approval card; falls back to the account the action was proposed against if omitted. */
export async function approvePendingAction(supabase: SupabaseClient, userId: string, actionId: string, accountId?: string): Promise<ResolveResult> {
  const { data: row, error } = await supabase.from("pending_actions").select("*").eq("id", actionId).eq("user_id", userId).maybeSingle();
  if (error) return { error: error.message };
  if (!row) return { error: "Action not found." };
  if (row.status !== "pending") return { error: `This action is already ${row.status}.` };
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await supabase.from("pending_actions").update({ status: "expired", resolved_at: new Date().toISOString() }).eq("id", actionId);
    return { error: "This action expired — ask Fino to propose it again." };
  }

  if (row.type === "subscription_cancel") {
    const { error: blockError } = await supabase.from("merchant_blocklist").insert({ user_id: userId, merchant: row.merchant });
    if (blockError) return { error: blockError.message };
    await markResolved(supabase, actionId, "approved");
    return { receipt: { type: "subscription_cancel", merchant: row.merchant } };
  }

  // transfer and held_charge both debit the account on approval.
  const amount = row.amount as number;
  const sourceAccountId = accountId ?? row.from_account_id;
  // Scoped to userId even though RLS already enforces it — a chosen accountId comes straight from
  // the client, so this is the one place that must re-verify it's actually this user's own card.
  const { data: account, error: acctError } = await supabase.from("bank_accounts").select("id, balance").eq("id", sourceAccountId).eq("user_id", userId).maybeSingle();
  if (acctError || !account) return { error: "Source account not found." };
  if (account.balance < amount) return { error: `Insufficient balance — only ${account.balance} GEL available.` };

  const newBalance = account.balance - amount;
  const { error: debitError } = await supabase.from("bank_accounts").update({ balance: newBalance }).eq("id", account.id);
  if (debitError) return { error: debitError.message };

  // Mirror every real money movement into the regular expense list, so it shows up in the
  // Wallet tab and counts toward budgets/history — not just a silent balance change.
  const note = row.type === "transfer" ? `გადარიცხვა — ${row.recipient_name}` : (row.merchant as string);
  const { error: txError } = await supabase.from("transactions").insert({ user_id: userId, type: "expense", amount, category: "other", note });
  if (txError) console.error("Failed to record transaction for approved action:", txError.message);

  await markResolved(supabase, actionId, "approved");
  return {
    receipt: {
      type: row.type as PendingActionType,
      amount,
      merchant: row.merchant ?? undefined,
      recipientName: row.recipient_name ?? undefined,
      newBalance,
    },
  };
}

/** Called ONLY from reject-action, which the UI hits directly. */
export async function rejectPendingAction(supabase: SupabaseClient, userId: string, actionId: string): Promise<ResolveResult> {
  const { data: row, error } = await supabase.from("pending_actions").select("status").eq("id", actionId).eq("user_id", userId).maybeSingle();
  if (error) return { error: error.message };
  if (!row) return { error: "Action not found." };
  if (row.status !== "pending") return { error: `This action is already ${row.status}.` };

  await markResolved(supabase, actionId, "rejected");
  return { receipt: undefined };
}

async function markResolved(supabase: SupabaseClient, actionId: string, status: "approved" | "rejected") {
  await supabase.from("pending_actions").update({ status, resolved_at: new Date().toISOString() }).eq("id", actionId);
}

function toCard(row: Record<string, unknown>): PendingActionCard {
  return {
    id: row.id as string,
    type: row.type as PendingActionType,
    amount: (row.amount as number | null) ?? undefined,
    merchant: (row.merchant as string | null) ?? undefined,
    recipientName: (row.recipient_name as string | null) ?? undefined,
    reason: (row.reason as string | null) ?? undefined,
    expiresAt: row.expires_at as string,
  };
}
