import { cn } from "@everr/ui/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { shareImageHead } from "@/lib/og-cache";
import { renderShareImage, ShareImageBody } from "@/lib/share-image";
import { devlogposts } from "@/lib/source";

function StatItem({
  icon,
  value,
  label,
  className,
}: {
  icon: React.ReactNode;
  value: string;
  label: string;
  className?: string;
}) {
  return (
    <div className="flex items-center gap-2.5">
      {icon}
      <div className="flex flex-col">
        <span className={cn("text-2xl font-bold", className)}>{value}</span>
        <span className="text-[11px] font-bold uppercase tracking-widest text-neutral-500">
          {label}
        </span>
      </div>
    </div>
  );
}

// A draft's page is a 404: its share image is too
function publishedPost(slug: string) {
  const page = devlogposts.getPage([slug]);
  return page && !page.data.draft ? page : undefined;
}

export const Route = createFileRoute("/api/og/devlog/$slug")({
  server: {
    handlers: {
      HEAD: ({ params: { slug } }) =>
        publishedPost(slug) ? shareImageHead() : new Response(undefined, { status: 404 }),
      GET: async ({ params: { slug } }) => {
        const page = publishedPost(slug);

        if (!page) {
          return new Response(undefined, { status: 404 });
        }

        const { title, description, date, commits, prs, additions, deletions } = page.data;
        const hasStats = commits != null || prs != null || additions != null || deletions != null;
        const formattedDate = new Date(date).toLocaleDateString("en-US", {
          year: "numeric",
          month: "long",
          day: "numeric",
        });

        return renderShareImage(
          "Devlog",
          <ShareImageBody eyebrow={formattedDate} title={title} description={description} />,
          hasStats && (
            <div className="flex gap-12">
              {commits != null && (
                <StatItem
                  icon={
                    <svg
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="#C4E901"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <title>Commits</title>
                      <circle cx="12" cy="12" r="3" />
                      <line x1="3" y1="12" x2="9" y2="12" />
                      <line x1="15" y1="12" x2="21" y2="12" />
                    </svg>
                  }
                  value={commits.toLocaleString()}
                  label="Commits"
                />
              )}
              {prs != null && (
                <StatItem
                  icon={
                    <svg
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="#953EE2"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <title>PRs merged</title>
                      <circle cx="18" cy="18" r="3" />
                      <circle cx="6" cy="6" r="3" />
                      <path d="M13 6h3a2 2 0 0 1 2 2v7" />
                      <line x1="6" y1="9" x2="6" y2="21" />
                    </svg>
                  }
                  value={prs.toLocaleString()}
                  label="PRs merged"
                />
              )}
              {additions != null && (
                <StatItem
                  icon={
                    <svg
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="#00C950"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <title>Additions</title>
                      <line x1="12" y1="5" x2="12" y2="19" />
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  }
                  value={additions.toLocaleString()}
                  label="Additions"
                  className="text-[#00C950]"
                />
              )}
              {deletions != null && (
                <StatItem
                  icon={
                    <svg
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="#FB2C36"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <title>Deletions</title>
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  }
                  value={deletions.toLocaleString()}
                  label="Deletions"
                  className="text-[#FB2C36]"
                />
              )}
            </div>
          ),
        );
      },
    },
  },
});
