import "server-only";
import { cookies } from "next/headers";
import { jwtVerify } from "jose";
import { sql } from "./db";
import {
  CloudinaryConfigError,
  MAX_IMAGE_BYTES,
  deleteImages,
  getImageResource,
  isInFolder,
  workspaceFolder,
} from "./cloudinary";
import type { Attachment, AttachmentEntityType } from "./attachments";

/* ---------- schema ---------- */

let schemaReady: Promise<void> | null = null;

/** Creates the attachments table if it is missing (mirrors db/migrations/001_attachments.sql). */
export function ensureAttachmentsTable() {
  schemaReady ??= (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS attachments (
        id                BIGSERIAL PRIMARY KEY,
        workspace_id      INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        note_id           BIGINT REFERENCES notes(id) ON DELETE CASCADE,
        task_id           INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
        uploaded_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
        public_id         TEXT NOT NULL UNIQUE,
        secure_url        TEXT NOT NULL,
        format            TEXT,
        width             INTEGER,
        height            INTEGER,
        bytes             INTEGER,
        original_filename TEXT,
        created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT attachments_one_parent CHECK ((note_id IS NULL) <> (task_id IS NULL))
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS attachments_note_id_idx ON attachments (note_id) WHERE note_id IS NOT NULL`;
    await sql`CREATE INDEX IF NOT EXISTS attachments_task_id_idx ON attachments (task_id) WHERE task_id IS NOT NULL`;
    await sql`CREATE INDEX IF NOT EXISTS attachments_workspace_id_idx ON attachments (workspace_id)`;
  })().catch((error) => {
    schemaReady = null;
    throw error;
  });
  return schemaReady;
}

/* ---------- auth & access ---------- */

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The signed-in user, from the auth_token cookie set at login. */
export async function requireSessionUser(): Promise<{
  id: number;
  name: string;
}> {
  const secret = process.env.JWT_SECRET;
  const token = (await cookies()).get("auth_token")?.value;
  if (!secret || !token) throw new HttpError(401, "Unauthorized");

  let name: unknown;
  try {
    const { payload } = await jwtVerify(
      token,
      new TextEncoder().encode(secret),
    );
    name = payload.name;
  } catch {
    throw new HttpError(401, "Unauthorized");
  }
  if (typeof name !== "string" || !name)
    throw new HttpError(401, "Unauthorized");

  const rows = await sql`SELECT id FROM users WHERE name = ${name} LIMIT 1`;
  const id = (rows[0] as { id: number } | undefined)?.id;
  if (!id) throw new HttpError(401, "Unauthorized");
  return { id, name };
}

async function hasWorkspaceAccess(userId: number, workspaceId: number) {
  const rows = await sql`
    SELECT 1
    FROM workspaces w
    LEFT JOIN workspace_members wm
      ON wm.workspace_id = w.id AND wm.user_id = ${userId}
    WHERE w.id = ${workspaceId}
      AND (w.owner_id = ${userId} OR wm.user_id IS NOT NULL)
    LIMIT 1
  `;
  return rows.length > 0;
}

/** Workspace id by name, only if the user can access it (same lookup as the notes routes). */
export async function resolveWorkspaceByName(userId: number, name: string) {
  const rows = await sql`
    SELECT w.id
    FROM workspaces w
    LEFT JOIN workspace_members wm
      ON wm.workspace_id = w.id AND wm.user_id = ${userId}
    WHERE w.workspace_name = ${name}
      AND (w.owner_id = ${userId} OR wm.user_id IS NOT NULL)
    ORDER BY w.id ASC
    LIMIT 1
  `;
  const id = (rows[0] as { id: number } | undefined)?.id;
  if (!id) throw new HttpError(403, "Forbidden");
  return Number(id);
}

/** Workspace of a note or task, only if the user can access it. */
export async function resolveEntityWorkspace(
  userId: number,
  type: AttachmentEntityType,
  entityId: number,
) {
  const rows =
    type === "note"
      ? await sql`SELECT workspace_id FROM notes WHERE id = ${entityId} LIMIT 1`
      : await sql`SELECT workspace_id FROM tasks WHERE id = ${entityId} LIMIT 1`;
  const workspaceId = (rows[0] as { workspace_id: number | null } | undefined)
    ?.workspace_id;
  if (!workspaceId) throw new HttpError(404, `${type} not found`);
  if (!(await hasWorkspaceAccess(userId, Number(workspaceId)))) {
    throw new HttpError(403, "Forbidden");
  }
  return Number(workspaceId);
}

/* ---------- parsing ---------- */

export function parseEntityType(value: unknown): AttachmentEntityType {
  if (value === "note" || value === "task") return value;
  throw new HttpError(400, "type must be 'note' or 'task'");
}

export function parsePositiveId(value: unknown, field = "id") {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n <= 0)
    throw new HttpError(400, `${field} is invalid`);
  return n;
}

export function parsePublicIds(value: unknown, max = 20): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter((v) => v.length > 0 && v.length <= 300);
  return Array.from(new Set(ids)).slice(0, max);
}

/* ---------- queries ---------- */

type AttachmentRow = {
  id: number | string;
  secure_url: string;
  width: number | null;
  height: number | null;
  original_filename: string | null;
  created_at: string;
};

function toAttachment(row: AttachmentRow): Attachment {
  return {
    id: Number(row.id),
    url: row.secure_url,
    width: row.width,
    height: row.height,
    name: row.original_filename,
    createdAt: row.created_at,
  };
}

export async function listAttachments(
  type: AttachmentEntityType,
  entityId: number,
) {
  await ensureAttachmentsTable();
  const rows =
    type === "note"
      ? await sql`
          SELECT id, secure_url, width, height, original_filename, created_at
          FROM attachments WHERE note_id = ${entityId} ORDER BY id ASC
        `
      : await sql`
          SELECT id, secure_url, width, height, original_filename, created_at
          FROM attachments WHERE task_id = ${entityId} ORDER BY id ASC
        `;
  return (rows as AttachmentRow[]).map(toAttachment);
}

/**
 * Links images the browser uploaded to Cloudinary to a note or task.
 * Every image is checked against Cloudinary itself: it must exist, sit in the
 * workspace's folder and be within the size limit. Rejected images are deleted.
 */
export async function registerAttachments(opts: {
  userId: number;
  workspaceId: number;
  type: AttachmentEntityType;
  entityId: number;
  publicIds: string[];
}) {
  await ensureAttachmentsTable();
  const folder = workspaceFolder(opts.workspaceId);
  const added: Attachment[] = [];
  const rejected: string[] = [];

  for (const publicId of opts.publicIds) {
    const resource = await getImageResource(publicId);
    if (!resource || !isInFolder(resource, folder)) {
      rejected.push(publicId);
      continue;
    }
    if ((resource.bytes ?? 0) > MAX_IMAGE_BYTES) {
      rejected.push(publicId);
      await deleteImages([resource.public_id]);
      continue;
    }

    const noteId = opts.type === "note" ? opts.entityId : null;
    const taskId = opts.type === "task" ? opts.entityId : null;
    const rows = await sql`
      INSERT INTO attachments (
        workspace_id, note_id, task_id, uploaded_by, public_id, secure_url,
        format, width, height, bytes, original_filename
      )
      VALUES (
        ${opts.workspaceId}, ${noteId}, ${taskId}, ${opts.userId},
        ${resource.public_id}, ${resource.secure_url}, ${resource.format ?? null},
        ${resource.width ?? null}, ${resource.height ?? null},
        ${resource.bytes ?? null}, ${resource.original_filename ?? null}
      )
      ON CONFLICT (public_id) DO NOTHING
      RETURNING id, secure_url, width, height, original_filename, created_at
    `;
    if (rows[0]) added.push(toAttachment(rows[0] as AttachmentRow));
    else rejected.push(publicId);
  }

  return { added, rejected };
}

/** Removes Cloudinary files of a note/task/workspace before its rows are deleted. */
export async function deleteAttachmentFilesFor(
  scope: { noteId: number } | { taskIds: number[] } | { workspaceId: number },
) {
  try {
    await ensureAttachmentsTable();
    let rows: unknown[];
    if ("noteId" in scope) {
      rows =
        await sql`SELECT public_id FROM attachments WHERE note_id = ${scope.noteId}`;
    } else if ("taskIds" in scope) {
      if (scope.taskIds.length === 0) return;
      rows =
        await sql`SELECT public_id FROM attachments WHERE task_id = ANY(${scope.taskIds})`;
    } else {
      rows =
        await sql`SELECT public_id FROM attachments WHERE workspace_id = ${scope.workspaceId}`;
    }
    await deleteImages(
      (rows as { public_id: string }[]).map((r) => r.public_id),
    );
  } catch (error) {
    // Never block deleting the note/task itself because of file cleanup.
    console.error("attachment cleanup failed", error);
  }
}

export function errorResponse(error: unknown, context: string) {
  if (error instanceof HttpError) {
    return Response.json({ message: error.message }, { status: error.status });
  }
  if (error instanceof CloudinaryConfigError) {
    console.error(context, error.message);
    return Response.json(
      { message: "Image storage is not configured or the API key lacks permissions" },
      { status: 503 },
    );
  }
  console.error(context, error);
  return Response.json({ message: "Internal server error" }, { status: 500 });
}
