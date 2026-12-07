import "server-only";

import { unstable_rethrow } from "next/navigation";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import {
  type ActionResult,
  GENERIC_ACTION_ERROR,
} from "@/lib/actions/action-result";

// Older actions still throw English messages; translate the common ones so
// the user never sees mixed-language or developer-facing copy.
const ENGLISH_TO_SPANISH: Array<[RegExp, string]> = [
  [/^unauthorized/i, "Tu sesión expiró o no tienes acceso. Vuelve a iniciar sesión."],
  [/^forbidden/i, "No tienes permisos para realizar esta acción."],
  [/^report not found/i, "El reporte no existe o no tienes acceso a él."],
  [/^organization not found/i, "La organización no existe o no tienes acceso a ella."],
  [/^(update|task) not found/i, "La tarea no existe o fue eliminada."],
  [/^message not found/i, "El mensaje no existe o no tienes permiso sobre él."],
  [/^(member|membership) not found/i, "El miembro no existe en esta organización."],
  [/^form not found/i, "El formulario no existe o fue eliminado."],
  [/^form not valid/i, "El formulario tiene datos inválidos."],
  [/^no file provided/i, "No se proporcionó ningún archivo."],
  [/^cannot (add|modify|delete) updates? (to|on|from) a closed report/i, "Este caso está cerrado y no admite cambios en sus tareas."],
  [/^cannot send messages to archived reports/i, "Este caso está archivado y no admite nuevos mensajes."],
  [/^cannot modify super administrator/i, "No se puede modificar a un superadministrador."],
  [/^(something went wrong|failed to )/i, GENERIC_ACTION_ERROR],
];

function prismaMessage(error: Prisma.PrismaClientKnownRequestError): string {
  switch (error.code) {
    case "P2002":
      return "Ya existe un registro con esos mismos datos.";
    case "P2003":
      return "La operación hace referencia a un registro que ya no existe.";
    case "P2025":
      return "El registro no existe o fue eliminado. Recarga la página.";
    default:
      return "No se pudo guardar en la base de datos. Intenta nuevamente.";
  }
}

export function toUserMessage(error: unknown): string {
  if (error instanceof ZodError) {
    return error.issues[0]?.message || "Los datos enviados no son válidos.";
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return prismaMessage(error);
  }
  if (
    error instanceof Prisma.PrismaClientValidationError ||
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientRustPanicError ||
    error instanceof Prisma.PrismaClientInitializationError
  ) {
    return "No se pudo completar la operación en la base de datos. Intenta nuevamente.";
  }
  // Only plain Errors thrown by our own code carry copy meant for the user;
  // library errors (Cloudinary, Clerk, fetch…) may leak internals.
  if (error instanceof Error && error.constructor === Error && error.message) {
    const msg = error.message.trim();
    for (const [pattern, replacement] of ENGLISH_TO_SPANISH) {
      if (pattern.test(msg)) return replacement;
    }
    return msg;
  }
  return GENERIC_ACTION_ERROR;
}

/**
 * Wraps a server action so it never throws to the browser: it resolves to
 * `{ ok: true, data }` or `{ ok: false, error }` with a user-facing message.
 * Call it from client code through `unwrap()` (see action-result.ts).
 * Redirects and notFound() still propagate.
 */
export function safeAction<A extends unknown[], R>(
  name: string,
  fn: (...args: A) => Promise<R>
): (...args: A) => Promise<ActionResult<R>> {
  return async (...args: A): Promise<ActionResult<R>> => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (error) {
      unstable_rethrow(error);
      const message = toUserMessage(error);
      console.error(`[action:${name}] ${message}`, error);
      return { ok: false, error: message };
    }
  };
}
