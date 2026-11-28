import { Trash2 } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { budgetCategories } from "@/data/budgetCategories";
import { formatGEL } from "@/lib/format";
import { useLanguage } from "@/lib/LanguageContext";
import type { Transaction } from "@/types/transaction";
import type { Project } from "@/types/project";

interface TransactionListProps {
  transactions: Transaction[];
  onDelete: (id: string) => void;
  projects?: Project[];
  onAssignProject?: (transactionId: string, projectId: string | null) => void;
}

export function TransactionList({ transactions, onDelete, projects, onAssignProject }: TransactionListProps) {
  const { t } = useLanguage();

  if (transactions.length === 0) {
    return (
      <Card className="flex flex-col items-center gap-2 py-10 text-center">
        <p className="text-sm text-text-secondary">{t("noExpenses")}</p>
      </Card>
    );
  }

  return (
    <Card className="divide-y divide-border-soft">
      {transactions.map((transaction) => {
        const isIncome = transaction.type === "income";
        const category = budgetCategories.find((c) => c.key === transaction.category);
        const Icon = category?.icon;
        return (
          <div key={transaction.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white ${
                isIncome ? "bg-success" : (category?.colorClass ?? "bg-text-muted")
              }`}
            >
              {Icon && <Icon size={16} />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-text-primary">{transaction.note || category?.label}</p>
              <p className="text-xs text-text-muted">
                {category?.label} · {transaction.date}
              </p>
              {projects && onAssignProject && (
                <select
                  value={transaction.project_id ?? ""}
                  onChange={(e) => onAssignProject(transaction.id, e.target.value || null)}
                  className="mt-1 max-w-[9rem] rounded-md border border-border-soft bg-surface px-1.5 py-0.5 text-[11px] text-text-secondary"
                >
                  <option value="">{t("noProject")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <p className={`shrink-0 font-mono text-sm font-semibold tabular ${isIncome ? "text-success" : "text-danger"}`}>
              {isIncome ? "+" : "-"}
              {formatGEL(transaction.amount)}
            </p>
            <button
              onClick={() => onDelete(transaction.id)}
              className="shrink-0 rounded-lg p-1.5 text-text-muted hover:bg-danger-soft hover:text-danger"
              aria-label={t("delete")}
            >
              <Trash2 size={14} />
            </button>
          </div>
        );
      })}
    </Card>
  );
}
