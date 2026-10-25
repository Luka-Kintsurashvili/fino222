# ფინო (Fino)

AI financial assistant for Georgia — pulls your accounts, expenses and liabilities
from multiple banks through Open Banking, understands them, and lets you manage
your money by just chatting with it.

Built for the GITA/NBG AI & Open Banking Hackathon 2026.

## Stack

- **Frontend:** Vite + React 19 + TypeScript, Tailwind CSS v4, React Router v7, Recharts
- **Backend:** Supabase (Postgres, Auth, Row-Level Security, Deno Edge Functions)
- **Chat model:** OpenAI (`gpt-6-luna`) with function calling — the model never
  invents numbers, it only calls tools backed by real database queries
- **Open Banking:** TBC Open Banking sandbox (OAuth2 consent flow), plus a
  demo/mock client for environments without live sandbox credentials
- **Market data:** daily sync from Georgia's government price-transparency
  portal ([ekalata.gov.ge](https://ekalata.gov.ge)) for discount matching

## Getting started

```bash
npm install
npm run dev
```

### Supabase setup

1. Create a project at [supabase.com](https://supabase.com).
2. Copy `.env.example` to `.env.local` and fill in your project URL and anon key:
   ```
   VITE_SUPABASE_URL=https://your-project.supabase.co
   VITE_SUPABASE_ANON_KEY=your-anon-key
   ```
3. Apply the SQL files in `supabase/migrations/` in order (via the Supabase SQL
   editor, or `supabase db push` with the CLI) to create all tables — accounts,
   expenses, goals, calendar payments, budget plans, chat history — with
   row-level security.
4. Enable **Email** auth under Authentication → Providers (on by default). To
   enable **Google OAuth**, add your Google OAuth client ID/secret under
   Authentication → Providers → Google, and set the redirect URL Supabase gives
   you in your Google Cloud Console credentials.

Without these env vars the app still runs — auth and Supabase-backed features
show a "sign in required" state instead of erroring.

### Edge functions (chat + Open Banking)

The chat assistant and Open Banking sync run as Supabase Edge Functions
(`supabase/functions/`), not in the browser — this keeps the OpenAI key and
bank credentials server-side, never shipped to the client.

```bash
supabase secrets set OPENAI_API_KEY=your-key-here
supabase functions deploy chat
supabase functions deploy tbc-consent-start
supabase functions deploy tbc-consent-callback
supabase functions deploy tbc-demo-connect
supabase functions deploy tbc-demo-sync
supabase functions deploy tbc-sync
supabase functions deploy tbc-status
supabase functions deploy ekalata-sync
```

Without `OPENAI_API_KEY` configured, the chat function returns a clear
"not configured" error instead of failing silently.

## Architecture overview

- `src/components/` — feature UI, one folder per domain (`chat`, `budget`,
  `loan`, `accounts`, `calendar`, `funds`, `currency`, `layout`, `onboarding`)
- `src/hooks/` — data-fetching and state hooks (`useFinoChat`, `useBudgetPlan`,
  etc.), one per Supabase-backed resource
- `src/lib/` — pure, framework-free calculation and formatting logic (budget
  math, loan math, reckless-spend detection, i18n)
- `supabase/functions/chat/` — the chat edge function: builds the system
  prompt, calls OpenAI with function-calling tools, and relays only tool
  results back to the user
- `supabase/functions/_shared/` — pure calculation modules (budget, loan,
  credit risk, discount matching, TBC client) shared between the edge
  functions and the client. Deno edge functions can't resolve the Vite `@/`
  alias, so shared logic is kept as plain, dependency-free TypeScript and
  mirrored into `src/lib/` where the client needs it too
- `supabase/migrations/` — SQL schema + RLS policies, applied in filename order
- `ml/` — offline training pipeline for the AI1 credit-risk model (baseline,
  logistic regression, gradient boosting comparison, fairness check, SHAP
  explainability); `ml/model_card.md` has the full write-up. Only the trained
  logistic-regression coefficients (`ml/artifacts/credit_risk_lr.json`) ship
  with the app, ported to pure arithmetic in
  `supabase/functions/_shared/creditRisk.ts` — zero ML runtime in production

## Guardrails (anti-hallucination design)

This is the core design principle of the app, enforced structurally rather
than by prompting alone:

- **The model never invents a number.** Every figure Fino states — balances,
  budget remaining, discount prices, loan terms, credit-risk reasons — comes
  from a tool call that runs a real query or a deterministic calculation in
  `supabase/functions/_shared/`. If a tool has no matching data, it returns an
  explicit "no real data for that" response, and the system prompt instructs
  the model to pass that through rather than guess.
- **The LLM drafts, the user approves.** Nothing is saved, paid, or sent
  without an explicit click from the user — chat only ever proposes an action
  and shows a confirmation sheet.
- **Deterministic math, explainable by design.** Budget pace, loan
  comparisons, and the credit-risk estimate (`_shared/creditRisk.ts`) are
  plain arithmetic — standardize → weighted sum → sigmoid, or direct formulas
  — with reason codes read straight off the computation (sorted
  `|coefficient × standardized value|`), not a black-box model response. The
  credit-risk score is explicitly labeled an estimate, not a real lending
  decision, and the PTI affordability rule is applied as a separate policy
  layer after the model score, never learned by it.
- **Memory is explicit and reversible.** The `remember_fact` tool is
  restricted to clear, unambiguous statements the user actually made — not
  test input or ambiguous phrasing — and anything remembered can be deleted
  by the user.
- **Row-level security everywhere.** Every Supabase table scopes reads/writes
  to `auth.uid()`, so one user's financial data is never reachable by another.

## Third-party licenses

All dependencies are permissively licensed open-source packages — no
proprietary or restricted-license code is included:

| Package | License |
|---|---|
| react / react-dom | MIT |
| react-router-dom | MIT |
| @supabase/supabase-js | MIT |
| recharts | MIT |
| lucide-react | ISC |
| vite / @vitejs/plugin-react | MIT |
| tailwindcss / @tailwindcss/vite | MIT |
| typescript | Apache-2.0 |
| oxlint | MIT |

See `package.json` / `package-lock.json` for the full dependency tree and
exact versions.

## Currency rates

The ვალუტა tab calls the free, keyless [open.er-api.com](https://open.er-api.com)
endpoint client-side. If it's unreachable, the UI falls back to static
approximate rates and shows a notice.

## Live demo

A deployed instance runs at **https://fino222.vercel.app** (frontend on
Vercel, backend on Supabase — see env vars and secrets above).
