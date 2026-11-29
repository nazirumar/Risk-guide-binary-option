import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";
import { AuthProvider } from "@/components/providers/AuthProvider";
import { ThemeProvider } from "@/components/providers/ThemeProvider";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://risk-guide-binary-option.vercel.app"),
  title: "RiskGuard — Money & Risk Management for Binary Options and Forex Traders",
  description:
    "RiskGuard is a discipline-first money & risk management app for binary options and forex traders. Track trades, enforce daily limits, size forex risk, scan watchlists, and stay in control.",
  keywords: [
    "RiskGuard",
    "binary options",
    "forex",
    "forex risk management",
    "forex scanner",
    "money management",
    "risk management",
    "trading journal",
    "trading discipline",
    "drawdown",
  ],
  authors: [{ name: "RiskGuard" }],
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "48x48" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
  manifest: "/manifest.json",
  openGraph: {
    title: "RiskGuard",
    description: "Money & risk management for binary options and forex traders",
    siteName: "RiskGuard",
    type: "website",
    images: [{ url: "/icon-512.png", width: 512, height: 512, alt: "RiskGuard" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "RiskGuard",
    description: "Money & risk management for binary options and forex traders",
    images: ["/icon-512.png"],
  },
};

// themeColor must live in viewport (not metadata) since Next.js 15+.
export const viewport = {
  themeColor: "#0f172a",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        <AuthProvider>
          <ThemeProvider>{children}</ThemeProvider>
        </AuthProvider>
        <Toaster />
      </body>
    </html>
  );
}
