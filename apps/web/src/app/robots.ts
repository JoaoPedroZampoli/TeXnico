import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// Read the site address at runtime: the Docker image is built without it.
export const dynamic = "force-dynamic";

// Private pages are not listed here: they carry a "noindex" tag, which crawlers must be able to read.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: "/api/" },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
