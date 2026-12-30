import "server-only";

/** Public address of the website, used for absolute URLs in metadata, robots.txt and the sitemap. */
export const SITE_URL = (
  process.env.BETTER_AUTH_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`) ||
  "http://localhost:3000"
).replace(/\/$/, "");

/** Shown in the privacy policy and terms, for questions and data requests. */
export const CONTACT_EMAIL = process.env.CONTACT_EMAIL?.trim() || null;
