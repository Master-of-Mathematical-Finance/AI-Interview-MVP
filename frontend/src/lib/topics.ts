/**
 * Each topic keeps one colour everywhere (chips, score bars, progress), taken
 * from the Canadian polymer note series. Colours live in globals.css.
 */
export interface TopicStyle {
  label: string;
  /** CSS custom property name for the topic colour. */
  colorVar: string;
}

const TOPICS: Record<string, TopicStyle> = {
  probability: { label: "Probability", colorVar: "--topic-probability" },
  "stochastic-calculus": { label: "Stochastic calculus", colorVar: "--topic-stochastic" },
  derivatives: { label: "Derivatives", colorVar: "--topic-derivatives" },
  risk: { label: "Risk", colorVar: "--topic-risk" },
  brainteaser: { label: "Brainteasers", colorVar: "--topic-brainteaser" },
};

export const TOPIC_ORDER = Object.keys(TOPICS);

export function topicStyle(topic: string): TopicStyle {
  return (
    TOPICS[topic] ?? {
      label: topic.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
      colorVar: "--topic-other",
    }
  );
}
