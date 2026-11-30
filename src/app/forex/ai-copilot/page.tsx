import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** Short URL alias. The protected workspace lives under /app. */
export default function CopilotShortUrlPage() {
  redirect("/app/forex/ai-copilot");
}
