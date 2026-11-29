import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import {
  ShieldCheck,
  TrendingUp,
  AlertTriangle,
  Lock,
  BookOpen,
  BarChart3,
  Radar,
  Layers,
} from "lucide-react";
import { authOptions } from "@/lib/auth";
import { Logo } from "@/components/brand/Logo";
import { Button } from "@/components/ui/button";

/**
 * Public landing page. Authenticated + onboarded users go to /app/dashboard;
 * everyone else sees the marketing landing with links to /login and /register.
 * RiskGuard now covers BOTH Binary Options and Forex, and the copy below must
 * stay market-neutral: binary math and forex math are kept separate in the app.
 * The risk disclaimer footer stays (PROJECT_RULES.md rule #11).
 */
export default async function Home() {
  const session = await getServerSession(authOptions);
  if (session?.user?.emailVerified && session?.user?.isOnboarded) {
    redirect("/app/dashboard");
  }

  return (
    <main className="min-h-screen flex flex-col bg-background text-foreground">
      {/* Hero */}
      <section className="flex-1 flex flex-col items-center justify-center px-6 py-16">
        <div className="max-w-3xl w-full flex flex-col items-center text-center gap-6">
          <div className="flex items-center gap-3">
            <Logo className="size-12" />
            <span className="text-2xl font-bold tracking-tight">RiskGuard</span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-medium">
            <span className="rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-primary">
              Binary Options
            </span>
            <span className="rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-primary">
              Forex
            </span>
            <span className="text-muted-foreground">One discipline system. Two markets.</span>
          </div>

          <h1 className="text-4xl md:text-5xl font-bold tracking-tight">
            Discipline-first money &amp; risk management for Binary Options and Forex traders
          </h1>

          <p className="text-lg text-muted-foreground max-w-2xl">
            RiskGuard helps you size stakes and forex risk, enforce daily loss limits, visualize
            your equity curve, and keep a tamper-proof trade journal across both markets. Built so
            the math always adds up — and the discipline never breaks.
          </p>

          <div className="flex flex-col sm:flex-row gap-3 mt-2 w-full sm:w-auto">
            <Button asChild size="lg" className="h-11 px-8">
              <Link href="/register">Get started free</Link>
            </Button>
            <Button asChild variant="outline" size="lg" className="h-11 px-6">
              <Link href="/login">Sign in</Link>
            </Button>
          </div>

          <p className="text-xs text-muted-foreground mt-1">
            Demo account: <span className="font-mono">demo@riskguard.app</span> /{" "}
            <span className="font-mono">riskguard1234</span>
          </p>
        </div>
      </section>

      {/* Feature preview */}
      <section className="border-t border-border bg-muted/30 px-6 py-12">
        <div className="max-w-6xl mx-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          {[
            {
              icon: Layers,
              title: "Two markets, one system",
              body: "Binary Options and Forex accounts stay separate. Rules, risk, and analytics use the right math for each market.",
            },
            {
              icon: Lock,
              title: "Risk rules & lockouts",
              body: "Per-account max daily loss, consecutive losses, cooldowns. Auto-lockout when you breach a limit.",
            },
            {
              icon: TrendingUp,
              title: "Equity & drawdown",
              body: "See your true equity curve and drawdown — not just balance. Spot ruin-risk before it happens.",
            },
            {
              icon: BookOpen,
              title: "Trade journal",
              body: "Fast, mobile-first trade entry for both markets. Tag emotion, strategy, asset, and filter everything.",
            },
            {
              icon: Radar,
              title: "Forex research & scanner",
              body: "Watchlists, opportunity scoring, planner, backtesting, and MT5 sync on completed candles only. No trade execution.",
            },
            {
              icon: BarChart3,
              title: "Analytics that matter",
              body: "Win rate, break-even, expectancy, profit factor, and forex metrics. By asset, hour, weekday, and emotion.",
            },
            {
              icon: AlertTriangle,
              title: "Martingale guardrails",
              body: "Staking plans including Martingale are OFF by default and ship with explicit red warnings.",
            },
            {
              icon: ShieldCheck,
              title: "Decimal-precise money",
              body: "All money math runs on decimal.js — never floating point. Audited per-user data isolation.",
            },
          ].map((f) => (
            <article
              key={f.title}
              className="rounded-lg border border-border bg-background p-5 flex flex-col gap-3"
            >
              <f.icon className="size-5 text-primary" aria-hidden="true" />
              <h2 className="font-semibold">{f.title}</h2>
              <p className="text-sm text-muted-foreground leading-relaxed">{f.body}</p>
            </article>
          ))}
        </div>
      </section>

      {/* Risk disclaimer — PERMANENT. See PROJECT_RULES.md rule #11. */}
      <footer className="border-t border-border bg-background px-6 py-8 mt-auto">
        <div className="max-w-5xl mx-auto rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
          <p className="flex items-start gap-2">
            <AlertTriangle className="size-5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              <strong className="block font-semibold">Risk Disclaimer</strong>
              Binary options and leveraged forex trading carry a high level of risk and can result
              in the loss of your entire investment. The majority of retail traders lose money.
              RiskGuard is a discipline and tracking tool only — it does not provide financial
              advice, trade signals, or trade execution. Never trade with money you cannot afford to
              lose. If you have a gambling problem, contact a local support helpline.
            </span>
          </p>
        </div>
        <p className="text-xs text-muted-foreground text-center mt-4">
          RiskGuard · Built for Binary Options + Forex · Decision support only
        </p>
      </footer>
    </main>
  );
}
