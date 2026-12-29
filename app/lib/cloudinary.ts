import "server-only";
import { createHash } from "node:crypto";

/*
  Minimal Cloudinary client (signed uploads, Admin API lookup, deletion).
  Uses the REST API directly, so no SDK dependency is needed.
  Required env: CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET.
*/

export const ALLOWED_IMAGE_FORMATS = [
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "avif",
  "heic",
] as const;

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export type CloudinaryResource = {
  public_id: string;
  secure_url: string;
  format?: string;
  width?: number;
  height?: number;
  bytes?: number;
  folder?: string;
  asset_folder?: string;
  original_filename?: string;
};

export class CloudinaryConfigError extends Error {}

function getConfig() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) {
    throw new CloudinaryConfigError(
      "Cloudinary is not configured (set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET)",
    );
  }
  return { cloudName, apiKey, apiSecret };
}

/** Cloudinary signature: sha1 of sorted "key=value" pairs joined by "&", plus the secret. */
function sign(params: Record<string, string | number>, apiSecret: string) {
  const toSign = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return createHash("sha1")
    .update(toSign + apiSecret)
    .digest("hex");
}

/** Folder that holds every image of one workspace. */
export function workspaceFolder(workspaceId: number) {
  return `incidenthub/ws_${workspaceId}`;
}

/** Parameters the browser needs for one signed direct upload into `folder`. */
export function createUploadSignature(folder: string) {
  const { cloudName, apiKey, apiSecret } = getConfig();
  const params = {
    allowed_formats: ALLOWED_IMAGE_FORMATS.join(","),
    folder,
    timestamp: Math.floor(Date.now() / 1000),
  };
  return {
    cloudName,
    apiKey,
    ...params,
    signature: sign(params, apiSecret),
    maxBytes: MAX_IMAGE_BYTES,
  };
}

function adminAuthHeader() {
  const { apiKey, apiSecret } = getConfig();
  return `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`;
}

/** Looks an uploaded image up via the Admin API; null when it does not exist. */
export async function getImageResource(
  publicId: string,
): Promise<CloudinaryResource | null> {
  const { cloudName } = getConfig();
  const path = publicId.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(
    `https://api.cloudinary.com/v1_1/${cloudName}/resources/image/upload/${path}`,
    { headers: { Authorization: adminAuthHeader() }, cache: "no-store" },
  );
  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) {
    throw new CloudinaryConfigError(
      `Cloudinary API key lacks permissions (${res.status}): ${await res.text()}`,
    );
  }
  if (!res.ok) {
    throw new Error(`Cloudinary lookup failed (${res.status})`);
  }
  return (await res.json()) as CloudinaryResource;
}

/** True when the resource was uploaded into `folder` (fixed or dynamic folder mode). */
export function isInFolder(resource: CloudinaryResource, folder: string) {
  return (
    resource.public_id.startsWith(`${folder}/`) ||
    resource.folder === folder ||
    resource.asset_folder === folder
  );
}

/** Deletes images from Cloudinary. Best effort: failures are logged, not thrown. */
export async function deleteImages(publicIds: string[]) {
  if (publicIds.length === 0) return;
  let config: ReturnType<typeof getConfig>;
  try {
    config = getConfig();
  } catch (error) {
    console.error("cloudinary delete skipped", error);
    return;
  }

  // The Admin API accepts up to 100 public ids per call.
  for (let i = 0; i < publicIds.length; i += 100) {
    const batch = publicIds.slice(i, i + 100);
    const query = batch
      .map((id) => `public_ids[]=${encodeURIComponent(id)}`)
      .join("&");
    try {
      const res = await fetch(
        `https://api.cloudinary.com/v1_1/${config.cloudName}/resources/image/upload?${query}&invalidate=true`,
        { method: "DELETE", headers: { Authorization: adminAuthHeader() } },
      );
      if (!res.ok) {
        console.error("cloudinary delete failed", res.status, await res.text());
      }
    } catch (error) {
      console.error("cloudinary delete error", error);
    }
  }
}
