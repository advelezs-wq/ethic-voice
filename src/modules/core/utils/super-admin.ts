/**
 * Superadmin identity, shared by the browser and the server (no server-only
 * imports here).
 *
 * Superadmins are the emails listed in NEXT_PUBLIC_SUPER_ADMIN_EMAILS. The
 * check used to look at whichever address each call site happened to read
 * (`primaryEmailAddress` in some places, `emailAddresses[0]` in others), so a
 * superadmin whose Clerk account has more than one email was recognized on
 * some screens and treated as a normal user on others. `userEmailOf()` gives
 * every call site the same answer.
 */

export function superAdminEmails(): string[] {
  return (process.env.NEXT_PUBLIC_SUPER_ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export const isSuperAdmin = (email: string | null | undefined): boolean => {
  // Sin logs: esta función corre también en el navegador y antes imprimía la
  // lista completa de correos de superadmin en la consola de cualquier usuario.
  if (!email) return false;
  return superAdminEmails().includes(email.trim().toLowerCase());
};

type ClerkEmailLike = {
  emailAddress: string;
  verification?: { status?: string | null } | null;
};

export type ClerkUserLike =
  | {
      primaryEmailAddress?: { emailAddress: string } | null;
      emailAddresses?: ClerkEmailLike[] | null;
    }
  | null
  | undefined;

/**
 * The email to identify a Clerk user by: their superadmin address when one of
 * their *verified* addresses is on the superadmin list, otherwise their
 * primary address (falling back to the first one).
 */
export function userEmailOf(user: ClerkUserLike): string | undefined {
  if (!user) return undefined;
  const superEmail = user.emailAddresses?.find(
    (e) =>
      isSuperAdmin(e.emailAddress) &&
      // Never grant superadmin through an address the user hasn't proven.
      (e.verification?.status === "verified" ||
        e.emailAddress === user.primaryEmailAddress?.emailAddress)
  )?.emailAddress;
  return (
    superEmail ??
    user.primaryEmailAddress?.emailAddress ??
    user.emailAddresses?.[0]?.emailAddress ??
    undefined
  );
}

export function isSuperAdminUser(user: ClerkUserLike): boolean {
  return isSuperAdmin(userEmailOf(user));
}

/**
 * The user's primary address, for identity and contact (DB user row, emails
 * sent to them, invitation matching, payment receipts). Use `userEmailOf`
 * for permission checks instead.
 */
export function primaryEmailOf(user: ClerkUserLike): string | undefined {
  if (!user) return undefined;
  return (
    user.primaryEmailAddress?.emailAddress ??
    user.emailAddresses?.[0]?.emailAddress ??
    undefined
  );
}
