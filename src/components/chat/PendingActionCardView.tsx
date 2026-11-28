import { Check, X } from "lucide-react";
import { useLanguage } from "@/lib/LanguageContext";
import type { PendingActionCard } from "@/hooks/useFinoChat";

export function PendingActionCardView({ action, onResolve }: { action: PendingActionCard; onResolve: (action: PendingActionCard, approve: boolean) => void }) {
  const { t } = useLanguage();

  if (action.status === "approved" || action.status === "rejected") {
    return (
      <div className="ml-8 mt-2 flex items-center gap-1.5 text-xs font-medium text-text-muted">
        {action.status === "approved" ? <Check size={14} className="text-emerald-500" /> : <X size={14} />}
        {action.status === "approved" ? t("actionApproved") : t("actionRejected")}
      </div>
    );
  }

  return (
    <div className="ml-8 mt-2 flex gap-2">
      <button
        onClick={() => onResolve(action, true)}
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
  );
}
