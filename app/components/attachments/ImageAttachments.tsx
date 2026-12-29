"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { useI18n } from "../../i18n/I18nProvider";
import {
  ACCEPTED_IMAGE_TYPES,
  MAX_IMAGE_MB,
  thumbnailUrl,
  type Attachment,
  type AttachmentEntityType,
} from "../../lib/attachments";
import { ImageLightbox } from "./ImageLightbox";

/*
  Image attachments of a note or task, stored in Cloudinary.

  - entity mode ({ entityType, entityId }): images of an existing note/task,
    linked in the database as soon as they finish uploading.
  - draft mode ({ workspace }): a note/task that is still being created.
    Uploaded images are kept here until the parent saves the item and sends
    getPublicIds() along; if the form is closed without saving they are
    deleted from Cloudinary again.
*/

type Target =
  | { entityType: AttachmentEntityType; entityId: number; workspace?: never }
  | { workspace: string; entityType?: never; entityId?: never };

type Props = Target & {
  disabled?: boolean;
  /** Called after images are added or removed (entity mode). */
  onChange?: () => void;
  className?: string;
};

export type ImageAttachmentsHandle = {
  /** Upload files, e.g. pasted or dropped into the text editor. */
  addFiles: (files: File[]) => void;
  /** Draft mode: public ids of the finished uploads. */
  getPublicIds: () => string[];
  /** Draft mode: the item was saved; keep the uploads and clear the list. */
  commit: () => void;
  /** True while any upload is still running. */
  isUploading: () => boolean;
};

type Item = {
  key: string;
  url: string;
  name: string | null;
  attachmentId?: number;
  publicId?: string;
  progress?: number; // 0..1 while uploading
};

type UploadSignature = {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  signature: string;
  folder: string;
  allowed_formats: string;
  maxBytes: number;
};

type CloudinaryUploadResult = {
  public_id: string;
  secure_url: string;
  original_filename?: string;
};

const MAX_BYTES = MAX_IMAGE_MB * 1024 * 1024;

async function readMessage(res: Response, fallback: string) {
  const data = (await res.json().catch(() => null)) as {
    message?: unknown;
    error?: { message?: unknown };
  } | null;
  if (typeof data?.message === "string") return data.message;
  if (typeof data?.error?.message === "string") return data.error.message;
  return fallback;
}

function uploadToCloudinary(
  file: File,
  sig: UploadSignature,
  onProgress: (fraction: number) => void,
): Promise<CloudinaryUploadResult> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);
    form.append("api_key", sig.apiKey);
    form.append("timestamp", String(sig.timestamp));
    form.append("signature", sig.signature);
    form.append("folder", sig.folder);
    form.append("allowed_formats", sig.allowed_formats);

    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `https://api.cloudinary.com/v1_1/${sig.cloudName}/image/upload`,
    );
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data:
        | (CloudinaryUploadResult & { error?: { message?: string } })
        | null = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.public_id)
        resolve(data);
      else reject(new Error(data?.error?.message ?? `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error("Network error"));
    xhr.send(form);
  });
}

export const ImageAttachments = forwardRef<ImageAttachmentsHandle, Props>(
  function ImageAttachments(
    {
      entityType,
      entityId,
      workspace,
      disabled = false,
      onChange,
      className = "",
    },
    ref,
  ) {
    const { t } = useI18n();
    const isDraft = typeof workspace === "string";
    const [items, setItems] = useState<Item[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [dragOver, setDragOver] = useState(false);
    const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const uploadingRef = useRef(0);
    const itemsRef = useRef<Item[]>([]);
    const committedRef = useRef(false);
    const tRef = useRef(t);
    const workspaceRef = useRef(workspace);
    useEffect(() => {
      itemsRef.current = items;
      tRef.current = t;
      workspaceRef.current = workspace;
    });

    /* ---------- load existing images (entity mode) ---------- */

    useEffect(() => {
      if (isDraft || !entityType || !entityId) return;
      let cancelled = false;
      setItems([]);
      setError(null);
      setLoading(true);

      (async () => {
        try {
          const res = await fetch(
            `/api/attachments?type=${entityType}&id=${encodeURIComponent(entityId)}`,
            { cache: "no-store" },
          );
          if (!res.ok)
            throw new Error(await readMessage(res, `HTTP ${res.status}`));
          const data = (await res.json()) as { attachments?: Attachment[] };
          if (cancelled) return;
          setItems(
            (data.attachments ?? []).map((a) => ({
              key: `a${a.id}`,
              url: a.url,
              name: a.name,
              attachmentId: a.id,
            })),
          );
        } catch (e) {
          if (!cancelled) {
            setError(
              tRef.current("attachments.loadFailed", {
                message: e instanceof Error ? e.message : "",
              }),
            );
          }
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();

      return () => {
        cancelled = true;
      };
    }, [isDraft, entityType, entityId]);

    /* ---------- draft cleanup: delete uploads that were never saved ---------- */

    const discardDraftUploads = useCallback((publicIds: string[]) => {
      const workspace = workspaceRef.current;
      if (typeof workspace !== "string" || !workspace || publicIds.length === 0)
        return;
      void fetch("/api/attachments/discard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspace, publicIds }),
        keepalive: true,
      }).catch(() => undefined);
    }, []);

    useEffect(() => {
      return () => {
        if (committedRef.current) return;
        discardDraftUploads(
          itemsRef.current
            .map((i) => i.publicId)
            .filter((id): id is string => !!id),
        );
      };
    }, [discardDraftUploads]);

    /* ---------- upload ---------- */

    const addFiles = useCallback(
      async (files: File[]) => {
        if (disabled || files.length === 0) return;
        setError(null);
        committedRef.current = false;

        const problems: string[] = [];
        const valid = files.filter((file) => {
          if (!file.type.startsWith("image/")) {
            problems.push(t("attachments.notImage", { name: file.name }));
            return false;
          }
          if (file.size > MAX_BYTES) {
            problems.push(
              t("attachments.tooLarge", { name: file.name, mb: MAX_IMAGE_MB }),
            );
            return false;
          }
          return true;
        });
        if (problems.length) setError(problems.join(" "));
        if (valid.length === 0) return;

        const pending = valid.map((file, i) => ({
          file,
          key: `u${Date.now()}_${i}_${Math.random().toString(36).slice(2, 8)}`,
          localUrl: URL.createObjectURL(file),
        }));
        setItems((prev) => [
          ...prev,
          ...pending.map((p) => ({
            key: p.key,
            url: p.localUrl,
            name: p.file.name,
            progress: 0,
          })),
        ]);
        uploadingRef.current += pending.length;

        const update = (key: string, patch: Partial<Item> | null) =>
          setItems((prev) =>
            patch === null
              ? prev.filter((i) => i.key !== key)
              : prev.map((i) => (i.key === key ? { ...i, ...patch } : i)),
          );

        let signature: UploadSignature;
        try {
          const res = await fetch("/api/attachments/sign", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              isDraft ? { workspace } : { type: entityType, id: entityId },
            ),
          });
          if (!res.ok)
            throw new Error(await readMessage(res, `HTTP ${res.status}`));
          signature = (await res.json()) as UploadSignature;
        } catch (e) {
          pending.forEach((p) => {
            update(p.key, null);
            URL.revokeObjectURL(p.localUrl);
          });
          uploadingRef.current -= pending.length;
          setError(
            t("attachments.uploadFailed", {
              message: e instanceof Error ? e.message : "",
            }),
          );
          return;
        }

        let changed = false;
        const failures: string[] = [];

        await Promise.all(
          pending.map(async (p) => {
            try {
              const uploaded = await uploadToCloudinary(
                p.file,
                signature,
                (fraction) => update(p.key, { progress: fraction }),
              );

              if (isDraft) {
                update(p.key, {
                  url: uploaded.secure_url,
                  publicId: uploaded.public_id,
                  progress: undefined,
                });
              } else {
                const res = await fetch("/api/attachments", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    type: entityType,
                    id: entityId,
                    publicIds: [uploaded.public_id],
                  }),
                });
                const data = (await res.json().catch(() => null)) as {
                  added?: Attachment[];
                  message?: string;
                } | null;
                const added = data?.added?.[0];
                if (!res.ok || !added)
                  throw new Error(data?.message ?? `HTTP ${res.status}`);
                update(p.key, {
                  key: `a${added.id}`,
                  url: added.url,
                  attachmentId: added.id,
                  progress: undefined,
                });
                changed = true;
              }
            } catch (e) {
              update(p.key, null);
              failures.push(
                `${p.file.name}: ${e instanceof Error ? e.message : ""}`,
              );
            } finally {
              uploadingRef.current -= 1;
              URL.revokeObjectURL(p.localUrl);
            }
          }),
        );

        if (failures.length) {
          setError(
            t("attachments.uploadFailed", { message: failures.join("; ") }),
          );
        }
        if (changed) onChange?.();
      },
      [disabled, isDraft, workspace, entityType, entityId, onChange, t],
    );

    /* ---------- remove ---------- */

    const removeItem = async (item: Item) => {
      if (item.progress !== undefined) return;
      setError(null);

      if (isDraft) {
        setItems((prev) => prev.filter((i) => i.key !== item.key));
        if (item.publicId) discardDraftUploads([item.publicId]);
        return;
      }

      const snapshot = itemsRef.current;
      setItems((prev) => prev.filter((i) => i.key !== item.key));
      try {
        const res = await fetch("/api/attachments", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: item.attachmentId }),
        });
        if (!res.ok)
          throw new Error(await readMessage(res, `HTTP ${res.status}`));
        onChange?.();
      } catch (e) {
        setItems(snapshot);
        setError(
          t("attachments.deleteFailed", {
            message: e instanceof Error ? e.message : "",
          }),
        );
      }
    };

    useImperativeHandle(
      ref,
      () => ({
        addFiles: (files) => void addFiles(files),
        getPublicIds: () =>
          itemsRef.current
            .map((i) => i.publicId)
            .filter((id): id is string => !!id),
        commit: () => {
          committedRef.current = true;
          setItems([]);
        },
        isUploading: () => uploadingRef.current > 0,
      }),
      [addFiles],
    );

    /* ---------- drag & drop ---------- */

    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer.types).includes("Files");

    const onDragOver = (e: DragEvent<HTMLElement>) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      setDragOver(true);
    };

    const onDrop = (e: DragEvent<HTMLElement>) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      setDragOver(false);
      void addFiles(Array.from(e.dataTransfer.files));
    };

    const finished = items.filter((i) => i.progress === undefined);

    return (
      <section
        className={`flex flex-col gap-2 rounded-lg border border-dashed p-2 transition-colors ${
          dragOver
            ? "border-(--ws-fg-muted) bg-(--ws-hover)"
            : "border-(--ws-border)"
        } ${className}`}
        onDragOver={onDragOver}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-(--ws-fg-muted)">
            {t("attachments.title")}
            {items.length ? ` (${items.length})` : ""}
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            className="text-xs px-2.5 py-1 rounded-lg border border-(--ws-border) text-(--ws-fg-muted) hover:bg-(--ws-hover) disabled:opacity-60 disabled:cursor-not-allowed"
          >
            + {t("attachments.add")}
          </button>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPTED_IMAGE_TYPES}
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void addFiles(files);
            }}
          />
        </div>

        {items.length ? (
          <ul className="flex flex-wrap gap-2">
            {items.map((item) => {
              const uploading = item.progress !== undefined;
              const index = finished.indexOf(item);
              return (
                <li key={item.key} className="group relative h-20 w-20">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => setLightboxIndex(index)}
                    title={item.name ?? undefined}
                    className="h-full w-full overflow-hidden rounded-md border border-(--ws-border) bg-(--ws-surface-2) disabled:cursor-wait"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- Cloudinary already resizes and optimizes */}
                    <img
                      src={uploading ? item.url : thumbnailUrl(item.url, 160)}
                      alt={item.name ?? ""}
                      loading="lazy"
                      className={`h-full w-full object-cover ${uploading ? "opacity-50" : ""}`}
                    />
                  </button>
                  {uploading ? (
                    <div className="pointer-events-none absolute inset-x-1 bottom-1 h-1 overflow-hidden rounded bg-black/30">
                      <div
                        className="h-full bg-white transition-[width]"
                        style={{
                          width: `${Math.round((item.progress ?? 0) * 100)}%`,
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={t("attachments.remove")}
                      title={t("attachments.remove")}
                      onClick={() => void removeItem(item)}
                      className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full border border-(--ws-border) bg-(--ws-surface) text-[11px] leading-none text-(--ws-fg) opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100 disabled:hidden"
                    >
                      ×
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[11px] text-(--ws-fg-muted) opacity-70">
            {loading
              ? t("attachments.loading")
              : t("attachments.hint", { mb: MAX_IMAGE_MB })}
          </p>
        )}

        {error ? <p className="text-[11px] text-red-400">{error}</p> : null}

        <ImageLightbox
          images={finished.map((i) => ({
            key: i.key,
            url: i.url,
            name: i.name,
          }))}
          index={lightboxIndex}
          onIndexChange={setLightboxIndex}
        />
      </section>
    );
  },
);
