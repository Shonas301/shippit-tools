import { MERMAID } from "./client";

const FONT_CSS = "https://fonts.googleapis.com";
const FONT_FILES = "https://fonts.gstatic.com";

// scripts: our client, the shared chrome, pinned mermaid. styles stay inline: the page's own <style>,
// chrome.js's shadow root and mermaid's svg all inject them
export function contentSecurityPolicy(origin: string): string {
  return [
    "default-src 'none'",
    `script-src 'self' ${origin}/chrome.js ${MERMAID.src}`,
    `style-src 'unsafe-inline' ${FONT_CSS}`,
    `font-src ${FONT_FILES}`,
    "img-src 'self' data:",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function securityHeaders(origin: string): Record<string, string> {
  return {
    "content-security-policy": contentSecurityPolicy(origin),
    // frame-ancestors for browsers that predate it
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

// go's CrossOriginProtection: browsers say where a post came from, so trust sec-fetch-site, then origin.
// neither header means curl or a script, which can't ride a visitor's browser
export function isCrossSite(req: Request): boolean {
  if (SAFE.has(req.method)) return false;
  const site = req.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = req.headers.get("origin");
  if (!origin) return false;
  return origin !== new URL(req.url).origin;
}
