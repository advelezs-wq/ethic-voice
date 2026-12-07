import { cache } from "react";
import { currentUser as clerkCurrentUser } from "@clerk/nextjs/server";

/**
 * Clerk's currentUser() calls the Clerk Backend API on every invocation, and
 * a single request here can call it many times (permission checks, report
 * access, superadmin checks). Under load Clerk answers 429, which made
 * /my-permissions fail and showed admins the investigator UI.
 *
 * This version is memoized per request (React cache) and retries briefly on
 * 429 using Clerk's retryAfter hint.
 */
export const currentUser = cache(async () => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await clerkCurrentUser();
    } catch (error) {
      const e = error as { status?: number; retryAfter?: number };
      if (e?.status === 429 && attempt < 3) {
        const waitMs = Math.min(Math.max((e.retryAfter ?? 1) * 1000, 300), 2500);
        await new Promise((r) => setTimeout(r, waitMs * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
});
