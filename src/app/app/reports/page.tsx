import { ReportFilters } from "@/types/reports";
import { ReportsContentWithTabs } from "@/modules/app/components/reports/ReportsContentWithTabs";
import {
  getReportsWithFilters,
  getArchivedReports,
  getClosedReports,
} from "@/actions/reports.actions";
import { auth } from "@clerk/nextjs/server";
import { resolveOrgId } from "@/modules/core/utils/org-resolver";
import { currentUser } from "@/lib/auth/current-user";
import {
  getUserRoleWithSuperAdmin,
  isSuperAdmin as checkSuperAdmin,
} from "@/modules/core/utils/permissions";
import { UserRole } from "@/types/auth.types";
import { cookies } from "next/headers";
import prisma from "@/modules/prisma/lib/prisma";
import { userEmailOf } from "@/modules/core/utils/super-admin";

interface ReportsPageProps {
  searchParams: Promise<{
    search?: string;
    status?: string;
    severity?: string;
    source?: string;
    dateRange?: string;
    assignee?: string;
    page?: string;
    tab?: string;
    priority?: string;
    departmentId?: string;
    reportType?: string;
    anonymous?: string;
    sla?: string;
  }>;
}

export default async function ReportsPage({ searchParams }: ReportsPageProps) {
  const { userId } = await auth();

  if (!userId) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-ev-night">
            No authenticated
          </h2>
          <p className="text-slate-500">Please sign in to access reports.</p>
        </div>
      </div>
    );
  }

  // Get user details and role
  const clerkUser = await currentUser();
  const userEmail = userEmailOf(clerkUser);
  const isSuperAdmin = userEmail ? checkSuperAdmin(userEmail) : false;
  const orgId = await resolveOrgId();
  const jar = await cookies();
  const superAdminScopeCookie = jar.get("ev_scope")?.value;
  const isGlobalScope = isSuperAdmin && superAdminScopeCookie !== "org";

  if (!isGlobalScope && !orgId) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-ev-night">
            No organization selected
          </h2>
          <p className="text-slate-500">
            Please select an organization to continue.
          </p>
        </div>
      </div>
    );
  }

  // Get user role from database with super admin check
  const userRole = isGlobalScope
    ? UserRole.SUPER_ADMIN
    : await getUserRoleWithSuperAdmin(userId, orgId as string, userEmail);

  let selectedOrganizationName: string | undefined;
  if (!isGlobalScope && orgId) {
    const selectedOrg = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true },
    });
    selectedOrganizationName = selectedOrg?.name;
  }

  const params = await searchParams;
  const {
    search,
    status,
    severity,
    source,
    dateRange,
    assignee,
    page,
    tab,
    priority,
    departmentId,
    reportType,
    anonymous,
    sla,
  } = params;

  const filters: ReportFilters = {
    search: search || "",
    status: status || "all",
    severity: severity || "all",
    source: source || "all",
    dateRange: dateRange || "all",
    assignee: assignee || "all",
    priority: priority || "all",
    departmentId: departmentId || "all",
    reportType: reportType || "all",
    anonymous: anonymous || "all",
    sla: (sla as ReportFilters["sla"]) || "all",
  };

  const currentPage = parseInt(page || "1", 10);
  const pageSize = 20;
  const activeTab = tab || "active"; // Default to active reports

  // For members, modify filters to only show their assigned reports
  let modifiedFilters = filters;
  if (userRole === UserRole.ORG_MEMBER && !isSuperAdmin) {
    modifiedFilters = {
      ...filters,
      assignee: "me", // Force to only show reports assigned to the current user
    };
  }

  // Load both active and archived reports
  const [activeReportsData, archivedReportsData] = await Promise.all([
    getReportsWithFilters(
      modifiedFilters,
      activeTab === "active" ? currentPage : 1,
      pageSize,
      userRole === UserRole.ORG_MEMBER ? userId : undefined
    ),
    getArchivedReports(
      modifiedFilters,
      activeTab === "archived" ? currentPage : 1,
      pageSize,
      userRole === UserRole.ORG_MEMBER ? userId : undefined
    ),
  ]);

  const closedReportsData = await getClosedReports(
    modifiedFilters,
    activeTab === "closed" ? currentPage : 1,
    pageSize,
    userRole === UserRole.ORG_MEMBER ? userId : undefined
  );

  return (
    <div className="space-y-6">
      <ReportsContentWithTabs
        activeReports={{
          reports: activeReportsData.reports,
          totalCount: activeReportsData.totalCount,
        }}
        archivedReports={{
          reports: archivedReportsData.reports,
          totalCount: archivedReportsData.totalCount,
        }}
        closedReports={{
          reports: closedReportsData.reports,
          totalCount: closedReportsData.totalCount,
        } as any}
        initialFilters={modifiedFilters}
        currentPage={currentPage}
        pageSize={pageSize}
        userRole={userRole}
        isSuperAdmin={isSuperAdmin}
        userId={userId}
        organizationId={isGlobalScope ? undefined : orgId || undefined}
        activeTab={activeTab}
        superAdminScope={isGlobalScope ? "all" : "org"}
        selectedOrganizationName={selectedOrganizationName}
      />
    </div>
  );
}
