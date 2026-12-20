import { Fragment } from "react";
import type { TextPart } from "../search.ts";

/** A search result's text, with the words that matched marked. */
export function Highlight({ parts }: { parts: TextPart[] }) {
  return (
    <>
      {parts.map((part, index) =>
        part.match ? <mark key={index}>{part.text}</mark> : <Fragment key={index}>{part.text}</Fragment>,
      )}
    </>
  );
}
