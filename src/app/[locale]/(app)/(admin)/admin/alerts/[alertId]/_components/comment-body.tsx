import { renderCommentSegments, type CommentMention } from "@/lib/admin-alerts/alert-mentions";
import { cn } from "@/lib/utils";

/** The text of a comment, with each mention of a live admin as a highlighted name. */
export function CommentBody({
  body,
  mentions,
  className,
}: {
  body: string;
  mentions: readonly CommentMention[];
  className?: string;
}) {
  // Segments have no id, and a body does not reorder its segments, so the index is a stable key.
  return (
    <p className={cn("whitespace-pre-wrap break-words text-sm", className)}>
      {renderCommentSegments({ body, mentions }).map((segment, index) =>
        segment.type === "mention" ? (
          <span
            key={index}
            className="rounded bg-primary/10 px-1 font-medium text-primary"
          >
            @{segment.name}
          </span>
        ) : (
          <span key={index}>{segment.text}</span>
        ))}
    </p>
  );
}
