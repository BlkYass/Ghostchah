import { NextRequest, NextResponse } from "next/server";
import { redis, roomKey, MAX_MSGS } from "../../../lib/redis";

export interface ChatMessage {
  id: string;
  sender: string;
  type: "text" | "audio" | "image"; // message type
  cipher?: string;   // encrypted text (text messages)
  mediaUrl?: string; // Cloudinary URL (audio/image — not encrypted, Cloudinary is public)
  ts: number;
}

// GET /api/messages?room=XXXX&since=0
export async function GET(req: NextRequest) {
  const room  = req.nextUrl.searchParams.get("room")?.toUpperCase();
  const since = parseInt(req.nextUrl.searchParams.get("since") ?? "0");
  if (!room) return NextResponse.json({ error: "room required" }, { status: 400 });

  try {
    const raw  = await redis.lrange<ChatMessage>(roomKey(room), 0, -1);
    const msgs = raw.filter(m => m.ts > since);
    return NextResponse.json({ messages: msgs });
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

// POST /api/messages
export async function POST(req: NextRequest) {
  let body: Partial<ChatMessage & { room: string }>;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid JSON" }, { status: 400 }); }

  const { room, sender, type, cipher, mediaUrl, id, ts } = body;
  if (!room || !sender || !type) {
    return NextResponse.json({ error: "room, sender, type required" }, { status: 400 });
  }
  if (type === "text" && !cipher) {
    return NextResponse.json({ error: "cipher required for text" }, { status: 400 });
  }
  if ((type === "audio" || type === "image") && !mediaUrl) {
    return NextResponse.json({ error: "mediaUrl required for audio/image" }, { status: 400 });
  }

  const msg: ChatMessage = {
    id:       id       ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    sender:   sender.slice(0, 20),
    type:     type,
    cipher:   cipher,
    mediaUrl: mediaUrl,
    ts:       ts ?? Date.now(),
  };

  try {
    const key = roomKey(room);
    await redis.rpush(key, msg);
    await redis.ltrim(key, -MAX_MSGS, -1);
    await redis.expire(key, 86_400 * 7); // keep for 7 days
    return NextResponse.json({ ok: true });
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
