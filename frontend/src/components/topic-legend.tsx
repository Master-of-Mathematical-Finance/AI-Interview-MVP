import { TOPIC_ORDER, topicStyle } from "@/lib/topics";

export function TopicLegend() {
  return (
    <div className="topic-legend-block">
      <p className="topic-legend-caption" id="topic-legend-caption">
        Topics you can practise. Each keeps its colour on every screen.
      </p>
      <ul className="topic-legend" aria-labelledby="topic-legend-caption">
      {TOPIC_ORDER.map((topic) => {
        const { label, colorVar } = topicStyle(topic);
        return (
          <li key={topic} style={{ "--topic": `var(${colorVar})` } as React.CSSProperties}>
            {label}
          </li>
        );
      })}
      </ul>
    </div>
  );
}
