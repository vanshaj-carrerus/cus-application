import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { hashHelperToken } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { HelperToken } from "@/lib/models/HelperToken";

const LABEL = "Agent extension";

/** "Connect" for the all-portal agent extension: a token this person's agent uses to act as them (up to 5 browsers; the oldest is dropped). */
export const POST = withAuth(async (_req, { user }) => {
  await connectDB();
  const active = await HelperToken.find({ userId: user.sub, label: LABEL, revokedAt: { $exists: false } }).sort({ createdAt: -1 }).select("_id");
  const surplus = active.slice(4).map((t) => t._id);
  if (surplus.length) await HelperToken.updateMany({ _id: { $in: surplus } }, { $set: { revokedAt: new Date() } });
  const token = randomBytes(32).toString("base64url");
  await HelperToken.create({ userId: user.sub, tokenHash: hashHelperToken(token), label: LABEL });
  return NextResponse.json({ token });
}, "assist:use");

export const GET = withAuth(async (_req, { user }) => {
  await connectDB();
  const active = await HelperToken.findOne({ userId: user.sub, label: LABEL, revokedAt: { $exists: false } }).sort({ createdAt: -1 });
  return NextResponse.json({ connected: !!active, lastUsedAt: active?.lastUsedAt ?? null });
}, "assist:use");
