/**
 * Result envelope for server actions called from the browser.
 *
 * In production Next.js replaces the message of any error thrown by a server
 * action with "An error occurred in the Server Components render…", so the
 * user never learns why an action failed (e.g. "el resumen debe tener al
 * menos 10 caracteres"). Actions wrapped with `safeAction` return this
 * envelope instead of throwing, and client code calls `unwrap()` to turn it
 * back into a normal throw that carries the real, user-facing message.
 *
 * This file must stay free of server-only imports: client components use it.
 */
export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export const GENERIC_ACTION_ERROR =
  "Ocurrió un error inesperado. Intenta nuevamente en unos segundos.";

export class ActionFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionFailedError";
  }
}

function isActionResult(value: unknown): value is ActionResult<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    typeof (value as { ok: unknown }).ok === "boolean"
  );
}

/**
 * Awaits a wrapped server action and returns its data, or throws an Error
 * whose message is the one the server produced. Also normalizes the generic
 * transport errors (network drop, deployment skew) into Spanish copy.
 */
export async function unwrap<T>(promise: Promise<ActionResult<T>>): Promise<T> {
  let result: ActionResult<T>;
  try {
    result = await promise;
  } catch (error) {
    // Redirects/notFound thrown by the action must keep propagating untouched.
    const digest = (error as { digest?: unknown })?.digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_")) throw error;

    const message = error instanceof Error ? error.message : "";
    if (/Failed to find Server Action|older or newer deployment/i.test(message)) {
      throw new ActionFailedError(
        "La aplicación se actualizó. Recarga la página e intenta de nuevo."
      );
    }
    if (/fetch failed|Failed to fetch|NetworkError|network/i.test(message)) {
      throw new ActionFailedError(
        "No hay conexión con el servidor. Revisa tu internet e intenta de nuevo."
      );
    }
    throw new ActionFailedError(GENERIC_ACTION_ERROR);
  }

  if (!isActionResult(result)) {
    // Defensive: an action that was not wrapped returns its value directly.
    return result as unknown as T;
  }
  if (!result.ok) throw new ActionFailedError(result.error || GENERIC_ACTION_ERROR);
  return result.data;
}

/** Message to show for an error caught around `unwrap()`. */
export function actionErrorMessage(error: unknown, fallback = GENERIC_ACTION_ERROR) {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
