import { useCallback, useEffect, useRef } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { Send, ArrowRight, Mic } from "lucide-react";
import { FinoFace } from "@/components/ui/FinoFace";
import { MarkdownText } from "@/components/chat/MarkdownText";
import { useLanguage } from "@/lib/LanguageContext";
import { useFinoChat, type ChatAction, type PendingActionCard } from "@/hooks/useFinoChat";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import { useQuickSheet } from "@/lib/QuickSheetContext";
import { useChartDrawer } from "@/lib/ChartDrawerContext";
import { CHAT_MODE_META, type ChatMode } from "@/lib/chatModes";
import { PendingActionCardView } from "@/components/chat/PendingActionCardView";

type NavTarget = Exclude<NonNullable<ChatAction["target"]>, "networth">;

const TARGET_ROUTES: Record<NavTarget, string> = {
  funds: "/funds",
  calendar: "/calendar",
  loan: "/wallet",
  budget: "/wallet",
  credit: "/wallet",
};

const MODE_EXPRESSION: Record<ChatMode, "content" | "hype" | "roast"> = {
  hype: "hype",
  balanced: "content",
  roast: "roast",
};

export function ChatScreen() {
  const { t } = useLanguage();
  const { mode, messages, historyLoaded, input, setInput, loading, error, sendMessage, showSuggestions, resolveAction, triggerDemoCharge } = useFinoChat();
  const { openSheet } = useQuickSheet();
  const { openDrawer } = useChartDrawer();
  const navigate = useNavigate();
  const location = useLocation();
  const endRef = useRef<HTMLDivElement>(null);

  const handleVoiceTranscript = useCallback(
    (text: string) => {
      if (text) sendMessage(text);
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const { listening, analyzing: voiceAnalyzing, supported: voiceSupported, toggle: toggleVoice } = useVoiceInput(handleVoiceTranscript);

  useEffect(() => {
    const prefill = (location.state as { prefillInput?: string } | null)?.prefillInput;
    if (prefill) {
      setInput(prefill);
      window.history.replaceState({}, "", location.pathname);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleActionClick(action: ChatAction) {
    if (!action.target) return;
    if (action.target === "networth") {
      openDrawer("networth");
      return;
    }
    navigate(TARGET_ROUTES[action.target as NavTarget]);
    openSheet(action.target, action.draft);
  }

  function handleResolve(action: PendingActionCard, approve: boolean, accountId?: string) {
    resolveAction(action, approve, accountId);
  }

  const meta = CHAT_MODE_META[mode];

  useEffect(() => {
    // "auto" (instant) rather than "smooth" — sendMessage's state updates (loading true,
    // then the reply, then loading false) fire this effect several times in quick succession,
    // and stacking animated scrolls on top of each other looked like the chat was bouncing.
    endRef.current?.scrollIntoView({ behavior: "auto" });
  }, [messages, loading]);

  if (!historyLoaded) {
    return (
      <div className="flex h-[calc(100dvh-3.5rem)] items-center justify-center">
        <p className="text-sm text-text-muted">{t("loadingText")}</p>
      </div>
    );
  }

  const suggestions = [t("chatSuggestion1"), t("chatSuggestion2"), t("chatSuggestion3")];

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col px-4 pb-4 pt-3">
      <div className={`pointer-events-none fixed -top-16 left-1/2 h-40 w-72 -translate-x-1/2 rounded-full bg-gradient-to-br ${meta.gradient} opacity-15 blur-3xl transition-colors duration-500`} />

      {/* Demo controls only — simulate a merchant trying to charge right now. Subtle, not part of the pitch, but kept tappable on purpose.
          Netflix: use AFTER canceling it in chat, to show the auto-decline. Gym: use on its own, to show the live "pay or skip?" card. */}
      <button
        aria-hidden
        title="Demo: trigger Netflix charge (already blocked)"
        onClick={() => triggerDemoCharge("Netflix", 25)}
        className="fixed right-3 top-3 z-10 h-4 w-4 rounded-full bg-text-muted/20 active:bg-text-muted/40"
      />
      <button
        aria-hidden
        title="Demo: trigger Gym charge (not blocked — live approve/skip)"
        onClick={() => triggerDemoCharge("Gym", 80)}
        className="fixed right-10 top-3 z-10 h-4 w-4 rounded-full bg-text-muted/20 active:bg-text-muted/40"
      />

      <div className="relative flex-1 space-y-5 overflow-y-auto pb-3">
        {messages.map((m) => (
          <div key={m.id} className={`flex w-full flex-col ${m.role === "user" ? "items-end" : "items-start"}`}>
            {m.role === "user" ? (
              <div className={`max-w-[85%] rounded-3xl px-4 py-2.5 text-sm leading-relaxed break-words bg-gradient-to-br ${meta.gradient} text-white`}>
                <p className="whitespace-pre-wrap break-words">{m.text}</p>
              </div>
            ) : (
              <div className="flex w-full max-w-[92%] gap-2.5">
                <FinoFace size={24} expression={MODE_EXPRESSION[mode]} bg={`bg-gradient-to-br ${meta.gradient}`} className="mt-0.5 shrink-0" />
                <div className="min-w-0 flex-1 overflow-hidden break-words pt-0.5 text-sm leading-relaxed text-text-primary">
                  <MarkdownText text={m.text} />
                </div>
              </div>
            )}
            {m.action?.pendingAction && <PendingActionCardView action={m.action.pendingAction} onResolve={handleResolve} />}
            {m.action?.target && m.action.label && (
              <button
                onClick={() => handleActionClick(m.action!)}
                className="ml-8 mt-2 flex items-center gap-1 rounded-full border border-accent/40 bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent hover:border-accent/70"
              >
                {m.action.label}
                <ArrowRight size={12} />
              </button>
            )}
          </div>
        ))}

        {loading && (
          <div className="flex items-center gap-2.5">
            <FinoFace size={24} expression={MODE_EXPRESSION[mode]} bg={`bg-gradient-to-br ${meta.gradient}`} className="shrink-0" />
            <div className="flex items-center gap-1 py-2">
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-text-muted [animation-delay:-0.3s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-text-muted [animation-delay:-0.15s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-text-muted" />
            </div>
          </div>
        )}

        {error && <div className="rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger">{error}</div>}

        {showSuggestions && (
          <div className="flex flex-wrap gap-2 pt-1">
            {suggestions.map((s) => (
              <button
                key={s}
                onClick={() => sendMessage(s)}
                className="rounded-full border border-border bg-surface px-3.5 py-2 text-xs font-medium text-text-secondary hover:border-accent/50 hover:text-text-primary"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        <div ref={endRef} />
      </div>

      <div className="relative shrink-0 pt-1">
        <div className="flex items-center gap-2 rounded-full border border-border bg-bg-elevated px-4 py-2.5 shadow-sm">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && sendMessage(input)}
            placeholder={listening ? t("chatListening") : voiceAnalyzing ? t("chatAnalyzing") : t("chatPlaceholder")}
            disabled={loading || listening || voiceAnalyzing}
            className="w-full bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted disabled:opacity-60"
          />
          {voiceSupported && (
            <button
              onClick={toggleVoice}
              disabled={loading || voiceAnalyzing}
              title={listening ? t("chatListening") : voiceAnalyzing ? t("chatAnalyzing") : undefined}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
                listening
                  ? "animate-pulse bg-danger text-white"
                  : voiceAnalyzing
                    ? "animate-pulse bg-accent text-white"
                    : "bg-surface text-text-secondary hover:text-text-primary"
              }`}
            >
              <Mic size={15} />
            </button>
          )}
          <button
            onClick={() => sendMessage(input)}
            disabled={loading || !input.trim()}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${meta.gradient} text-white transition-opacity disabled:opacity-40`}
          >
            <Send size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}
