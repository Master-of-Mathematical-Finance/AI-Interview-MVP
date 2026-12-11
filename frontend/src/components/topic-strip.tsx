import { TOPIC_ORDER, topicStyle } from "@/lib/topics";

/** The note-series signature: a thin band of every topic colour. Decorative only. */
export function TopicStrip({ className = "topic-strip" }: { className?: string }) {
  return (
    <div className={className} aria-hidden="true" data-testid="topic-strip">
      {TOPIC_ORDER.map((topic) => (
        <span key={topic} style={{ background: `var(${topicStyle(topic).colorVar})` }} />
      ))}
    </div>
  );
}
