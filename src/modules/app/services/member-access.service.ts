/**
 * Acceso de miembros gestionado por el superadmin.
 *
 * Casos reales que resuelve:
 *  - El cliente dejó vencer la invitación y nunca entró: la organización queda
 *    sin administrador. Si la persona ya creó su cuenta por su lado, inicia
 *    sesión y cae al onboarding (no tiene membresía). `addMemberDirect` le da
 *    acceso sin depender del enlace, y si no tiene cuenta se la crea con una
 *    contraseña temporal.
 *  - El cliente olvidó la contraseña y no sabe restablecerla:
 *    `resetMemberPassword` le asigna una contraseña temporal que el superadmin
 *    le envía. Cierra las demás sesiones abiertas de esa cuenta.
 */
import { OrganizationRole } from "@prisma/client";
import prisma from "@/modules/prisma/lib/prisma";
import { isSuperAdmin } from "@/modules/core/utils/permissions";
import { recalculateOrganizationSeatUsage } from "@/modules/core/utils/subscription.utils";
import { ClientAdminError } from "./client-admin.service";

type ClerkUserLike = {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  emailAddresses?: { emailAddress: string }[];
};

export type MemberAccessClerk = {
  users: {
    getUserList: (q: { emailAddress: string[] }) => Promise<unknown>;
    createUser: (p: Record<string, unknown>) => Promise<ClerkUserLike>;
    updateUser: (id: string, p: Record<string, unknown>) => Promise<unknown>;
  };
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES: OrganizationRole[] = [OrganizationRole.ADMIN, OrganizationRole.MEMBER, OrganizationRole.VIEWER];

/** Contraseña temporal fácil de dictar: sin 0/O, 1/l/I. 13 caracteres. */
export function temporaryPassword() {
  const pick = (chars: string, n: number) =>
    Array.from({ length: n }, () => chars[crypto.getRandomValues(new Uint32Array(1))[0] % chars.length]).join("");
  return (
    pick("ABCDEFGHJKLMNPQRSTUVWXYZ", 3) +
    pick("abcdefghijkmnpqrstuvwxyz", 5) +
    pick("23456789", 3) +
    pick("!#$%*?", 2)
  );
}

function clerkList(result: unknown): ClerkUserLike[] {
  if (Array.isArray(result)) return result;
  const data = (result as { data?: unknown })?.data;
  return Array.isArray(data) ? (data as ClerkUserLike[]) : [];
}

function clerkErrorMessage(err: unknown) {
  const e = (err as { errors?: { message?: string; longMessage?: string }[] })?.errors?.[0];
  return e?.longMessage || e?.message || "error en el servicio de acceso";
}

export async function addMemberDirect(
  orgId: string,
  input: { email: unknown; name?: unknown; role?: unknown },
  clerk: MemberAccessClerk,
) {
  const email = String(input.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new ClientAdminError("Escribe un correo válido.");
  if (isSuperAdmin(email)) throw new ClientAdminError("Ese correo es de un superadmin; no se agrega como miembro.");
  const role = ROLES.includes(input.role as OrganizationRole) ? (input.role as OrganizationRole) : OrganizationRole.ADMIN;

  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { id: true, name: true } });
  if (!org) throw new ClientAdminError("Organización no encontrada", 404);

  const fullName = String(input.name || "").trim();
  const parts = fullName.split(/\s+/).filter(Boolean);

  // 1) Cuenta de acceso: la que ya exista o una nueva con contraseña temporal.
  let clerkUser =
    clerkList(await clerk.users.getUserList({ emailAddress: [email] }).catch(() => []))[0] ?? null;
  let tempPassword: string | null = null;
  if (!clerkUser) {
    tempPassword = temporaryPassword();
    try {
      clerkUser = await clerk.users.createUser({
        emailAddress: [email],
        firstName: parts[0] || undefined,
        lastName: parts.slice(1).join(" ") || undefined,
        password: tempPassword,
        skipPasswordChecks: true,
      });
    } catch (err) {
      throw new ClientAdminError(`No se pudo crear la cuenta: ${clerkErrorMessage(err)}`, 502);
    }
  }

  // 2) Usuario en BD, membresía con departamento por defecto e invitaciones
  //    pendientes de ese correo marcadas como aceptadas.
  const existingMembership = await prisma.organizationMembership.findUnique({
    where: { userId_orgId: { userId: clerkUser.id, orgId } },
    select: { id: true },
  });
  await prisma.$transaction(async (tx) => {
    await tx.user.upsert({
      where: { id: clerkUser.id },
      update: {},
      create: {
        id: clerkUser.id,
        email,
        firstName: clerkUser.firstName || parts[0] || null,
        lastName: clerkUser.lastName || parts.slice(1).join(" ") || null,
      },
    });
    let dept = await tx.department.findFirst({ where: { orgId, isDefault: true } });
    if (!dept) {
      dept = await tx.department.upsert({
        where: { orgId_slug: { orgId, slug: "general" } },
        update: { isDefault: true },
        create: { orgId, name: "General", slug: "general", isDefault: true },
      });
    }
    await tx.organizationMembership.upsert({
      where: { userId_orgId: { userId: clerkUser.id, orgId } },
      update: { role },
      create: { userId: clerkUser.id, orgId, role, departmentId: dept.id },
    });
    await tx.user.update({ where: { id: clerkUser.id }, data: { hasCompletedOrgSetup: true } });
    await tx.organizationInvitation.updateMany({
      where: { orgId, email: { equals: email, mode: "insensitive" }, status: "pending" },
      data: { status: "accepted" },
    });
    if (role === OrganizationRole.ADMIN) {
      // Si la organización no tenía dueño (cliente creado por invitación), este
      // administrador pasa a serlo.
      await tx.organization.updateMany({ where: { id: orgId, userId: null }, data: { userId: clerkUser.id } });
    }
  });

  try {
    await recalculateOrganizationSeatUsage(orgId);
  } catch (e) {
    console.error("[member-access] seat recalculation failed", e);
  }

  return {
    email,
    role,
    organizationName: org.name,
    account: tempPassword ? ("created" as const) : ("existing" as const),
    alreadyMember: Boolean(existingMembership),
    tempPassword,
  };
}

export async function resetMemberPassword(orgId: string, memberId: string, clerk: MemberAccessClerk) {
  const membership = await prisma.organizationMembership.findUnique({
    where: { id: memberId },
    include: { user: { select: { id: true, email: true } }, organization: { select: { name: true } } },
  });
  if (!membership || membership.orgId !== orgId) throw new ClientAdminError("Miembro no encontrado", 404);
  if (isSuperAdmin(membership.user.email)) {
    throw new ClientAdminError("No se puede cambiar la contraseña de un superadmin desde aquí.", 403);
  }

  const password = temporaryPassword();
  try {
    await clerk.users.updateUser(membership.user.id, {
      password,
      skipPasswordChecks: true,
      signOutOfOtherSessions: true,
    });
  } catch (err) {
    throw new ClientAdminError(`No se pudo cambiar la contraseña: ${clerkErrorMessage(err)}`, 502);
  }

  return {
    email: membership.user.email,
    organizationName: membership.organization.name,
    tempPassword: password,
  };
}
