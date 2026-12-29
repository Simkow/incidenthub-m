import { sql } from "../../lib/db";
import { deleteImages } from "../../lib/cloudinary";
import {
  HttpError,
  ensureAttachmentsTable,
  errorResponse,
  listAttachments,
  parseEntityType,
  parsePositiveId,
  parsePublicIds,
  registerAttachments,
  requireSessionUser,
  resolveEntityWorkspace,
} from "../../lib/attachments.server";

export const dynamic = "force-dynamic";

/** GET /api/attachments?type=note|task&id=123 — images of one note or task. */
export async function GET(req: Request) {
  try {
    const user = await requireSessionUser();
    const params = new URL(req.url).searchParams;
    const type = parseEntityType(params.get("type"));
    const entityId = parsePositiveId(params.get("id"));
    await resolveEntityWorkspace(user.id, type, entityId);

    const attachments = await listAttachments(type, entityId);
    return Response.json({ attachments }, { status: 200 });
  } catch (error) {
    return errorResponse(error, "get-attachments error");
  }
}

/** POST /api/attachments { type, id, publicIds } — link uploaded images to a note or task. */
export async function POST(req: Request) {
  try {
    const user = await requireSessionUser();
    const body = (await req.json().catch(() => null)) as {
      type?: unknown;
      id?: unknown;
      publicIds?: unknown;
    } | null;

    const type = parseEntityType(body?.type);
    const entityId = parsePositiveId(body?.id);
    const publicIds = parsePublicIds(body?.publicIds);
    if (publicIds.length === 0)
      throw new HttpError(400, "publicIds are required");

    const workspaceId = await resolveEntityWorkspace(user.id, type, entityId);
    const result = await registerAttachments({
      userId: user.id,
      workspaceId,
      type,
      entityId,
      publicIds,
    });

    return Response.json(result, { status: result.added.length ? 201 : 400 });
  } catch (error) {
    return errorResponse(error, "add-attachments error");
  }
}

/** DELETE /api/attachments { id } — remove one image (database row and Cloudinary file). */
export async function DELETE(req: Request) {
  try {
    const user = await requireSessionUser();
    const body = (await req.json().catch(() => null)) as {
      id?: unknown;
    } | null;
    const id = parsePositiveId(body?.id);

    await ensureAttachmentsTable();
    const rows = await sql`
      SELECT public_id, note_id, task_id FROM attachments WHERE id = ${id} LIMIT 1
    `;
    const row = rows[0] as
      | { public_id: string; note_id: number | null; task_id: number | null }
      | undefined;
    if (!row) throw new HttpError(404, "Attachment not found");

    if (row.note_id)
      await resolveEntityWorkspace(user.id, "note", Number(row.note_id));
    else await resolveEntityWorkspace(user.id, "task", Number(row.task_id));

    await sql`DELETE FROM attachments WHERE id = ${id}`;
    await deleteImages([row.public_id]);
    return Response.json({ message: "Attachment deleted" }, { status: 200 });
  } catch (error) {
    return errorResponse(error, "delete-attachment error");
  }
}
