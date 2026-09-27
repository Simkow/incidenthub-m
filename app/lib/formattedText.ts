/*
  Lightweight inline formatting stored as plain text:
    **bold**, *italic*, ***bold italic***, \* and \\ for literal characters.
  Markers never span lines. An opening marker without a matching closer on the
  same line is kept as literal text, so legacy plain-text content renders as-is.
*/

export type TextRun = { text: string; bold: boolean; italic: boolean };

type Token =
  | { kind: "text"; value: string }
  | { kind: "bold" }
  | { kind: "italic" };

function tokenizeLine(line: string): Token[] {
  const tokens: Token[] = [];
  let buf = "";

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];

    if (ch === "\\" && (next === "*" || next === "\\")) {
      buf += next;
      i++;
      continue;
    }

    if (ch === "*") {
      if (buf) {
        tokens.push({ kind: "text", value: buf });
        buf = "";
      }
      if (next === "*") {
        tokens.push({ kind: "bold" });
        i++;
      } else {
        tokens.push({ kind: "italic" });
      }
      continue;
    }

    buf += ch;
  }

  if (buf) tokens.push({ kind: "text", value: buf });
  return tokens;
}

function pushRun(runs: TextRun[], run: TextRun) {
  if (!run.text) return;
  const last = runs[runs.length - 1];
  if (last && last.bold === run.bold && last.italic === run.italic) {
    last.text += run.text;
  } else {
    runs.push({ ...run });
  }
}

export function parseFormattedText(text: string): TextRun[] {
  const runs: TextRun[] = [];
  const lines = (text ?? "").split("\n");

  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) {
      pushRun(runs, { text: "\n", bold: false, italic: false });
    }

    const tokens = tokenizeLine(line);
    let bold = false;
    let italic = false;

    tokens.forEach((token, index) => {
      if (token.kind === "text") {
        pushRun(runs, { text: token.value, bold, italic });
        return;
      }

      const isOn = token.kind === "bold" ? bold : italic;
      const hasCloser = tokens
        .slice(index + 1)
        .some((t) => t.kind === token.kind);

      if (!isOn && !hasCloser) {
        pushRun(runs, {
          text: token.kind === "bold" ? "**" : "*",
          bold,
          italic,
        });
        return;
      }

      if (token.kind === "bold") bold = !bold;
      else italic = !italic;
    });
  });

  return runs;
}

function escapeText(text: string) {
  return text.replace(/[\\*]/g, "\\$&");
}

export function serializeRuns(runs: TextRun[]): string {
  const lines: TextRun[][] = [[]];

  for (const run of runs) {
    run.text.split("\n").forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ ...run, text: part });
    });
  }

  return lines
    .map((lineRuns) => {
      let out = "";
      let bold = false;
      let italic = false;

      for (const run of lineRuns) {
        if (run.bold !== bold) out += "**";
        if (run.italic !== italic) out += "*";
        out += escapeText(run.text);
        bold = run.bold;
        italic = run.italic;
      }

      if (bold) out += "**";
      if (italic) out += "*";
      return out;
    })
    .join("\n");
}

export function toPlainText(text: string): string {
  return parseFormattedText(text)
    .map((r) => r.text)
    .join("");
}
