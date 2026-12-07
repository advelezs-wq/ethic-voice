import { auth } from "@clerk/nextjs/server";
import { currentUser } from "@/lib/auth/current-user";
import { redirect } from "next/navigation";
import { SecurityDashboard } from "@/modules/app/components/security/SecurityDashboard";
import { isSuperAdmin } from "@/modules/core/utils/permissions";
import { userEmailOf } from "@/modules/core/utils/super-admin";

export default async function SecurityPage() {
  // Get authenticated user
  const { userId } = await auth();
  
  if (!userId) {
    redirect("/auth/sign-in");
  }

  // Get user data from Clerk
  const clerkUser = await currentUser();
  
  if (!clerkUser) {
    redirect("/auth/sign-in");
  }

  // Check if user is super admin based on email
  const userEmail = userEmailOf(clerkUser);
  if (!userEmail || !isSuperAdmin(userEmail)) {
    redirect("/app"); // Redirect to dashboard if not super admin
  }

  return (
    <div className="container mx-auto px-6 py-8">
      <SecurityDashboard userRole="SUPER_ADMIN" />
    </div>
  );
} 