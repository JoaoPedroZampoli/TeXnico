import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// Read the site address at runtime: the Docker image is built without it.
export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: SITE_URL }, { url: `${SITE_URL}/signup` }, { url: `${SITE_URL}/login` }];
}
