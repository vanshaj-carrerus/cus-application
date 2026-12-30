import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { Logo } from "@/components/layout/logo";
import { PortalNav } from "@/components/layout/portal-nav";
import { Topbar } from "@/components/layout/topbar";
import Link from "next/link";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "CANDIDATE") redirect("/dashboard");

  return (
    <div className="flex min-h-screen w-full flex-col">
      <Topbar
        name={user.name}
        role={user.role}
        start={
          <Link href="/portal" aria-label="RecruitAI, overview">
            <Logo />
          </Link>
        }
      />
      <PortalNav />
      <main className="flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
    </div>
  );
}
