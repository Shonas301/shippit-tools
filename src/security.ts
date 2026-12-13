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

// everything but the csp, which needs the origin. no origin still gets these
export const securityHeaders: Record<string, string> = {
  // frame-ancestors for browsers that predate it
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  // nothing here needs a device api
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
};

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

// the https url to send a plain-http request to, or null. only on the apex or one of its subdomains
// under an https origin, so local dev and anything not addressed to us pass through. same in every worker
export function httpsUpgrade(requestUrl: string, origin: string): string | null {
  const url = new URL(requestUrl);
  const site = new URL(origin);
  // trailing dots name the same host
  const host = url.hostname.replace(/\.+$/, "");
  const ours = host === site.hostname || host.endsWith(`.${site.hostname}`);
  if (url.protocol !== "http:" || site.protocol !== "https:" || !ours) return null;
  url.protocol = "https:";
  url.hostname = host;
  // a stray port can't carry tls
  url.port = "";
  return url.toString();
}
