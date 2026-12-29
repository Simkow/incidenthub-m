"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../i18n/I18nProvider";
import { previewUrl } from "../../lib/attachments";

export type LightboxImage = { key: string; url: string; name?: string | null };

type Props = {
  images: LightboxImage[];
  index: number | null;
  onIndexChange: (index: number | null) => void;
};

export function ImageLightbox({ images, index, onIndexChange }: Props) {
  const { t } = useI18n();
  const image = index !== null ? images[index] : undefined;
  const count = images.length;

  useEffect(() => {
    if (index === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Close only the lightbox, not the modal underneath.
        e.stopPropagation();
        onIndexChange(null);
      } else if (e.key === "ArrowRight" && count > 1) {
        onIndexChange((index + 1) % count);
      } else if (e.key === "ArrowLeft" && count > 1) {
        onIndexChange((index - 1 + count) % count);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [index, count, onIndexChange]);

  if (!image || typeof document === "undefined") return null;

  const container = document.querySelector(".ws-theme") ?? document.body;
  const navButton =
    "absolute top-1/2 -translate-y-1/2 h-10 w-10 rounded-full bg-black/50 text-white text-lg hover:bg-black/70";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={image.name ?? t("attachments.preview")}
      className="fixed inset-0 z-100 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onIndexChange(null);
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- Cloudinary already resizes and optimizes */}
      <img
        src={previewUrl(image.url)}
        alt={image.name ?? ""}
        className="max-h-[85vh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
      />

      <div className="absolute top-3 right-3 flex gap-2">
        <a
          href={image.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs px-3 py-1.5 rounded-lg bg-black/50 text-white hover:bg-black/70"
        >
          {t("attachments.openOriginal")}
        </a>
        <button
          type="button"
          onClick={() => onIndexChange(null)}
          className="text-xs px-3 py-1.5 rounded-lg bg-black/50 text-white hover:bg-black/70"
        >
          {t("attachments.close")}
        </button>
      </div>

      {count > 1 ? (
        <>
          <button
            type="button"
            aria-label={t("attachments.previous")}
            onClick={() => onIndexChange((index! - 1 + count) % count)}
            className={`${navButton} left-3`}
          >
            ‹
          </button>
          <button
            type="button"
            aria-label={t("attachments.next")}
            onClick={() => onIndexChange((index! + 1) % count)}
            className={`${navButton} right-3`}
          >
            ›
          </button>
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 text-xs text-white/80">
            {index! + 1} / {count}
          </div>
        </>
      ) : null}
    </div>,
    container,
  );
}
