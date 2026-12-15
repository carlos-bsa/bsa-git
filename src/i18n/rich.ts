import { cloneElement, isValidElement, type ReactNode } from "react";
import { fill, numberIn, phrase, plurals, show, type MessageKey, type Value } from "./index";

/**
 * Like {@link t}, for a phrase with something drawn in it, like a name in bold or a
 * link: its placeholders can be filled with elements, which stay where the language puts
 * them. The parts come back as a list, so a button still finds the words among them.
 */
export function tx(key: MessageKey, params: Record<string, ReactNode>): ReactNode[] {
  const text = plurals(phrase(key, params.count), (name) => numberIn(params[name]));
  const parts: ReactNode[] = [];
  let at = 0;
  // Placeholders filled with text are filled in first, so the rest are elements.
  const filled = fill(text, (name) => (name in params && isText(params[name]) ? escape(show(name, params[name] as Value)) : null));
  for (const match of filled.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
    const name = match[1];
    if (!(name in params)) continue;
    parts.push(unescape(filled.slice(at, match.index)), keyed(params[name], parts.length));
    at = match.index + match[0].length;
  }
  parts.push(unescape(filled.slice(at)));
  return parts.filter((part) => part !== "");
}

function isText(value: ReactNode): boolean {
  return value === null || value === undefined || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** An element in the list needs a key of its own. */
function keyed(node: ReactNode, index: number): ReactNode {
  return isValidElement(node) && node.key === null ? cloneElement(node, { key: `part-${index}` }) : node;
}

// A name filled in as text could itself look like a placeholder ("{name}"): its braces are
// kept out of the way until the elements are in.
const OPEN = "\u0000";
const CLOSE = "\u0001";
const escape = (text: string) => text.split("{").join(OPEN).split("}").join(CLOSE);
const unescape = (text: string) => text.split(OPEN).join("{").split(CLOSE).join("}");
