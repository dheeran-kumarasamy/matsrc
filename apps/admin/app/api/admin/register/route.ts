import { prisma } from "@matsrc/db";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { hashPassword } from "@/lib/password";
import { registerAdminUser } from "@/lib/admin-register";

export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    const body = (await request.json().catch(() => ({}))) as {
      name?: string;
      email?: string;
      password?: string;
      menus?: string[];
    };

    const result = await registerAdminUser(
      { prisma, hashPassword },
      {
        sessionEmail: session?.user?.email ?? null,
        name: body.name,
        email: body.email,
        password: body.password,
        menus: body.menus,
      }
    );

    return NextResponse.json(result.body, { status: result.status });
  } catch {
    return NextResponse.json({ message: "Registration failed" }, { status: 500 });
  }
}
