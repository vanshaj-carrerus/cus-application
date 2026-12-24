import { NextResponse, type NextRequest } from "next/server";
import { connectDB } from "@/lib/db/mongodb";
import { User } from "@/lib/models/User";
import { verifyPassword, signSession } from "@/lib/auth/session";
import { setSessionCookie } from "@/lib/auth/session-cookie";
import { errorToResponse } from "@/lib/api/handler";

export async function POST(req: NextRequest) {
  try {
    const { email, password } = (await req.json()) as { email?: string; password?: string };
    if (!email || !password) {
      return NextResponse.json({ error: "Email and password are required" }, { status: 400 });
    }

    await connectDB();
    const user = await User.findOne({ email: email.toLowerCase().trim(), isActive: true, deletedAt: null }).select("+passwordHash");
    if (!user) {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }

    await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });

    const token = await signSession({
      sub: String(user._id),
      email: user.email,
      role: user.role,
      name: user.name,
      candidateId: user.candidateId ? String(user.candidateId) : undefined,
      tv: user.tokenVersion ?? 0,
    });

    const res = NextResponse.json({
      user: { id: user._id, name: user.name, email: user.email, role: user.role },
    });
    setSessionCookie(res, req, token);
    return res;
  } catch (err) {
    return errorToResponse(err);
  }
}
