// proxy.ts
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextFetchEvent, NextRequest, NextResponse } from "next/server";
import { checkPlanRestrictions } from "@/modules/core/middleware/plan-restrictions.middleware";
import {
  getRequestHost,
  PUBLIC_BLOG_PATH_HEADER,
  PUBLIC_BLOG_REQUEST_HEADER,
  signPublicBlogMarker,
} from "@/lib/public-blog";
import { preflightPublicBlog } from "@/lib/public-blog-preflight";
import { verifyCronOrAdminRequest } from "@/lib/security/cron-auth";

const PUBLIC_BLOG_PREFLIGHT_TIMEOUT_MS = 3000;

const isProtectedRoute = createRouteMatcher([
  "/app(.*)",
  "/api(.*)", // gate all APIs, unrestricted routes will be skipped earlier
]);

const isPublicRoute = createRouteMatcher([
  "/",
  "/pricing",
  "/about",
  "/privacidad",
  "/auth/sign-in(.*)",
  "/auth/sign-up(.*)",
  "/api/webhooks(.*)",
  "/api/public(.*)",
  "/api/semsei/revalidate",
  "/api/submit/secure(.*)",
  "/api/payments(.*)", // Payment routes are public for signup flow
  "/api/subscriptions(.*)", // Subscription routes need to be accessible during signup
  "/submit(.*)",
  "/track(.*)",
]);

const isPublicBlogRoute = createRouteMatcher([
  "/en/blogs/(.*)",
  "/es/blogs/(.*)",
]);

// Routes that should skip plan restrictions (mainly webhooks and auth)
const isUnrestrictedRoute = createRouteMatcher([
  "/api/webhooks(.*)",
  "/api/submit(.*)",
  "/api/track(.*)",
  "/api/upload(.*)", // Upload endpoints for public form submissions
  "/api/payments(.*)", // All payment routes are unrestricted for signup flow
  "/api/subscriptions(.*)", // Subscription management is unrestricted
  "/api/billing(.*)", // Checkout con Wompi: cada ruta valida la sesión y el rol
  "/api/users/org-status",
  // Onboarding bootstrap APIs (must work even if DB account not yet initialized)
  "/api/organizations(.*)",
  "/api/organization/settings(.*)",
  "/api/organization/settings/update(.*)",
  "/api/organization/(.*)/plan-info(.*)",
  "/api/notifications(.*)",
  "/auth(.*)",
  "/checkout(.*)", // Checkout flow should be unrestricted
  "/api/cron(.*)", // Cron runner endpoints are unrestricted
  "/api/admin/daily-runner", // Allow manual run from Vercel UI without API key
  "/api/admin/security/validate-plans", // Allow cron/manual run without user session
  "/api/organization/invitations/accept(.*)", // Allow invite acceptance redirect when unauthenticated
]);

// Admin routes that can use API key authentication
const isAdminRoute = createRouteMatcher([
  "/api/admin(.*)",
  // /api/ai/requeue implements its own verifyAdminApiKey check, but without
  // being listed here the global Clerk guard below rejects it with 401
  // before that check ever runs — the API-key path was unreachable.
  "/api/ai/requeue(.*)",
]);

function sanitizeRequest(req: NextRequest) {
  const requestHeaders = new Headers(req.headers);
  requestHeaders.delete(PUBLIC_BLOG_REQUEST_HEADER);
  requestHeaders.delete(PUBLIC_BLOG_PATH_HEADER);

  return new NextRequest(req, { headers: requestHeaders });
}

function nextWithPublicBlogMarker(
  req: Request,
  marker?: string,
  pathname?: string,
) {
  const requestHeaders = new Headers(req.headers);
  requestHeaders.delete(PUBLIC_BLOG_REQUEST_HEADER);
  requestHeaders.delete(PUBLIC_BLOG_PATH_HEADER);
  if (marker && pathname) {
    requestHeaders.set(PUBLIC_BLOG_REQUEST_HEADER, marker);
    requestHeaders.set(PUBLIC_BLOG_PATH_HEADER, pathname);
  }

  return NextResponse.next({ request: { headers: requestHeaders } });
}

const clerkHandler = clerkMiddleware(async (auth, req) => {
  // Skip proxy entirely for public routes
  if (isPublicRoute(req)) {
    return nextWithPublicBlogMarker(req);
  }

  // Skip proxy entirely for unrestricted routes (including checkout)
  if (isUnrestrictedRoute(req)) {
    return nextWithPublicBlogMarker(req);
  }

  const { userId } = await auth();

  // Check for admin routes with API key authentication
  if (isAdminRoute(req)) {
    // CRITICAL: previously trusted the mere presence of x-vercel-cron or
    // x-vercel-signature headers as proof of a genuine Vercel Cron
    // invocation — neither is stripped/verified by Vercel's edge on inbound
    // requests, so anyone could set them and bypass auth entirely on routes
    // that include destructive operations (org hard-deletion in
    // maintenance/route.ts, case-data deletion in case-retention/route.ts).
    // verifyCronOrAdminRequest requires a real shared secret (CRON_SECRET,
    // which Vercel automatically sends as a Bearer token for its own Cron
    // invocations, or ADMIN_API_KEY) instead.
    if (verifyCronOrAdminRequest(req)) {
      console.log(
        "✅ [PROXY] Cron/admin secret verified, allowing access to:",
        req.nextUrl.pathname
      );
      return nextWithPublicBlogMarker(req);
    }
    // Invalid or missing API key, fall through to Clerk authentication
    console.log(
      "❌ [PROXY] Invalid or missing admin API key for:",
      req.nextUrl.pathname
    );
  }

  // For protected routes, check if user is NOT authenticated
  if (isProtectedRoute(req) && !userId) {
    // Para APIs, devolver 401 en lugar de redirect
    if (req.nextUrl.pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    // Para páginas, hacer redirect
    const signInUrl = new URL("/auth/sign-in", req.url);
    signInUrl.searchParams.set("redirect_url", req.url);
    return NextResponse.redirect(signInUrl);
  }

  // For authenticated users on protected routes, check plan restrictions
  if (userId && isProtectedRoute(req)) {
    // 0) Hard gate: require DB presence (user + org) for app pages and protected APIs
    //    Skip for unrestricted routes (e.g., onboarding bootstrap APIs) to avoid deadlocks
    if (!isUnrestrictedRoute(req)) {
      try {
        const statusUrl = new URL("/api/users/org-status?gate=1", req.url);
        const res = await fetch(statusUrl.toString(), {
          headers: { cookie: req.headers.get("cookie") || "" },
        });
        if (res.ok) {
          const data = (await res.json()) as {
            dbUserExists?: boolean;
            dbHasOrganizations?: boolean;
            isSuperAdmin?: boolean;
          };
          const isApi = req.nextUrl.pathname.startsWith("/api/");
          const isOnboardingPath =
            req.nextUrl.pathname.startsWith("/app/onboarding");
          const isStrictlyProtected = !isOnboardingPath;

          if (
            !data?.isSuperAdmin &&
            isStrictlyProtected &&
            (!data?.dbUserExists || !data?.dbHasOrganizations)
          ) {
            if (isApi) {
              return NextResponse.json(
                { error: "Forbidden: account not initialized in database" },
                { status: 403 }
              );
            }
            const redirectUrl = new URL("/app/onboarding", req.url);
            return NextResponse.redirect(redirectUrl);
          }
        }
      } catch (e) {
        // On errors, do not block; subsequent checks may catch edge cases
      }
    }

    // 1) Force onboarding until organization is created
    try {
      const pathname = req.nextUrl.pathname;
      const isOnboardingPath = pathname.startsWith("/app/onboarding");
      const isAppPage =
        pathname.startsWith("/app") && !pathname.startsWith("/api/");
      if (isAppPage && !isOnboardingPath) {
        const statusUrl = new URL("/api/users/org-status?gate=1", req.url);
        const res = await fetch(statusUrl.toString(), {
          headers: { cookie: req.headers.get("cookie") || "" },
        });
        if (res.ok) {
          const data = (await res.json()) as { needsOnboarding?: boolean };
          if (data?.needsOnboarding) {
            const redirectUrl = new URL("/app/onboarding", req.url);
            return NextResponse.redirect(redirectUrl);
          }
        }
      }
    } catch (error) {
      console.error("[PROXY] Onboarding enforcement error:", error);
      // continue to plan restrictions on error
    }

    // 2) Plan restrictions
    try {
      const planRestrictionResponse = await checkPlanRestrictions(req, userId);

      if (planRestrictionResponse) {
        // Plan restriction blocked the request
        return planRestrictionResponse;
      }
    } catch (error) {
      console.error("Error checking plan restrictions:", error);
      // Continue on error to avoid breaking the platform
    }
  }

  // For authenticated users, let them through
  return nextWithPublicBlogMarker(req);
});

// ── Dominio propio del canal de denuncias (plan Premium) ─────────────────
// denuncias.empresa.com → /submit/{slug} de esa organización. El dominio debe
// apuntar (CNAME) a Vercel y estar agregado al proyecto; ver la pestaña
// "Marca del canal" en Configuración.
const OWN_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\]|(www\.|blog\.)?ethicvoice\.co|.*\.vercel\.app)$/i;
const CHANNEL_PATHS = /^\/(submit|track|api\/submit|api\/track|api\/upload|api\/public|auth|_next|brand|favicon)/;
const channelDomainCache = new Map<string, { slug: string | null; at: number }>();

async function channelDomainSlug(req: NextRequest, host: string) {
  const hit = channelDomainCache.get(host);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.slug;
  try {
    const url = new URL("/api/public/channel-domain", req.url);
    url.searchParams.set("host", host);
    const res = await fetch(url, { headers: { host: req.headers.get("host") || "" } });
    const slug = res.ok ? ((await res.json()) as { slug: string | null }).slug : null;
    channelDomainCache.set(host, { slug, at: Date.now() });
    return slug;
  } catch {
    return null;
  }
}

export default async function proxy(req: NextRequest, event: NextFetchEvent) {
  const host = (req.headers.get("host") || "").toLowerCase().replace(/:\d+$/, "");
  if (host && !OWN_HOSTS.test(host) && !req.nextUrl.pathname.startsWith("/api/public/channel-domain")) {
    const slug = await channelDomainSlug(req, host);
    if (slug && !CHANNEL_PATHS.test(req.nextUrl.pathname)) {
      // Todo el dominio es el canal de denuncias de esa organización.
      return NextResponse.rewrite(new URL(`/submit/${slug}`, req.url));
    }
  }
  const sanitizedRequest = sanitizeRequest(req);
  if (isPublicBlogRoute(sanitizedRequest)) {
    const preflight = await preflightPublicBlog(
      sanitizedRequest.nextUrl.pathname,
      getRequestHost(sanitizedRequest.headers),
      {
        apiKey: process.env.SEMSEI_API_KEY,
        apiUrl: process.env.SEMSEI_API_URL || "https://app.semsei.io",
        fetch,
        timeoutMs: PUBLIC_BLOG_PREFLIGHT_TIMEOUT_MS,
      },
    );
    if (preflight.status === "not-found") {
      return new NextResponse("Not Found", {
        status: 404,
        headers: { "Cache-Control": "private, no-store, max-age=0" },
      });
    }
    if (preflight.status === "bad-gateway") {
      return new NextResponse("Bad Gateway", {
        status: 502,
        headers: { "Cache-Control": "private, no-store, max-age=0" },
      });
    }

    const marker = await signPublicBlogMarker(
      preflight.context,
      process.env.CLERK_SECRET_KEY,
    );
    if (marker) {
      return nextWithPublicBlogMarker(
        sanitizedRequest,
        marker,
        preflight.context.pathname,
      );
    }

    return new NextResponse("Bad Gateway", {
      status: 502,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    });
  }

  return clerkHandler(sanitizedRequest, event);
}

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes
    "/(api|trpc)(.*)",
    // Do not let protected app paths with static-looking extensions bypass marker cleanup.
    "/app(.*)",
    // Localized article slugs may intentionally end in static-looking extensions.
    "/en/blogs/:path*",
    "/es/blogs/:path*",
  ],
};
