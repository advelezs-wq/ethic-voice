/* eslint-disable @typescript-eslint/no-explicit-any */
"use server";

import { safeAction } from "@/lib/actions/safe-action";
import { auth } from "@clerk/nextjs/server";
import { currentUser } from "@/lib/auth/current-user";
import prisma from "@/modules/prisma/lib/prisma";
import { revalidatePath } from "next/cache";
import { notificationsService } from "@/modules/app/services/notifications.service";
import { Prisma } from "@prisma/client";
import { pusherServer } from "@/modules/app/lib/pusher";
import { v2 as cloudinary } from "cloudinary";
import { primaryEmailOf } from "@/modules/core/utils/super-admin";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

async function safePusherTrigger(
  channel: string,
  event: string,
  data: object
): Promise<void> {
  try {
    await pusherServer.trigger(channel, event, data);
  } catch (err) {
    console.error("[pusher] trigger failed:", channel, event, err);
  }
}

export interface ChatMessage {
  id: number;
  content: string;
  createdAt: string;
  updatedAt: string;
  authorId: string;
  authorName: string;
  authorEmail?: string;
  authorAvatarUrl?: string;
  isInternal: boolean;
  isEdited: boolean;
  parentId?: number;
  mentions?: Array<{ userId: string; userName: string }>;
  attachments: Array<{
    id: number;
    filename: string;
    fileUrl: string;
    fileSize: number;
    mimeType: string;
  }>;
  reactions: Array<{
    emoji: string;
    count: number;
    hasReacted: boolean;
    users: Array<{ userId: string; userName: string }>;
  }>;
  replies?: ChatMessage[];
  readBy: Array<{ userId: string; userName: string; readAt: string; avatarUrl?: string }>;
}

async function getReportMessagesImpl(
  reportId: number,
  options?: {
    includeInternal?: boolean;
    parentId?: number | null;
    limit?: number;
    cursor?: number;
  }
): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
  const { userId } = await auth();

  if (!userId) {
    throw new Error("No autorizado");
  }

  const { orgId } = await (
    await import("@/modules/core/utils/org-resolver")
  ).assertUserCanAccessReport(reportId);

  const {
    includeInternal = true,
    parentId = null,
    limit = 50,
    cursor,
  } = options || {};

  const where: Prisma.ReportCommentWhereInput = {
    submissionId: reportId,
    submission: { orgId },
    parentId: parentId,
  };

  if (!includeInternal) {
    where.isInternal = false;
  }

  if (cursor) {
    where.id = { lt: cursor };
  }

  const messages = await prisma.reportComment.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    include: {
      attachments: true,
      reactions: true,
      readBy: true,
      replies: {
        include: {
          attachments: true,
          reactions: true,
          readBy: true,
        },
        orderBy: { createdAt: "asc" },
        take: 3,
      },
    },
  });

  // Resolve avatar URLs for authors and readers (batch via Clerk)
  const { clerkClient } = await import("@clerk/nextjs/server");
  const userIds = new Set<string>();
  messages.forEach((m) => {
    userIds.add(m.authorId);
    m.readBy.forEach((r) => userIds.add(r.userId));
    m.replies?.forEach((r) => {
      userIds.add(r.authorId);
      r.readBy.forEach((rb) => userIds.add(rb.userId));
    });
  });
  let idToImage: Record<string, string | undefined> = {};
  try {
    const cc = typeof clerkClient === "function" ? await clerkClient() : (clerkClient as any);
    const list = await cc.users.getUserList({ userId: Array.from(userIds) });
    const usersArray = Array.isArray(list) ? list : list?.data || [];
    idToImage = Object.fromEntries(usersArray.map((u: any) => [u.id, u.imageUrl]));
  } catch {}

  const hasMore = messages.length > limit;
  if (hasMore) {
    messages.pop();
  }

  const processedMessages: ChatMessage[] = messages.map((message) => ({
    id: message.id,
    content: message.content,
    createdAt: message.createdAt.toISOString(),
    updatedAt: message.updatedAt.toISOString(),
    authorId: message.authorId,
    authorName: message.authorName,
    authorEmail: message.authorEmail || undefined,
    authorAvatarUrl: idToImage[message.authorId],
    isInternal: message.isInternal,
    isEdited: message.isEdited,
    parentId: message.parentId || undefined,
    mentions:
      (message.mentions as Array<{ userId: string; userName: string }>) || [],
    attachments: message.attachments.map((att) => ({
      id: att.id,
      filename: att.filename,
      fileUrl: att.fileUrl,
      fileSize: att.fileSize,
      mimeType: att.mimeType,
    })),
    reactions: processReactions(message.reactions, userId),
    readBy: message.readBy.map((r) => ({
      userId: r.userId,
      userName: r.userName,
      readAt: r.readAt.toISOString(),
      avatarUrl: idToImage[r.userId],
    })),
    replies: message.replies?.map((reply) => ({
      id: reply.id,
      content: reply.content,
      createdAt: reply.createdAt.toISOString(),
      updatedAt: reply.updatedAt.toISOString(),
      authorId: reply.authorId,
      authorName: reply.authorName,
      authorEmail: reply.authorEmail || undefined,
      authorAvatarUrl: idToImage[reply.authorId],
      isInternal: reply.isInternal,
      isEdited: reply.isEdited,
      parentId: reply.parentId || undefined,
      mentions:
        (reply.mentions as Array<{ userId: string; userName: string }>) || [],
      attachments: reply.attachments.map((att) => ({
        id: att.id,
        filename: att.filename,
        fileUrl: att.fileUrl,
        fileSize: att.fileSize,
        mimeType: att.mimeType,
      })),
      reactions: processReactions(reply.reactions, userId),
      readBy: reply.readBy.map((r) => ({
        userId: r.userId,
        userName: r.userName,
        readAt: r.readAt.toISOString(),
        avatarUrl: idToImage[r.userId],
      })),
    })),
  }));

  return {
    messages: processedMessages.reverse(),
    hasMore,
  };
}

// Powers the @mention autocomplete in the chat composer. Scoped by the
// report's own organization (via assertUserCanAccessReport) rather than a
// caller-supplied orgId, so a caller can't probe another organization's
// roster by passing an arbitrary reportId — access is denied the same way
// reading the report itself would be.
async function searchMentionCandidatesImpl(
  reportId: number,
  query: string
): Promise<Array<{ userId: string; userName: string }>> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error("No autorizado");
  }

  const { orgId } = await (
    await import("@/modules/core/utils/org-resolver")
  ).assertUserCanAccessReport(reportId);

  const trimmed = query.trim();
  if (!trimmed) return [];

  const members = await prisma.organizationMembership.findMany({
    where: {
      orgId,
      user: {
        OR: [
          { firstName: { contains: trimmed, mode: "insensitive" } },
          { lastName: { contains: trimmed, mode: "insensitive" } },
          { email: { contains: trimmed, mode: "insensitive" } },
        ],
      },
    },
    include: { user: true },
    take: 8,
  });

  return members
    .filter((m) => m.userId !== userId)
    .map((m) => ({
      userId: m.userId,
      userName:
        [m.user.firstName, m.user.lastName].filter(Boolean).join(" ") ||
        m.user.email,
    }));
}

async function sendMessageImpl(
  reportId: number,
  content: string,
  options?: {
    isInternal?: boolean;
    parentId?: number;
    mentions?: Array<{ userId: string; userName: string }>;
    attachmentIds?: number[];
  }
): Promise<ChatMessage> {
  const { userId } = await auth();
  const user = await currentUser();

  if (!userId || !user) {
    throw new Error("No autorizado");
  }

  const submission = await (
    await import("@/modules/core/utils/org-resolver")
  ).assertUserCanWriteToReport(reportId);

  if (submission.status === "ARCHIVED") {
    throw new Error("Cannot send messages to archived reports");
  }

  const message = await prisma.$transaction(async (tx) => {
    const newMessage = await tx.reportComment.create({
      data: {
        submissionId: reportId,
        content,
        authorId: userId,
        authorName: user.fullName || "Unknown User",
        authorEmail: primaryEmailOf(user),
        isInternal: options?.isInternal || false,
        parentId: options?.parentId,
        mentions: options?.mentions || [],
      },
      include: {
        attachments: true,
        reactions: true,
        readBy: true,
      },
    });

    // Update attachments with the new message ID. attachmentIds are plain
    // sequential ints supplied by the client — without the
    // uploadedByUserId check, any authenticated user could claim another
    // user's still-orphaned upload (from a different report, even a
    // different organization) just by guessing a nearby id, leaking that
    // file into their own case's chat.
    if (options?.attachmentIds && options.attachmentIds.length > 0) {
      await tx.commentAttachment.updateMany({
        where: {
          id: { in: options.attachmentIds },
          commentId: null, // Only update orphaned attachments
          uploadedByUserId: userId,
        },
        data: { commentId: newMessage.id },
      });
    }

    await tx.reportActivity.create({
      data: {
        submissionId: reportId,
        action: "COMMENT_ADDED",
        details: {
          commentId: newMessage.id,
          isInternal: options?.isInternal || false,
          hasAttachments:
            !!(options?.attachmentIds && options.attachmentIds.length > 0),
          isReply: !!options?.parentId,
        },
        userId,
        userName: user.fullName || "Unknown User",
      },
    });

    if (options?.attachmentIds && options.attachmentIds.length > 0) {
      return await tx.reportComment.findUnique({
        where: { id: newMessage.id },
        include: {
          attachments: true,
          reactions: true,
          readBy: true,
        },
      });
    }

    return newMessage;
  });

  // Send real-time update with full message including attachments
  const fullMessage: ChatMessage = {
    id: message!.id,
    content: message!.content,
    createdAt: message!.createdAt.toISOString(),
    updatedAt: message!.updatedAt.toISOString(),
    authorId: message!.authorId,
    authorName: message!.authorName,
    authorEmail: message!.authorEmail || undefined,
    authorAvatarUrl: user.imageUrl || undefined,
    isInternal: message!.isInternal,
    isEdited: message!.isEdited,
    parentId: message!.parentId || undefined,
    mentions:
      (message!.mentions as Array<{ userId: string; userName: string }>) || [],
    attachments: message!.attachments.map((att) => ({
      id: att.id,
      filename: att.filename,
      fileUrl: att.fileUrl,
      fileSize: att.fileSize,
      mimeType: att.mimeType,
    })),
    reactions: [],
    readBy: [],
  };

  await safePusherTrigger(`private-report-${reportId}`, "new-message", {
    message: fullMessage,
  });

  // Send notifications to assigned members about new comment
  try {
    const report = await prisma.formSubmission.findUnique({
      where: { id: reportId },
      select: {
        orgId: true,
        isAnonymous: true,
        reporterEmail: true,
        trackingToken: true,
        organization: { select: { name: true } },
        assignments: { select: { userId: true } },
      },
    });

    if (report && report.assignments.length > 0) {
      for (const assignment of report.assignments) {
        // Don't notify the comment author
        if (assignment.userId !== userId) {
          await notificationsService.createNotification({
            userId: assignment.userId,
            orgId: report.orgId,
            type: "REPORT_COMMENT_ADDED",
            title: "Nuevo Comentario",
            message: `${user.fullName || "Un usuario"} agregó un comentario al reporte REP-${String(reportId).padStart(6, "0")}`,
            actionUrl: `/app/reports/${reportId}`,
            reportId,
            channel: "IN_APP",
            metadata: {
              commentAuthor: user.fullName || "Usuario",
              commentPreview: content.substring(0, 100),
              reportTitle: `REP-${String(reportId).padStart(6, "0")}`,
              isInternal: options?.isInternal || false,
            },
          });
        }
      }
    }

    // Public (non-internal) messages reach the reporter on /track/[code].
    // Only non-anonymous reporters have an email on file to be pushed to —
    // anonymous reporters rely on the "new message" indicator on that page.
    if (
      !(options?.isInternal || false) &&
      report &&
      !report.isAnonymous &&
      report.reporterEmail
    ) {
      await notificationsService.notifyReporterOfNewMessage({
        reporterEmail: report.reporterEmail,
        // Must be the opaque trackingToken, not the sequential id — this
        // becomes the /track/[code] link the reporter actually clicks.
        trackingCode: `REP-${report.trackingToken}`,
        orgName: report.organization.name,
        messagePreview: content.substring(0, 150),
      });
    }
  } catch (notificationError) {
    console.error("Error sending comment notifications:", notificationError);
    // Don't fail the comment creation if notifications fail
  }

  revalidatePath(`/app/reports/${reportId}`);

  return fullMessage;
}

async function editMessageImpl(
  messageId: number,
  content: string
): Promise<ChatMessage> {
  const { userId } = await auth();

  if (!userId) {
    throw new Error("Unauthorized");
  }

  const message = await prisma.reportComment.findFirst({
    where: {
      id: messageId,
      authorId: userId,
    },
    select: { submissionId: true },
  });

  if (!message) {
    throw new Error("Message not found or unauthorized");
  }

  await (
    await import("@/modules/core/utils/org-resolver")
  ).assertUserCanWriteToReport(message.submissionId);

  const updatedMessage = await prisma.reportComment.update({
    where: { id: messageId },
    data: {
      content,
      isEdited: true,
      updatedAt: new Date(),
    },
    include: {
      attachments: true,
      reactions: true,
      readBy: true,
    },
  });

  await safePusherTrigger(
    `private-report-${updatedMessage.submissionId}`,
    "message-updated",
    {
      messageId,
      content,
      updatedAt: updatedMessage.updatedAt.toISOString(),
    }
  );

  revalidatePath(`/app/reports/${message.submissionId}`);

  return {
    id: updatedMessage.id,
    content: updatedMessage.content,
    createdAt: updatedMessage.createdAt.toISOString(),
    updatedAt: updatedMessage.updatedAt.toISOString(),
    authorId: updatedMessage.authorId,
    authorName: updatedMessage.authorName,
    authorEmail: updatedMessage.authorEmail || undefined, // Convert null to undefined
    isInternal: updatedMessage.isInternal,
    isEdited: updatedMessage.isEdited,
    parentId: updatedMessage.parentId || undefined,
    mentions:
      (updatedMessage.mentions as Array<{
        userId: string;
        userName: string;
      }>) || [],
    attachments: updatedMessage.attachments.map((att) => ({
      id: att.id,
      filename: att.filename,
      fileUrl: att.fileUrl,
      fileSize: att.fileSize,
      mimeType: att.mimeType,
    })),
    reactions: processReactions(updatedMessage.reactions, userId),
    readBy: updatedMessage.readBy.map((r) => ({
      userId: r.userId,
      userName: r.userName,
      readAt: r.readAt.toISOString(),
    })),
  };
}

async function deleteMessageImpl(messageId: number): Promise<void> {
  const { userId } = await auth();

  if (!userId) {
    throw new Error("Unauthorized");
  }

  const message = await prisma.reportComment.findFirst({
    where: {
      id: messageId,
      authorId: userId,
    },
    select: { submissionId: true },
  });

  if (!message) {
    throw new Error("Message not found or unauthorized");
  }

  await (
    await import("@/modules/core/utils/org-resolver")
  ).assertUserCanWriteToReport(message.submissionId);

  const submissionId = message.submissionId;

  await prisma.reportComment.delete({
    where: { id: messageId },
  });

  await safePusherTrigger(`private-report-${submissionId}`, "message-deleted", {
    messageId,
  });

  revalidatePath(`/app/reports/${message.submissionId}`);
}

async function toggleReactionImpl(
  messageId: number,
  emoji: string
): Promise<void> {
  const { userId } = await auth();
  const user = await currentUser();

  if (!userId || !user) {
    throw new Error("Unauthorized");
  }

  const message = await prisma.reportComment.findUnique({
    where: { id: messageId },
    select: { submissionId: true },
  });

  if (!message) {
    throw new Error("Message not found");
  }

  await (
    await import("@/modules/core/utils/org-resolver")
  ).assertUserCanWriteToReport(message.submissionId);

  const existingReaction = await prisma.commentReaction.findUnique({
    where: {
      commentId_userId_emoji: {
        commentId: messageId,
        userId,
        emoji,
      },
    },
  });

  if (existingReaction) {
    await prisma.commentReaction.delete({
      where: { id: existingReaction.id },
    });
  } else {
    await prisma.commentReaction.create({
      data: {
        commentId: messageId,
        userId,
        userName: user.fullName || "Unknown User",
        emoji,
      },
    });
  }

  await safePusherTrigger(
    `private-report-${message.submissionId}`,
    "reaction-toggled",
    { messageId, emoji, userId }
  );

  revalidatePath(`/app/reports/${message.submissionId}`);
}

async function markAsReadImpl(messageIds: number[]): Promise<void> {
  const { userId } = await auth();
  const user = await currentUser();

  if (!userId || !user) {
    throw new Error("Unauthorized");
  }

  const messages = await prisma.reportComment.findMany({
    where: {
      id: { in: messageIds },
    },
    select: { id: true, submissionId: true },
  });

  if (messages.length === 0) {
    return;
  }

  const submissionIds = [...new Set(messages.map((m) => m.submissionId))];
  for (const sid of submissionIds) {
    await (
      await import("@/modules/core/utils/org-resolver")
    ).assertUserCanAccessReport(sid);
  }

  const readReceipts = messages.map((message) => ({
    commentId: message.id,
    userId,
    userName: user.fullName || "Unknown User",
  }));

  await prisma.commentReadReceipt.createMany({
    data: readReceipts,
    skipDuplicates: true,
  });

  const reportIds = [...new Set(messages.map((m) => m.submissionId))];
  for (const rid of reportIds) {
    await safePusherTrigger(`private-report-${rid}`, "messages-read", {
      messageIds,
      userId,
    });
  }
}

const MAX_CHAT_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

async function uploadAttachmentImpl(formData: FormData): Promise<{
  id: number;
  filename: string;
  fileUrl: string;
  fileSize: number;
  mimeType: string;
}> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error("Unauthorized");
  }

  // Resolve the org from the report being written to, not from the ev_org
  // cookie: a superadmin (no membership) or a user with several orgs whose
  // selected org differs from the report's got "Unauthorized" here.
  const reportIdRaw = formData.get("reportId");
  const reportId = reportIdRaw ? Number(reportIdRaw) : NaN;
  let orgId: string | null;
  if (Number.isInteger(reportId) && reportId > 0) {
    orgId = (
      await (
        await import("@/modules/core/utils/org-resolver")
      ).assertUserCanWriteToReport(reportId)
    ).orgId;
  } else {
    orgId = await (await import("@/modules/core/utils/org-resolver")).resolveOrgId();
  }
  if (!orgId) {
    throw new Error("Unauthorized");
  }

  const file = formData.get("file") as File;
  if (!file) {
    throw new Error("No file provided");
  }

  // Reject oversized files before reading them into memory — Cloudinary's
  // own max_file_size only rejects after this server has already buffered
  // and base64-encoded the whole file, which is itself a memory-exhaustion
  // vector for an arbitrarily large upload.
  if (file.size > MAX_CHAT_ATTACHMENT_SIZE_BYTES) {
    throw new Error("El archivo excede el tamaño máximo permitido (10MB)");
  }

  const { ALLOWED_ATTACHMENT_MIME_TYPES, scanUploadedFile } = await import(
    "@/lib/security/submission-security"
  );
  if (!ALLOWED_ATTACHMENT_MIME_TYPES.has(file.type)) {
    throw new Error("Tipo de archivo no permitido");
  }

  // Convert file to base64
  const bytes = await file.arrayBuffer();
  const buffer = Buffer.from(bytes);

  // Chat attachments went straight to Cloudinary with no content
  // validation at all — no MIME allowlist, no magic-byte check, no
  // executable-signature check — unlike every other upload path in this
  // app (submission evidence, reporter chat replies), which all share
  // scanUploadedFile(). This is a chat any org member can post evidence
  // into, so it's exactly as untrusted as a public upload.
  const scanResult = await scanUploadedFile(buffer, file.name, file.type);
  if (!scanResult.safe) {
    throw new Error(
      scanResult.reason || "El archivo no pasó la validación de seguridad"
    );
  }

  const base64 = buffer.toString("base64");
  const dataURI = `data:${file.type};base64,${base64}`;

  // Upload to Cloudinary
  const uploadResponse = await cloudinary.uploader.upload(dataURI, {
    folder: `reports/${orgId}`,
    resource_type: "auto",
    max_file_size: MAX_CHAT_ATTACHMENT_SIZE_BYTES,
  });

  // Save to database with null commentId - will be updated when message is sent
  const attachment = await prisma.commentAttachment.create({
    data: {
      commentId: null as any, // Temporarily null, will be updated when message is sent
      filename: file.name,
      fileUrl: uploadResponse.secure_url,
      fileSize: file.size,
      mimeType: file.type,
      uploadedByUserId: userId,
    },
  });

  return {
    id: attachment.id,
    filename: attachment.filename,
    fileUrl: attachment.fileUrl,
    fileSize: attachment.fileSize,
    mimeType: attachment.mimeType,
  };
}

// Helper functions
function processReactions(
  reactions: any[],
  currentUserId: string
): ChatMessage["reactions"] {
  const reactionMap = new Map<
    string,
    {
      count: number;
      hasReacted: boolean;
      users: Array<{ userId: string; userName: string }>;
    }
  >();

  reactions.forEach((reaction) => {
    const existing = reactionMap.get(reaction.emoji) || {
      count: 0,
      hasReacted: false,
      users: [],
    };

    existing.count++;
    existing.users.push({
      userId: reaction.userId,
      userName: reaction.userName,
    });

    if (reaction.userId === currentUserId) {
      existing.hasReacted = true;
    }

    reactionMap.set(reaction.emoji, existing);
  });

  return Array.from(reactionMap.entries()).map(([emoji, data]) => ({
    emoji,
    ...data,
  }));
}

// Browser-facing entry points: never throw, return ActionResult (see src/lib/actions).
export const uploadAttachment = safeAction("uploadAttachment", uploadAttachmentImpl);
export const searchMentionCandidates = safeAction("searchMentionCandidates", searchMentionCandidatesImpl);
export const getReportMessages = safeAction("getReportMessages", getReportMessagesImpl);
export const sendMessage = safeAction("sendMessage", sendMessageImpl);
export const editMessage = safeAction("editMessage", editMessageImpl);
export const deleteMessage = safeAction("deleteMessage", deleteMessageImpl);
export const toggleReaction = safeAction("toggleReaction", toggleReactionImpl);
export const markAsRead = safeAction("markAsRead", markAsReadImpl);
