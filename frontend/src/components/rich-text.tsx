"use client";

import { createElement, Fragment, type ReactNode, useMemo } from "react";

import { MathText } from "@/components/math-text";

/** The only tags question HTML may use. Everything else is unwrapped to its text. */
const ALLOWED = new Set(["p", "strong", "em", "b", "i", "ul", "ol", "li", "br", "code", "sub", "sup"]);
const VOID = new Set(["br"]);

function toReact(node: Node, key: string): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    return <MathText key={key} text={node.textContent ?? ""} />;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const tag = (node as Element).tagName.toLowerCase();
  if (tag === "script" || tag === "style") return null;
  const children = [...node.childNodes].map((child, i) => toReact(child, `${key}.${i}`));
  if (!ALLOWED.has(tag)) return <Fragment key={key}>{children}</Fragment>;
  // No attributes are copied: no links, handlers, styles or classes from content.
  return VOID.has(tag) ? createElement(tag, { key }) : createElement(tag, { key }, children);
}

/**
 * Renders question HTML (brain-teaser prompts, hints and solutions) through an
 * allowlist of tags, with `$…$` maths typeset by KaTeX. The HTML is parsed with
 * DOMParser into an inert document and rebuilt as React elements, so nothing from
 * the content reaches the page as raw HTML.
 */
export function RichText({ html, className }: { html: string; className?: string }) {
  const content = useMemo(() => {
    if (typeof DOMParser === "undefined") return <MathText text={html.replace(/<[^>]+>/g, " ")} />;
    const doc = new DOMParser().parseFromString(html, "text/html");
    return [...doc.body.childNodes].map((node, i) => toReact(node, String(i)));
  }, [html]);
  return <div className={className}>{content}</div>;
}
