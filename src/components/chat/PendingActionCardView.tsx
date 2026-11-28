import { useState } from "react";
import { Check, X } from "lucide-react";
import { useLanguage } from "@/lib/LanguageContext";
import { useAccounts } from "@/hooks/useAccounts";
import type { PendingActionCard } from "@/hooks/useFinoChat";

const MONEY_MOVING_TYPES = new Set(["transfer", "held_charge", "crypto_buy"]);

export function PendingActionCardView({
  action,
  onResolve,
}: {
  action: PendingActionCard;
  onResolve: (action: PendingActionCard, approve: boolean, accountId?: string) => void;
}) {
  const { t } = useLanguage();
  const { accounts } = useAccounts();
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const needsAccountPicker = MONEY_MOVING_TYPES.has(action.type) && accounts.length > 1;

  if (action.status === "approved" || action.status === "rejected") {
    return (
      <div className="ml-8 mt-2 flex items-center gap-1.5 text-xs font-medium text-text-muted">
        {action.status === "approved" ? <Check size={14} className="text-emerald-500" /> : <X size={14} />}
        {action.status === "approved" ? t("actionApproved") : t("actionRejected")}
      </div>
    );
  }

  const activeAccountId = selectedAccountId ?? accounts[0]?.id;

  return (
    <div className="ml-8 mt-2 flex flex-col gap-2">
      {needsAccountPicker && (
        <select
          value={activeAccountId}
          onChange={(e) => setSelectedAccountId(e.target.value)}
          className="w-fit rounded-xl border border-border-soft bg-surface px-3 py-1.5 text-xs font-medium text-text-primary"
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.nickname} •••• {a.last4} — {a.balance.toLocaleString()} ₾
            </option>
          ))}
        </select>
      )}
      <div className="flex gap-2">
        <button
          onClick={() => onResolve(action, true, needsAccountPicker ? activeAccountId : undefined)}
          className="rounded-full bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-600"
        >
          {t("actionApprove")}
        </button>
        <button
          onClick={() => onResolve(action, false)}
          className="rounded-full border border-border-soft bg-surface px-4 py-1.5 text-xs font-semibold text-text-muted hover:border-text-muted"
        >
          {t("actionSkip")}
        </button>
      </div>
    </div>
  );
}
