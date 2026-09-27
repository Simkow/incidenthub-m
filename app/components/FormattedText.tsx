import type { ReactNode } from "react";
import { parseFormattedText } from "../lib/formattedText";

type Props = {
  text: string;
};

// Renders **bold** / *italic* markers. Parent should use whitespace-pre-wrap.
export function FormattedText({ text }: Props) {
  return (
    <>
      {parseFormattedText(text).map((run, i) => {
        let node: ReactNode = run.text;
        if (run.italic) node = <em>{node}</em>;
        if (run.bold) node = <strong>{node}</strong>;
        return <span key={i}>{node}</span>;
      })}
    </>
  );
}
