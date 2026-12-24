import { redirect } from "next/navigation";

/** The old read-only Team list now lives in Users & roles, where people can also be invited and managed. */
export default function RecruitersPage() {
  redirect("/admin/users");
}
