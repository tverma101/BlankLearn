const HTML_MEDIA_TYPES = new Set(['text/html', 'application/xhtml+xml']);

/** Whether an Accept header names an HTML document with a positive quality. */
export function acceptsHtmlDocument(accept: string | null | undefined): boolean {
  if (!accept) return false;
  for (const entry of accept.split(',')) {
    const [rawRange, ...rawParams] = entry.split(';');
    const range = rawRange?.trim().toLowerCase();
    if (!range || !HTML_MEDIA_TYPES.has(range)) continue;
    let quality = 1;
    for (const rawParam of rawParams) {
      const [rawName, rawValue] = rawParam.split('=', 2);
      if (rawName?.trim().toLowerCase() !== 'q') continue;
      quality = Number(rawValue?.trim());
      break;
    }
    if (Number.isFinite(quality) && quality > 0) return true;
  }
  return false;
}

export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

/**
 * Extract a request path without WHATWG URL's dot-segment normalization, so
 * encoded traversal is visible to the fallback policy instead of silently
 * becoming a different extensionless path.
 */
export function rawPathname(url: string): string {
  const absolute = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/[^?#]*)?/i.exec(url);
  if (absolute) return absolute[1] || '/';
  return url.split(/[?#]/, 1)[0] || '/';
}

function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

/**
 * A path that can be an application route. It has no file extension, no
 * traversal segments, and does not name the built-asset directory.
 */
export function isNavigationPath(pathname: string): boolean {
  if (!pathname.startsWith('/') || pathname.startsWith('//')) return false;
  const decoded = decodePath(pathname);
  if (
    decoded === null ||
    decoded.includes('\\') ||
    decoded.includes('\0') ||
    decoded.includes('//')
  ) {
    return false;
  }
  if (decoded === '/assets' || decoded.startsWith('/assets/')) return false;
  const segments = decoded.split('/');
  if (segments.some((segment) => segment === '.' || segment === '..')) return false;
  const last = segments[segments.length - 1] ?? '';
  return !last.includes('.');
}

/** A path with a file extension or under the built-asset directory. */
export function isAssetLikePath(pathname: string): boolean {
  const decoded = decodePath(pathname);
  if (decoded === null) return true;
  if (decoded === '/assets' || decoded.startsWith('/assets/')) return true;
  const last = decoded.split('/').at(-1) ?? '';
  return last.includes('.');
}

export function isExplicitHtmlPath(pathname: string): boolean {
  return /\.html?$/i.test(pathname);
}

/** The only requests allowed to fall back to the SPA document. */
export function isSpaFallbackRequest(
  method: string,
  pathname: string,
  accept: string | null | undefined
): boolean {
  return (
    (method === 'GET' || method === 'HEAD') &&
    !isApiPath(pathname) &&
    acceptsHtmlDocument(accept) &&
    isNavigationPath(pathname)
  );
}

const IMMUTABLE_ASSET_CACHE = 'public, max-age=31536000, immutable';
const REVALIDATE_CACHE = 'no-cache';

/**
 * Cache-Control for a built-client path. Hashed /assets/* files never
 * change under their name, so they cache forever. The shell, manifest,
 * service worker and its precache list must revalidate every time: a
 * cached sw.js or index.html would pin returning learners to an old
 * deploy. Other paths keep the static server's own headers (null).
 */
export function cacheControlForPath(pathname: string): string | null {
  if (pathname.startsWith('/assets/')) return IMMUTABLE_ASSET_CACHE;
  if (
    pathname === '/' ||
    pathname === '/sw.js' ||
    pathname === '/precache.json' ||
    pathname === '/manifest.webmanifest' ||
    isExplicitHtmlPath(pathname)
  ) {
    return REVALIDATE_CACHE;
  }
  return null;
}

export function isHtmlContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType !== undefined && HTML_MEDIA_TYPES.has(mediaType);
}

/**
 * Security headers shared across the Fastify server, API Worker, and static
 * hosting configs (`cloudflare/_headers`, `azure/staticwebapp.config.json`).
 * Intentionally carries no `Vary` header so offline precached assets match.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'"
};
