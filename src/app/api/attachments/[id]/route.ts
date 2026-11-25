/**
 * Phase 5 — Ownership-checked attachment download (spec §5 security).
 *
 * Private trade screenshots are NEVER publicly exposed: the route authentic
 * the session, loads the attachment scoped to the requesting user, and only
 * then streams the stored bytes. A foreign (or unknown) attachment id
 * behaves exactly like a missing one — 404 without disclosure.
 */
import { NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";

const MAX_STREAM_BYTES = 5 * 1024 * 1024;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await requireUser();
  const { id } = await params;

  const attachment = await db.tradeAttachment.findFirst({
    where: { id, userId },
    select: { url: true, mimeType: true, originalName: true, sizeBytes: true },
  });
  if (!attachment) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  if (attachment.sizeBytes > MAX_STREAM_BYTES) {
    return NextResponse.json({ error: "File exceeds the size limit." }, { status: 413 });
  }

  // The storage layer writes under UPLOAD_DIR (or .uploads); the URL suffix
  // after the last "/" is the safe filename (UUID + extension, no traversal).
  const filename = path.basename(new URL(attachment.url, "http://x").pathname);
  const root = process.env.UPLOAD_DIR || path.join(process.cwd(), ".uploads");
  const safePath = path.resolve(root, filename);
  if (
    !safePath.startsWith(path.resolve(root) + path.sep) &&
    safePath !== path.resolve(root, filename)
  ) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  try {
    const buf = await fs.readFile(safePath);
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": attachment.mimeType,
        "Content-Disposition": `inline; filename="${(attachment.originalName ?? filename).replace(/["\\\r\n]/g, "")}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
}
