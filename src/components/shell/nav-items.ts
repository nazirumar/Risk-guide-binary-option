import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard,
  BookOpen,
  Wallet,
  ShieldCheck,
  Calculator,
  Scale,
  BarChart3,
  Plug,
  Target,
  FileText,
  Settings,
  RefreshCw,
  PiggyBank,
  PieChart,
  Trophy,
  Clock,
  Newspaper,
  CreditCard,
  Grid3x3,
  Activity,
  Bell,
  Crosshair,
  FlaskConical,
  Search,
  Blocks,
  UploadCloud,
  ClipboardList,
  CalendarClock,
  Radar,
  Bot,
} from "lucide-react";

/**
 * App navigation items (PROJECT_RULES.md Phase 3 spec):
 *   Dashboard, Trades, Accounts, Risk Rules, Stake Calculator, Analytics,
 *   Goals, Reports, Settings.
 *
 * `mobile` marks which items get the bottom-tab-bar treatment on small screens
 * (limited to 4-5 by the bottom-bar's space).
 */
export type NavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Shown on the bottom tab bar (mobile) */
  mobile?: boolean;
  /** Shorter label for the bottom tab bar (defaults to label) */
  shortLabel?: string;
};

export const NAV_ITEMS: NavItem[] = [
  {
    label: "Dashboard",
    href: "/app/dashboard",
    icon: LayoutDashboard,
    mobile: true,
    shortLabel: "Home",
  },
  { label: "Trades", href: "/app/trades", icon: BookOpen, mobile: true, shortLabel: "Trades" },
  { label: "Accounts", href: "/app/accounts", icon: Wallet, mobile: true, shortLabel: "Accts" },
  {
    label: "Risk Rules",
    href: "/app/risk-rules",
    icon: ShieldCheck,
    mobile: true,
    shortLabel: "Risk",
  },
  { label: "Stake Calculator", href: "/app/stake-calculator", icon: Calculator },
  {
    label: "Forex Scanner",
    href: "/app/forex/scanner",
    icon: Radar,
    mobile: true,
    shortLabel: "Forex",
  },
  { label: "Forex Calculators", href: "/app/forex-calculators", icon: Scale },
  { label: "Forex Trade Planner", href: "/app/forex-planner", icon: ClipboardList },
  { label: "Economic Calendar", href: "/app/forex-calendar", icon: CalendarClock },
  { label: "Forex Risk Center", href: "/app/forex-risk", icon: ShieldCheck },
  { label: "Forex Journal", href: "/app/forex-journal", icon: BookOpen },
  { label: "Forex Analytics", href: "/app/forex-analytics", icon: BarChart3 },
  { label: "Forex Monitoring", href: "/app/forex-monitoring", icon: Activity }, // Phase 10
  { label: "Risk Alert History", href: "/app/forex-alerts", icon: Bell }, // Phase 10
  { label: "Backtesting Lab", href: "/app/forex-backtesting", icon: FlaskConical }, // Phase 11
  { label: "Research", href: "/app/forex-research", icon: Search }, // Phase 12
  { label: "AI Forex Copilot", href: "/app/forex/ai-copilot", icon: Bot }, // Phase 18
  { label: "Strategy Builder", href: "/app/forex-strategies", icon: Blocks }, // Phase 13
  { label: "Portfolio Lab", href: "/app/forex-strategy-portfolio", icon: PieChart }, // Phase 14
  { label: "MT5 Sync", href: "/app/mt5", icon: Plug },
  { label: "Analytics", href: "/app/analytics", icon: BarChart3 },
  { label: "Market Edge", href: "/app/analytics/market-edge", icon: Crosshair },
  { label: "Strategies", href: "/app/strategies", icon: PieChart },
  { label: "Discipline", href: "/app/discipline", icon: Trophy },
  { label: "Sessions", href: "/app/sessions", icon: Clock },
  { label: "Market", href: "/app/market", icon: Activity },
  { label: "Heatmap", href: "/app/market/heatmap", icon: Grid3x3 },
  { label: "News", href: "/app/news", icon: Newspaper },
  { label: "Goals", href: "/app/goals", icon: Target },
  { label: "Reports", href: "/app/reports", icon: FileText },
  { label: "Import", href: "/app/import", icon: UploadCloud },
  { label: "Balance Sync", href: "/app/balance-sync", icon: RefreshCw },
  { label: "Withdrawal", href: "/app/withdrawal", icon: PiggyBank },
  { label: "Billing", href: "/app/billing", icon: CreditCard },
  { label: "Settings", href: "/app/settings", icon: Settings },
];

export const MOBILE_NAV_ITEMS = NAV_ITEMS.filter((n) => n.mobile);
