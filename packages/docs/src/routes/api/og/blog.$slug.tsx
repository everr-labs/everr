import { createFileRoute } from "@tanstack/react-router";
import { blogPost } from "@/lib/blog";
import { formatBlogDate } from "@/lib/blog-format";
import { shareImageHead } from "@/lib/og-cache";
import { renderShareImage, ShareImageBody } from "@/lib/share-image";
import { m } from "@/paraglide/messages";
import { getLocale } from "@/paraglide/runtime";

export const Route = createFileRoute("/api/og/blog/$slug")({
  server: {
    handlers: {
      HEAD: ({ params: { slug } }) =>
        blogPost(slug, getLocale()) ? shareImageHead() : new Response(undefined, { status: 404 }),
      GET: async ({ params: { slug } }) => {
        // A draft has no page: no share image either
        const locale = getLocale();
        const page = blogPost(slug, locale);

        if (!page) {
          return new Response(undefined, { status: 404 });
        }

        const { title, description, date } = page.data;
        return renderShareImage(
          m.blog_heading(),
          <ShareImageBody
            eyebrow={formatBlogDate(date, locale, "long")}
            title={title}
            description={description}
          />,
        );
      },
    },
  },
});
