"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { useI18n } from "../i18n/I18nProvider";
import {
  parseFormattedText,
  serializeRuns,
  type TextRun,
} from "../lib/formattedText";

type Props = {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  /** Classes for the outer box (border, radius, height). */
  className?: string;
  /** Receives image files pasted or dropped into the editor. */
  onImageFiles?: (files: File[]) => void;
};

function imageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  return Array.from(data.files).filter((f) => f.type.startsWith("image/"));
}

type FormatCommand = "bold" | "italic";

function renderInto(el: HTMLElement, value: string) {
  el.replaceChildren();

  for (const run of parseFormattedText(value)) {
    run.text.split("\n").forEach((part, i) => {
      if (i > 0) el.appendChild(document.createElement("br"));
      if (!part) return;

      let node: Node = document.createTextNode(part);
      if (run.italic) {
        const em = document.createElement("i");
        em.appendChild(node);
        node = em;
      }
      if (run.bold) {
        const strong = document.createElement("b");
        strong.appendChild(node);
        node = strong;
      }
      el.appendChild(node);
    });
  }

  // A trailing newline needs a placeholder <br> to be visible in contentEditable.
  if (value.endsWith("\n")) el.appendChild(document.createElement("br"));
}

/** Length of a node in the editor's plain-text model (<br> counts as "\n"). */
function nodeLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent?.length ?? 0;
  if (node.nodeName === "BR") return 1;
  let total = 0;
  node.childNodes.forEach((child) => (total += nodeLength(child)));
  return total;
}

/** Converts a DOM position (node + offset) into a plain-text offset in root. */
function toTextOffset(root: Node, target: Node, offset: number): number | null {
  let count = 0;

  const visit = (node: Node): boolean => {
    if (node === target) {
      if (node.nodeType === Node.TEXT_NODE) {
        count += offset;
      } else {
        for (let i = 0; i < offset && i < node.childNodes.length; i++) {
          count += nodeLength(node.childNodes[i]);
        }
      }
      return true;
    }
    if (node.nodeType === Node.TEXT_NODE || node.nodeName === "BR") {
      count += nodeLength(node);
      return false;
    }
    for (const child of Array.from(node.childNodes)) {
      if (visit(child)) return true;
    }
    return false;
  };

  return visit(root) ? count : null;
}

/** Converts a plain-text offset back into a DOM position inside root. */
function fromTextOffset(root: Node, offset: number): [Node, number] {
  let remaining = offset;
  let found: [Node, number] | null = null;

  const visit = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.textContent?.length ?? 0;
      if (remaining <= len) {
        found = [node, remaining];
        return true;
      }
      remaining -= len;
      return false;
    }
    if (node.nodeName === "BR") {
      if (remaining === 0) {
        const parent = node.parentNode!;
        found = [parent, Array.from(parent.childNodes).indexOf(node as ChildNode)];
        return true;
      }
      remaining -= 1;
      return false;
    }
    for (const child of Array.from(node.childNodes)) {
      if (visit(child)) return true;
    }
    return false;
  };

  visit(root);
  return found ?? [root, root.childNodes.length];
}

/** Re-renders the editor while keeping the caret/selection at the same text position. */
function renderPreservingSelection(el: HTMLElement, value: string) {
  const selection = document.getSelection();
  const hasCaret =
    document.activeElement === el &&
    !!selection?.anchorNode &&
    !!selection.focusNode &&
    el.contains(selection.anchorNode) &&
    el.contains(selection.focusNode);

  if (!selection || !hasCaret) {
    renderInto(el, value);
    return;
  }

  const anchor = toTextOffset(el, selection.anchorNode!, selection.anchorOffset);
  const focus = toTextOffset(el, selection.focusNode!, selection.focusOffset);

  renderInto(el, value);

  if (anchor === null || focus === null) return;
  const max = nodeLength(el);
  const [aNode, aOffset] = fromTextOffset(el, Math.min(anchor, max));
  const [fNode, fOffset] = fromTextOffset(el, Math.min(focus, max));
  selection.setBaseAndExtent(aNode, aOffset, fNode, fOffset);
}

function readFrom(el: HTMLElement): string {
  const runs: TextRun[] = [];
  const endsWithNewline = () =>
    runs.length > 0 && runs[runs.length - 1].text.endsWith("\n");

  const walk = (node: Node, bold: boolean, italic: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").replace(/ /g, " ");
      if (text) runs.push({ text, bold, italic });
      return;
    }
    if (!(node instanceof HTMLElement)) return;

    const tag = node.tagName;
    if (tag === "BR") {
      runs.push({ text: "\n", bold: false, italic: false });
      return;
    }

    let b = bold;
    let i = italic;
    if (tag === "B" || tag === "STRONG") b = true;
    if (tag === "I" || tag === "EM") i = true;

    const weight = node.style.fontWeight;
    if (weight) b = weight === "bold" || weight === "bolder" || Number(weight) >= 600;
    const fontStyle = node.style.fontStyle;
    if (fontStyle) i = fontStyle === "italic" || fontStyle === "oblique";

    const isBlock = tag === "DIV" || tag === "P";
    if (isBlock && runs.length > 0 && !endsWithNewline()) {
      runs.push({ text: "\n", bold: false, italic: false });
    }

    node.childNodes.forEach((child) => walk(child, b, i));
  };

  el.childNodes.forEach((child) => walk(child, false, false));

  // Drop the browser's placeholder <br> at the very end.
  let last: Node | null = el.lastChild;
  while (last && last.lastChild) last = last.lastChild;
  if (last?.nodeName === "BR" && endsWithNewline()) {
    const lastRun = runs[runs.length - 1];
    lastRun.text = lastRun.text.slice(0, -1);
  }

  return serializeRuns(runs);
}

export function FormattedTextEditor({
  value,
  onChange,
  disabled = false,
  placeholder,
  ariaLabel,
  className = "",
  onImageFiles,
}: Props) {
  const { t } = useI18n();
  const editorRef = useRef<HTMLDivElement>(null);
  const lastValueRef = useRef<string | null>(null);
  const [active, setActive] = useState({ bold: false, italic: false });

  // Sync external value changes (open another item, AI enhance) into the DOM,
  // but never re-render what the user just typed. If a re-render does happen
  // while the user is editing, keep the caret where it was.
  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el || value === lastValueRef.current) return;
    renderPreservingSelection(el, value);
    lastValueRef.current = value;
  }, [value]);

  const updateActive = useCallback(() => {
    const el = editorRef.current;
    const selection = document.getSelection();
    if (!el || !selection?.anchorNode || !el.contains(selection.anchorNode)) {
      return;
    }
    setActive({
      bold: document.queryCommandState("bold"),
      italic: document.queryCommandState("italic"),
    });
  }, []);

  useEffect(() => {
    document.addEventListener("selectionchange", updateActive);
    return () => document.removeEventListener("selectionchange", updateActive);
  }, [updateActive]);

  const emitChange = () => {
    const el = editorRef.current;
    if (!el) return;
    const next = readFrom(el);
    if (next === lastValueRef.current) return;
    lastValueRef.current = next;
    onChange(next);
  };

  const applyFormat = (command: FormatCommand) => {
    const el = editorRef.current;
    if (!el || disabled) return;
    if (document.activeElement !== el) el.focus();
    document.execCommand(command);
    emitChange();
    updateActive();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!document.execCommand("insertLineBreak")) {
        document.execCommand("insertHTML", false, "<br>");
      }
      emitChange();
      return;
    }

    if (e.metaKey || e.ctrlKey) {
      const key = e.key.toLowerCase();
      if (key === "b" || key === "i") {
        e.preventDefault();
        applyFormat(key === "b" ? "bold" : "italic");
      } else if (key === "u") {
        // Underline is not supported by the stored format.
        e.preventDefault();
      }
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const images = imageFiles(e.clipboardData);
    if (images.length && onImageFiles) {
      onImageFiles(images);
      return;
    }
    const text = e.clipboardData.getData("text/plain");
    if (text) document.execCommand("insertText", false, text);
    emitChange();
  };

  const toolbarButton = (command: FormatCommand) => {
    const isActive = active[command];
    const label =
      command === "bold" ? t("editor.bold") : t("editor.italic");
    return (
      <button
        type="button"
        title={`${label} (Ctrl+${command === "bold" ? "B" : "I"})`}
        aria-label={label}
        aria-pressed={isActive}
        disabled={disabled}
        onMouseDown={(e) => {
          // Keep the text selection inside the editor.
          e.preventDefault();
          applyFormat(command);
        }}
        className={`h-6 w-6 inline-flex items-center justify-center rounded-md border text-xs transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
          isActive
            ? "border-(--ws-border) bg-(--ws-hover) text-(--ws-fg)"
            : "border-transparent text-(--ws-fg-muted) hover:bg-(--ws-hover)"
        } ${command === "bold" ? "font-bold" : "italic font-serif"}`}
      >
        {command === "bold" ? "B" : "I"}
      </button>
    );
  };

  return (
    <div
      className={`flex flex-col overflow-hidden text-sm rounded-lg border border-(--ws-border) ${
        disabled ? "opacity-60" : ""
      } ${className}`}
    >
      <div className="flex items-center gap-1 px-2 py-1 border-b border-(--ws-border)">
        {toolbarButton("bold")}
        {toolbarButton("italic")}
      </div>
      <div className="relative flex-1 min-h-0">
        {!value && placeholder ? (
          <span className="pointer-events-none absolute left-3 top-2 text-(--ws-fg-muted) opacity-60">
            {placeholder}
          </span>
        ) : null}
        <div
          ref={editorRef}
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          aria-disabled={disabled}
          contentEditable={!disabled}
          suppressContentEditableWarning
          onInput={emitChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onDragOver={(e) => {
            if (onImageFiles && !disabled) e.preventDefault();
          }}
          onDrop={(e) => {
            e.preventDefault();
            const images = imageFiles(e.dataTransfer);
            if (images.length && onImageFiles && !disabled) {
              e.stopPropagation();
              onImageFiles(images);
            }
          }}
          onKeyUp={updateActive}
          onMouseUp={updateActive}
          className="h-full overflow-y-auto px-3 py-2 whitespace-pre-wrap wrap-break-word text-(--ws-fg) focus:outline-none"
        />
      </div>
    </div>
  );
}
