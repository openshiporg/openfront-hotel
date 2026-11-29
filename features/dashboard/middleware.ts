import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { getServerGraphQLTarget } from "@/features/dashboard/lib/getBaseUrl";
import { GraphQLClient } from 'graphql-request';
import { safeErrorSummary, sanitizeDashboardRedirect } from './lib/security';
import { platformNavItems } from '@/features/platform/lib/navigation';
import { roleCanUsePlatformItem } from './lib/sidebarAccess';
import { isDashboardRoute, publicSignUpsAllowed } from './lib/authFlow';

const basePath = "/dashboard";

// Create a GraphQL client for middleware with explicit headers
async function createMiddlewareGraphQLClient(
  headers: Record<string, string>,
  sourceHeaders?: { get(name: string): string | null },
): Promise<GraphQLClient> {
  const { endpoint, fetch: internalFetch } = await getServerGraphQLTarget(sourceHeaders);
  return new GraphQLClient(endpoint, {
    credentials: 'include',
    redirect: 'error',
    ...(internalFetch ? { fetch: internalFetch } : {}),
    headers,
  });
}

// Lightweight check for redirectToInit status only
export async function checkInitStatus(request: NextRequest) {
  const query = `
    query redirectToInit {
      redirectToInit
    }
  `;

  const headers = {
    cookie: request.headers.get("cookie") || "",
  };

  try {
    const client = await createMiddlewareGraphQLClient(headers, request.headers);
    const data = await client.request(query) as { redirectToInit: boolean };
    return data.redirectToInit;
  } catch (error) {
    console.error("Error checking init status:", safeErrorSummary(error));
    return false;
  }
}

// Get authenticated user from the request (adapted for dashboard)
export async function getAuthenticatedUser(request: NextRequest) {
  const query = `
    query authenticatedItem {
      authenticatedItem {
        ... on User {
          id
          role {
            canAccessDashboard canManageOnboarding canManageRooms canManageBookings canManageHousekeeping
            canManageGuests canManagePayments canManageAudit canManageIntegrations canManageGuestPrivacy canApproveHotelExceptions
          }
        }
      }
      redirectToInit
    }
  `;

  const headers = {
    cookie: request.headers.get("cookie") || "",
  };

  try {
    const client = await createMiddlewareGraphQLClient(headers, request.headers);
    const data = await client.request(query) as { 
      authenticatedItem: any; 
      redirectToInit: boolean 
    };
    
    return {
      user: data.authenticatedItem,
      redirectToInit: data.redirectToInit
    };
  } catch (error) {
    console.error("Auth check failed:", safeErrorSummary(error));
    
    return { user: null, redirectToInit: false };
  }
}

// Handles authentication and access control for dashboard routes
export async function handleDashboardRoutes(
  request: NextRequest, 
  user: any,
  redirectToInit: boolean
) {
  const pathname = request.nextUrl.pathname;
  
  // Only handle dashboard routes
  if (!pathname.startsWith(basePath)) {
    return null;
  }
  
  const isInitRoute = isDashboardRoute(pathname, 'init');
  const isSigninRoute = isDashboardRoute(pathname, 'signin');
  const isSignupRoute = isDashboardRoute(pathname, 'signup') && publicSignUpsAllowed();
  const isNoAccessRoute = isDashboardRoute(pathname, 'no-access');
  const isResetRoute = isDashboardRoute(pathname, 'reset');
  const fromPath = request.nextUrl.searchParams.get("from");

  // Handle redirectToInit for dashboard routes
  if (redirectToInit) {
    if (!isInitRoute) {
      return NextResponse.redirect(new URL(`${basePath}/init`, request.url));
    }
    return NextResponse.next();
  }

  // Prevent access to init page if not needed (when redirectToInit is false)
  if (isInitRoute && !redirectToInit) {
    return NextResponse.redirect(new URL(basePath, request.url));
  }

  // Handle unauthenticated users
  if (!user && !isSigninRoute && !isSignupRoute && !isResetRoute) {
    const signinUrl = new URL(`${basePath}/signin`, request.url);
    if (!isNoAccessRoute) {
      signinUrl.searchParams.set("from", request.nextUrl.pathname);
    }
    return NextResponse.redirect(signinUrl);
  }

  // Handle authenticated users trying to access signin
  if (user && (isSigninRoute || isSignupRoute || isResetRoute)) {
    if (fromPath && !fromPath.includes("no-access")) {
      return NextResponse.redirect(new URL(sanitizeDashboardRedirect(fromPath), request.url));
    }
    return NextResponse.redirect(new URL(basePath, request.url));
  }

  // Check role permissions
  if (user && !isNoAccessRoute && !user.role?.canAccessDashboard) {
    return NextResponse.redirect(new URL(`${basePath}/no-access`, request.url));
  }

  // A platform page the role holds no permission for does not exist for it: 404.
  // The short addresses /dashboard/housekeeping and /dashboard/reservations open the same screens,
  // so they answer to the same role check.
  const platformSlug = pathname.match(/^\/dashboard\/platform\/([^/]+)/)?.[1]
    || pathname.match(/^\/dashboard\/(housekeeping|reservations)(?:\/|$)/)?.[1];
  if (user && platformSlug) {
    const item = platformNavItems.find((i) => i.href === `/platform/${platformSlug}`);
    if (item && !roleCanUsePlatformItem(item, user)) {
      return NextResponse.rewrite(new URL(`${basePath}/not-found-for-role`, request.url));
    }
  }

  return NextResponse.next();
}