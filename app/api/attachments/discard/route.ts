import { sql } from "../../../lib/db";
import {
  deleteImages,
  getImageResource,
  isInFolder,
  workspaceFolder,
} from "../../../lib/cloudinary";
import {
  HttpError,
  ensureAttachmentsTable,
  errorResponse,
  parsePublicIds,
  requireSessionUser,
  resolveWorkspaceByName,
} from "../../../lib/attachments.server";

export const dynamic = "force-dynamic";

/**
 * POST /api/attachments/discard { workspace, publicIds }
 * Deletes images uploaded for a note/task that was never saved. Only images in
 * the workspace's folder that are not linked to anything can be removed here.
 */
export async function POST(req: Request) {
  try {
    const user = await requireSessionUser();
    const body = (await req.json().catch(() => null)) as {
      workspace?: unknown;
      publicIds?: unknown;
    } | null;

    const workspace =
      typeof body?.workspace === "string" ? body.workspace.trim() : "";
    if (!workspace) throw new HttpError(400, "workspace is required");
    const publicIds = parsePublicIds(body?.publicIds);
    if (publicIds.length === 0)
      return Response.json({ deleted: 0 }, { status: 200 });

    const folder = workspaceFolder(
      await resolveWorkspaceByName(user.id, workspace),
    );

    await ensureAttachmentsTable();
    const linked = (await sql`
      SELECT public_id FROM attachments WHERE public_id = ANY(${publicIds})
    `) as { public_id: string }[];
    const linkedSet = new Set(linked.map((r) => r.public_id));

    const toDelete: string[] = [];
    for (const publicId of publicIds) {
      if (linkedSet.has(publicId)) continue;
      const resource = await getImageResource(publicId);
      if (resource && isInFolder(resource, folder))
        toDelete.push(resource.public_id);
    }

    await deleteImages(toDelete);
    return Response.json({ deleted: toDelete.length }, { status: 200 });
  } catch (error) {
    return errorResponse(error, "discard-attachments error");
  }
}
