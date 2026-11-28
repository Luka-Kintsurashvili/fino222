import { useEffect, useMemo, useRef, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthContext";
import { useLanguage } from "@/lib/LanguageContext";
import { useAccounts } from "@/hooks/useAccounts";
import { useTransactions } from "@/hooks/useTransactions";
import { useFunds } from "@/hooks/useFunds";
import { useAssets } from "@/hooks/useAssets";
import { useLiabilities } from "@/hooks/useLiabilities";
import { useReminders } from "@/hooks/useReminders";
import { useBudgetPlan } from "@/hooks/useBudgetPlan";
import { budgetCategories, type BudgetCategoryKey } from "@/data/budgetCategories";
import { currentMonthExpensesByCategory } from "@/lib/budgetPace";
import { CHAT_MODE_META, type ChatMode } from "@/lib/chatModes";
import { formatGEL } from "@/lib/format";

function daysUntil(dueDate: string): number {
  const today = new Date().toISOString().slice(0, 10);
  return Math.ceil((new Date(dueDate).getTime() - new Date(today).getTime()) / 86_400_000);
}

export type PendingActionType = "transfer" | "subscription_cancel" | "held_charge" | "crypto_buy";

export interface PendingActionCard {
  id: string;
  type: PendingActionType;
  amount?: number;
  merchant?: string;
  recipientName?: string;
  reason?: string;
  expiresAt: string;
  /** Set locally once resolved, so the card stops showing Approve/Skip. */
  status?: "pending" | "approved" | "rejected";
}

export interface ChatAction {
  target?: "funds" | "calendar" | "loan" | "networth" | "budget" | "credit";
  label?: string;
  /** A drafted recurring-payment suggestion to pre-fill for review — the user must still save it themselves. */
  draft?: { name: string; amount: number; day_of_month: number };
  /** Rendered as an Approve/Skip card; resolved by calling approve-action/reject-action directly, never through the chat model. */
  pendingAction?: PendingActionCard;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  action?: ChatAction;
}

const NON_CONVERSATION_IDS = new Set(["welcome", "reminders-banner"]);

export function useFinoChat() {
  const { t, language } = useLanguage();
  const { user } = useAuth();
  const mode: ChatMode = "balanced";
  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: "welcome", role: "assistant", text: t("chatWelcomeBalanced") },
  ]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { totalBalance, refresh: refreshAccounts } = useAccounts();
  const { transactions, expenses, expensesByCategory } = useTransactions();
  const { funds } = useFunds();
  const { liquidTotal, nonliquidTotal } = useAssets();
  const { total: liabilitiesTotal } = useLiabilities();
  const { dueSoon, acknowledgeReminder, refresh: refreshReminders } = useReminders();
  const { plan: budgetPlan } = useBudgetPlan();
  const bannerShownRef = useRef(false);

  // Load persisted history so the conversation survives route navigation and page reloads.
  useEffect(() => {
    let cancelled = false;
    setHistoryLoaded(false);

    async function fetchHistory() {
      // Newest 100, not oldest 100 — ascending+limit was silently cutting off every message
      // past the first 100 ever sent, so a long-running chat never showed anything recent.
      const { data, error } = await supabase.from("chat_messages").select("*").order("created_at", { ascending: false }).limit(100);
      return { data: data ? [...data].reverse() : data, error };
    }

    async function loadHistory() {
      if (!user || !isSupabaseConfigured) {
        if (!cancelled) setHistoryLoaded(true);
        return;
      }

      let { data, error: fetchError } = await fetchHistory();
      if (fetchError) {
        // A stale/expired session is the most common cause — refresh and retry once before
        // giving up, so a transient auth hiccup doesn't make real history look like it vanished.
        console.error("Failed to load chat history, retrying after session refresh:", fetchError.message);
        await supabase.auth.refreshSession();
        ({ data, error: fetchError } = await fetchHistory());
      }
      if (cancelled) return;

      if (fetchError) {
        console.error("Failed to load chat history after retry:", fetchError.message);
        setError(t("chatHistoryLoadError"));
      } else if (data && data.length > 0) {
        setMessages(data.map((m) => ({ id: m.id, role: m.role, text: m.text, action: m.action ?? undefined })));
      }
      setHistoryLoaded(true);
    }

    loadHistory();
    return () => {
      cancelled = true;
    };
  }, [user?.id, t]);

  useEffect(() => {
    if (!historyLoaded || bannerShownRef.current || dueSoon.length === 0) return;
    bannerShownRef.current = true;

    const lines = dueSoon.map((r) => {
      const days = daysUntil(r.due_date);
      const when = days <= 0 ? t("dueToday") : t("dueInDays").replace("{days}", String(days));
      const amountPart = r.amount != null ? ` (${formatGEL(r.amount)})` : "";
      return `- ${r.label}${amountPart} — ${when}`;
    });
    const text = `${t("reminderBannerIntro").replace("{count}", String(dueSoon.length))}\n${lines.join("\n")}`;

    setMessages((prev) => [...prev, { id: "reminders-banner", role: "assistant", text }]);
    dueSoon.forEach((r) => acknowledgeReminder(r.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyLoaded, dueSoon]);

  useEffect(() => {
    setMessages((prev) => {
      if (prev.length === 1 && prev[0].id === "welcome") {
        return [{ id: "welcome", role: "assistant", text: t(CHAT_MODE_META[mode].welcomeKey) }];
      }
      return prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  const spentByCategory = useMemo(() => currentMonthExpensesByCategory(expenses), [expenses]);

  const snapshot = useMemo(() => {
    const now = new Date();
    const monthPrefix = now.toISOString().slice(0, 7);
    const monthTx = transactions.filter((tx) => tx.date.startsWith(monthPrefix));
    const monthlyIncome = monthTx.filter((tx) => tx.type === "income").reduce((s, tx) => s + tx.amount, 0);
    const monthlyExpenses = monthTx.filter((tx) => tx.type === "expense").reduce((s, tx) => s + tx.amount, 0);

    const topCategories = [...expensesByCategory.entries()]
      .sort(([, a], [, b]) => b - a)
      .slice(0, 3)
      .map(([key, amount]) => ({
        category: budgetCategories.find((c) => c.key === key)?.label ?? key,
        amount,
      }));

    // Only included when the user has actually saved a budget — lets Fino ground suggestions
    // like "category X still has Y GEL left, redirect some of that" in real numbers instead
    // of guessing which category has room.
    const categoryBudgets = budgetPlan
      ? (Object.keys(budgetPlan.amounts) as BudgetCategoryKey[]).map((key) => {
          const budgeted = budgetPlan.amounts[key];
          const spent = spentByCategory[key] ?? 0;
          return {
            category: budgetCategories.find((c) => c.key === key)?.label ?? key,
            budgeted,
            spent,
            remaining: budgeted - spent,
          };
        })
      : undefined;

    return {
      totalBalance,
      netWorth: liquidTotal + nonliquidTotal - liabilitiesTotal,
      monthlyIncome,
      monthlyExpenses,
      topCategories,
      funds: funds.map((f) => ({ name: f.name, saved: f.saved_amount, target: f.target_amount })),
      liabilitiesTotal,
      categoryBudgets,
    };
  }, [transactions, expensesByCategory, totalBalance, liquidTotal, nonliquidTotal, liabilitiesTotal, funds, budgetPlan, spentByCategory]);

  async function persistMessage(message: ChatMessage) {
    if (!user || !isSupabaseConfigured) return;
    // Pass the client-generated id through explicitly, so the DB row's id matches the one
    // held in React state — otherwise a later update-by-id (e.g. settling a resolved action
    // card) targets an id that was never actually written and silently matches nothing.
    const { error: insertError } = await supabase
      .from("chat_messages")
      .insert({ id: message.id, user_id: user.id, role: message.role, text: message.text, action: message.action ?? null });
    if (insertError) console.error("Failed to persist chat message:", insertError.message);
  }

  async function sendMessage(text: string) {
    if (!text.trim() || loading) return;
    const userMessage: ChatMessage = { id: crypto.randomUUID(), role: "user", text: text.trim() };
    const history = [...messages, userMessage];
    setMessages(history);
    setInput("");
    setError(null);
    setLoading(true);
    await persistMessage(userMessage);

    const payload = {
      messages: history.filter((m) => !NON_CONVERSATION_IDS.has(m.id)).map((m) => ({ role: m.role, text: m.text })),
      mode,
      snapshot,
      language,
    };
    let { data, error: fnError } = await supabase.functions.invoke("chat", { body: payload });

    // A stale/expired session surfaces as a 401 here — refresh and retry once instead of
    // immediately failing, so a routine token expiry doesn't look like a broken reply.
    if (fnError && (fnError as { context?: unknown }).context instanceof Response && (fnError as { context: Response }).context.status === 401) {
      await supabase.auth.refreshSession();
      ({ data, error: fnError } = await supabase.functions.invoke("chat", { body: payload }));
    }

    setLoading(false);

    if (fnError) {
      let detail = fnError.message;
      let isAuthError = false;
      const context = (fnError as { context?: unknown }).context;
      if (context instanceof Response) {
        isAuthError = context.status === 401;
        const body = await context.clone().json().catch(() => null);
        if (body?.error) detail = body.error;
      }
      setError(isAuthError ? t("chatSessionExpired") : detail || t("chatErrorGeneric"));
      return;
    }

    const assistantMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      text: data?.text ?? t("chatErrorGeneric"),
      action: data?.action ?? undefined,
    };
    setMessages((prev) => [...prev, assistantMessage]);
    await persistMessage(assistantMessage);
    refreshReminders();
  }

  async function settleCard(actionId: string, status: "approved" | "rejected") {
    let updatedMessageId: string | null = null;
    let updatedAction: ChatAction | null = null;
    setMessages((prev) =>
      prev.map((m) => {
        if (m.action?.pendingAction?.id !== actionId) return m;
        updatedMessageId = m.id;
        updatedAction = { ...m.action, pendingAction: { ...m.action!.pendingAction!, status } };
        return { ...m, action: updatedAction };
      })
    );
    // Persist the resolved status so reloading the page doesn't show Approve/Skip again
    // for an action that's already been decided (the backend blocks re-approval regardless, but the UI should match).
    if (updatedMessageId && user && isSupabaseConfigured) {
      const { error: updateError } = await supabase.from("chat_messages").update({ action: updatedAction }).eq("id", updatedMessageId);
      if (updateError) console.error("Failed to persist resolved action:", updateError.message);
    }
  }

  async function appendAssistantNote(text: string, action?: ChatAction) {
    const note: ChatMessage = { id: crypto.randomUUID(), role: "assistant", text, action };
    setMessages((prev) => [...prev, note]);
    await persistMessage(note);
  }

  /** Called directly from the Approve/Skip buttons — never goes through the chat model. `accountId` is the card the user picked on the approval card, if any. */
  async function resolveAction(action: PendingActionCard, approve: boolean, accountId?: string) {
    const { data, error: fnError } = await supabase.functions.invoke(approve ? "approve-action" : "reject-action", { body: { actionId: action.id, accountId } });
    if (fnError) {
      const body = fnError instanceof Object && "context" in fnError && (fnError as { context?: Response }).context instanceof Response
        ? await (fnError as { context: Response }).context.clone().json().catch(() => null)
        : null;
      const message: string = body?.error ?? "";
      // A stale card (resolved before this session loaded, or double-tapped) — reconcile
      // the UI to match instead of surfacing the raw backend error as a chat message.
      const alreadyMatch = /already (approved|rejected|expired)/.exec(message);
      if (alreadyMatch) {
        const resolved = alreadyMatch[1] === "approved" ? "approved" : "rejected";
        await settleCard(action.id, resolved);
        return;
      }
      await appendAssistantNote(message || t("chatErrorGeneric"));
      return;
    }

    await settleCard(action.id, approve ? "approved" : "rejected");

    if (!approve) {
      await appendAssistantNote(t("actionSkipped"));
      return;
    }

    const receipt = data?.receipt as
      | { type: PendingActionType; amount?: number; merchant?: string; recipientName?: string; newBalance?: number; solAmount?: number; txSignature?: string; explorerUrl?: string }
      | undefined;
    if (receipt?.type === "subscription_cancel") {
      await appendAssistantNote(t("actionMerchantBlocked").replace("{merchant}", receipt.merchant ?? ""));
    } else if (receipt?.type === "transfer") {
      await appendAssistantNote(t("actionTransferSent").replace("{amount}", String(receipt.amount)).replace("{name}", receipt.recipientName ?? ""));
    } else if (receipt?.type === "held_charge") {
      await appendAssistantNote(t("actionChargePaid").replace("{merchant}", receipt.merchant ?? "").replace("{amount}", String(receipt.amount)));
    } else if (receipt?.type === "crypto_buy") {
      const text = t("actionCryptoBought")
        .replace("{sol}", receipt.solAmount?.toFixed(5) ?? "")
        .replace("{amount}", String(receipt.amount))
        .replace("{link}", receipt.explorerUrl ?? "");
      await appendAssistantNote(text);
    }
    refreshAccounts();
  }

  /** Demo control only: simulates a merchant trying to charge right now. */
  async function triggerDemoCharge(merchant: string, amount: number) {
    const { data, error: fnError } = await supabase.functions.invoke("demo-trigger-charge", { body: { merchant, amount } });
    if (fnError) {
      await appendAssistantNote(t("chatErrorGeneric"));
      return;
    }
    if (data?.autoDeclined) {
      await appendAssistantNote(t("actionAutoDeclined").replace("{merchant}", merchant));
      return;
    }
    await appendAssistantNote(t("actionHeldChargePrompt").replace("{merchant}", merchant).replace("{amount}", String(amount)), { pendingAction: data.card });
  }

  const showSuggestions = messages.length === 1 && messages[0].id === "welcome" && !loading;

  return {
    mode,
    messages,
    historyLoaded,
    input,
    setInput,
    loading,
    error,
    sendMessage,
    showSuggestions,
    snapshot,
    resolveAction,
    triggerDemoCharge,
  };
}
