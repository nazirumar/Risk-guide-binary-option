import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/server/lib/require-user";
import { getOrCreateScannerConfig, saveScannerConfig } from "@/server/lib/scanner";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ ok: false, message: "Unauthorized." }, { status: 401 });
  }
  const rl = await rateLimit(`scanner:api:config:get:${session.user.id}`, 60, 600);
  if (!rl.success) {
    return NextResponse.json({ ok: false, message: "Rate limit exceeded." }, { status: 429 });
  }
  try {
    const { userId } = await requireUser();
    const config = await getOrCreateScannerConfig(userId);
    return NextResponse.json({ ok: true, config });
  } catch {
    return NextResponse.json({ ok: false, message: "Unauthorized." }, { status: 401 });
  }
}

async function save(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ ok: false, message: "Unauthorized." }, { status: 401 });
  }
  const rl = await rateLimit(`scanner:api:config:post:${session.user.id}`, 30, 600);
  if (!rl.success) {
    return NextResponse.json({ ok: false, message: "Rate limit exceeded." }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const { userId } = await requireUser();
    const config = await saveScannerConfig(userId, body);
    return NextResponse.json({ ok: true, config });
  } catch (e) {
    if (e instanceof z.ZodError) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of e.issues) {
        const key = issue.path.join(".") || "form";
        if (!fieldErrors[key]) fieldErrors[key] = issue.message;
      }
      return NextResponse.json(
        { ok: false, message: "Validation failed.", fieldErrors },
        { status: 400 },
      );
    }
    return NextResponse.json({ ok: false, message: "Unable to save config." }, { status: 400 });
  }
}

export const POST = save;
export const PUT = save;
