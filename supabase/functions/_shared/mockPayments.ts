// Hack Days Georgia 2026: "nothing gets charged without your yes."
// This module only ever PROPOSES a money-moving action (a row in pending_actions).
// Execution happens exclusively in approve-action, which is called directly by the
// UI's Approve button — never by the chat model. The chat tools in tools.ts can only
// call the `propose*`/`trigger*` functions below; there is deliberately no `execute`
// or `approve` export here that a tool handler could reach.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { PendingActionCard, PendingActionType } from "./tools.ts";
import { executeCryptoBuy } from "./solana.ts";

let adminClient: SupabaseClient | null = null;
/** Service-role client — ONLY for the one case where we must look across users (resolving a
 * phone number to a real Fino account). Never used for anything a user's own RLS-scoped client can do. */
function getAdminClient(): SupabaseClient {
  if (!adminClient) {
    adminClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  }
  return adminClient;
}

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

export async function getMainAccount(supabase: SupabaseClient, userId: string) {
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

interface RealRecipient {
  userId: string;
  accountId: string;
  displayName: string;
}

/** Resolves a phone number to a REAL registered Fino user, server-side only — never exposes
 * anything about another user beyond what's needed to route a transfer to their own account. */
async function findRealUserByPhone(phoneQuery: string, excludeUserId: string): Promise<RealRecipient | null> {
  const digits = digitsOnly(phoneQuery);
  if (digits.length < 7) return null; // too short to be a real phone number — avoid accidental matches

  const admin = getAdminClient();
  const { data: profiles } = await admin.from("profiles").select("user_id, phone");
  // Substring match, same tolerance as findContacts — handles a query with or without the country code.
  const match = (profiles ?? []).find((p) => {
    if (p.user_id === excludeUserId) return false;
    const stored = digitsOnly(p.phone ?? "");
    return stored.includes(digits) || digits.includes(stored);
  });
  if (!match) return null;

  const { data: account } = await admin
    .from("bank_accounts")
    .select("id")
    .eq("user_id", match.user_id)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!account) return null; // registered a phone but has no account to receive into yet

  const { data: userRes } = await admin.auth.admin.getUserById(match.user_id);
  const displayName = (userRes?.user?.user_metadata?.full_name as string | undefined) || "Fino-ს მომხმარებელი";

  return { userId: match.user_id, accountId: account.id, displayName };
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

  // A phone number is checked against REAL registered Fino users first — it's unambiguous,
  // and sending to an actual account is the whole point. Falls back to the mock contact book
  // (by name or by a number that isn't anyone's real registered phone).
  const digits = digitsOnly(recipientQuery);
  const realRecipient = digits.length >= 7 ? await findRealUserByPhone(recipientQuery, userId) : null;

  let recipientName: string;
  let recipientUserId: string | null = null;

  if (realRecipient) {
    recipientName = realRecipient.displayName;
    recipientUserId = realRecipient.userId;
  } else {
    const matches = findContacts(recipientQuery);
    if (matches.length === 0) {
      return { error: `Error: no contact matching "${recipientQuery}" was found by name or phone number, and no registered Fino user has that number. Ask the user for the exact name or number.` };
    }
    if (matches.length > 1) {
      const listing = matches.map((m) => `${m.name} (${m.phone})`).join(", ");
      return { error: `Ambiguous recipient — more than one contact matches "${recipientQuery}": ${listing}. Ask the user which one they mean, or ask for the phone number directly, before proposing anything.` };
    }
    recipientName = matches[0].name;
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
      recipient_name: recipientName,
      recipient_user_id: recipientUserId,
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
  receipt?: {
    type: PendingActionType;
    amount?: number;
    merchant?: string;
    recipientName?: string;
    newBalance?: number;
    solAmount?: number;
    txSignature?: string;
    explorerUrl?: string;
  };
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

    // A blocked merchant can never charge again, so a matching calendar entry for it is now
    // stale — clean up both tables a bill could have been added to.
    const merchant = row.merchant as string;
    await supabase.from("calendar_payments").delete().eq("user_id", userId).ilike("name", `%${merchant}%`);
    await supabase.from("reminders").delete().eq("user_id", userId).ilike("label", `%${merchant}%`);

    await markResolved(supabase, actionId, "approved");
    return { receipt: { type: "subscription_cancel", merchant: row.merchant } };
  }

  // transfer, held_charge and crypto_buy all debit the account on approval.
  const amount = row.amount as number;
  const sourceAccountId = accountId ?? row.from_account_id;
  // Scoped to userId even though RLS already enforces it — a chosen accountId comes straight from
  // the client, so this is the one place that must re-verify it's actually this user's own card.
  const { data: account, error: acctError } = await supabase.from("bank_accounts").select("id, balance").eq("id", sourceAccountId).eq("user_id", userId).maybeSingle();
  if (acctError || !account) return { error: "Source account not found." };
  if (account.balance < amount) return { error: `Insufficient balance — only ${account.balance} GEL available.` };

  let cryptoReceipt: { solAmount: number; txSignature: string; explorerUrl: string } | undefined;
  if (row.type === "crypto_buy") {
    const result = await executeCryptoBuy(userId, amount);
    if (result.error) return { error: result.error };
    cryptoReceipt = result.receipt!;
  }

  const newBalance = account.balance - amount;
  const { error: debitError } = await supabase.from("bank_accounts").update({ balance: newBalance }).eq("id", account.id);
  if (debitError) return { error: debitError.message };

  // Mirror every real money movement into the regular expense list, so it shows up in the
  // Wallet tab and counts toward budgets/history — not just a silent balance change.
  const note =
    row.type === "transfer"
      ? `გადარიცხვა — ${row.recipient_name}`
      : row.type === "crypto_buy"
        ? `SOL ყიდვა — ${cryptoReceipt!.solAmount.toFixed(5)} SOL (devnet)`
        : (row.merchant as string);
  const { error: txError } = await supabase.from("transactions").insert({ user_id: userId, type: "expense", amount, category: "other", note });
  if (txError) console.error("Failed to record transaction for approved action:", txError.message);

  // A transfer to a REAL registered Fino user actually credits their account too — real
  // money movement between two Fino users, not just a debit into the void.
  if (row.type === "transfer" && row.recipient_user_id) {
    const admin = getAdminClient();
    const { data: recipientAccount } = await admin
      .from("bank_accounts")
      .select("id, balance")
      .eq("user_id", row.recipient_user_id)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (recipientAccount) {
      await admin.from("bank_accounts").update({ balance: recipientAccount.balance + amount }).eq("id", recipientAccount.id);
      await admin.from("transactions").insert({
        user_id: row.recipient_user_id,
        type: "income",
        amount,
        category: "other",
        note: `გადმორიცხვა მიღებულია${row.reason ? ` — ${row.reason}` : ""}`,
      });
    }
  }

  await markResolved(supabase, actionId, "approved");
  return {
    receipt: {
      type: row.type as PendingActionType,
      amount,
      merchant: row.merchant ?? undefined,
      recipientName: row.recipient_name ?? undefined,
      newBalance,
      solAmount: cryptoReceipt?.solAmount,
      txSignature: cryptoReceipt?.txSignature,
      explorerUrl: cryptoReceipt?.explorerUrl,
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
