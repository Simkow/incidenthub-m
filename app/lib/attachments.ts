/* Shared (client + server) attachment types and helpers. */

export type AttachmentEntityType = "note" | "task";

export type Attachment = {
  id: number;
  url: string;
  width: number | null;
  height: number | null;
  name: string | null;
  createdAt?: string;
};

/** Lightweight preview attached to list items (e.g. note cards). */
export type AttachmentPreview = { id: number; url: string };

export const MAX_IMAGE_MB = 10;
export const ACCEPTED_IMAGE_TYPES =
  "image/jpeg,image/png,image/gif,image/webp,image/avif,image/heic";

/**
 * Inserts a Cloudinary transformation into a delivery URL, e.g.
 * cloudinaryImage(url, "c_fill,w_200,h_200") -> .../upload/c_fill,w_200,h_200,f_auto,q_auto/...
 * Non-Cloudinary URLs are returned unchanged.
 */
export function cloudinaryImage(url: string, transformation: string) {
  const marker = "/image/upload/";
  const at = url.indexOf(marker);
  if (at === -1 || !url.includes("res.cloudinary.com")) return url;
  const head = url.slice(0, at + marker.length);
  const tail = url.slice(at + marker.length);
  return `${head}${transformation},f_auto,q_auto/${tail}`;
}

export const thumbnailUrl = (url: string, size = 240) =>
  cloudinaryImage(url, `c_fill,g_auto,w_${size},h_${size}`);

export const previewUrl = (url: string) =>
  cloudinaryImage(url, "c_limit,w_1600,h_1600");
