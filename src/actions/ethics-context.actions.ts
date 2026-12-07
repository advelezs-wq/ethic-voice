"use server";

import { safeAction } from "@/lib/actions/safe-action";
import { auth } from "@clerk/nextjs/server";
import { currentUser } from "@/lib/auth/current-user";
import { revalidatePath } from "next/cache";
import prisma from "@/modules/prisma/lib/prisma";
import { isSuperAdmin } from "@/modules/core/utils/permissions";
import { getOrganizationPlanInfo } from "@/modules/core/utils/subscription.utils";
import {
  EthicalContextInput,
  ethicalContextSchema,
} from "@/modules/app/lib/schemas/ethics-context";
import { userEmailOf } from "@/modules/core/utils/super-admin";

// This module is Premium-only. Every action re-verifies both org membership
// (ADMIN role) and plan gating server-side — the API/UI gating in
// plan-restrictions.middleware.ts and usePlanPermissions is not trusted
// alone, since a Server Action can be invoked directly.
async function assertPremiumAdmin(orgId: string): Promise<string> {
  const { userId } = await auth();
  if (!userId) throw new Error("No autorizado");

  const [membership, user, planInfo] = await Promise.all([
    prisma.organizationMembership.findUnique({
      where: { userId_orgId: { userId, orgId } },
    }),
    currentUser(),
    getOrganizationPlanInfo(orgId),
  ]);

  const userEmail = userEmailOf(user);
  const isSuper = Boolean(userEmail && isSuperAdmin(userEmail));

  if (!isSuper) {
    if (!membership || membership.role !== "ADMIN") {
      throw new Error("No tienes permisos para gestionar el contexto ético");
    }
    if (!planInfo || planInfo.planType !== "PREMIUM") {
      throw new Error(
        "El Contexto Ético Organizacional es exclusivo del Plan Premium"
      );
    }
  }

  return userId;
}

async function getEthicalContextImpl(orgId: string) {
  await assertPremiumAdmin(orgId);

  const context = await prisma.organizationEthicalContext.findUnique({
    where: { organizationId: orgId },
  });

  return context;
}

async function upsertEthicalContextImpl(
  orgId: string,
  input: EthicalContextInput
) {
  const userId = await assertPremiumAdmin(orgId);

  const data = ethicalContextSchema.parse(input);

  const context = await prisma.organizationEthicalContext.upsert({
    where: { organizationId: orgId },
    update: {
      businessContext: data.businessContext,
      governanceStructure: data.governanceStructure,
      specialCriteria: data.specialCriteria,
      updatedById: userId,
    },
    create: {
      organizationId: orgId,
      businessContext: data.businessContext,
      governanceStructure: data.governanceStructure,
      specialCriteria: data.specialCriteria,
      updatedById: userId,
    },
  });

  revalidatePath("/app/settings");

  return context;
}

async function listEthicalDocumentsImpl(orgId: string) {
  await assertPremiumAdmin(orgId);

  return prisma.ethicalContextDocument.findMany({
    where: { organizationId: orgId },
    orderBy: [{ isActive: "desc" }, { uploadedAt: "desc" }],
  });
}

async function setEthicalDocumentActiveImpl(
  orgId: string,
  documentId: number,
  isActive: boolean
) {
  await assertPremiumAdmin(orgId);

  // documentId alone isn't proof of ownership — scope by orgId too, same
  // reasoning as department.actions.ts's cross-tenant-id guard.
  const owned = await prisma.ethicalContextDocument.findFirst({
    where: { id: documentId, organizationId: orgId },
    select: { id: true },
  });
  if (!owned) throw new Error("Documento no encontrado");

  const document = await prisma.ethicalContextDocument.update({
    where: { id: documentId },
    data: { isActive },
  });

  revalidatePath("/app/settings");

  return document;
}

async function deleteEthicalDocumentImpl(
  orgId: string,
  documentId: number
) {
  await assertPremiumAdmin(orgId);

  const owned = await prisma.ethicalContextDocument.findFirst({
    where: { id: documentId, organizationId: orgId },
    select: { id: true },
  });
  if (!owned) throw new Error("Documento no encontrado");

  await prisma.ethicalContextDocument.delete({ where: { id: documentId } });

  revalidatePath("/app/settings");
}

// Browser-facing entry points: never throw, return ActionResult (see src/lib/actions).
export const deleteEthicalDocument = safeAction("deleteEthicalDocument", deleteEthicalDocumentImpl);
export const getEthicalContext = safeAction("getEthicalContext", getEthicalContextImpl);
export const listEthicalDocuments = safeAction("listEthicalDocuments", listEthicalDocumentsImpl);
export const setEthicalDocumentActive = safeAction("setEthicalDocumentActive", setEthicalDocumentActiveImpl);
export const upsertEthicalContext = safeAction("upsertEthicalContext", upsertEthicalContextImpl);
