import {
  createUploadSignature,
  workspaceFolder,
} from "../../../lib/cloudinary";
import {
  errorResponse,
  parseEntityType,
  parsePositiveId,
  requireSessionUser,
  resolveEntityWorkspace,
  resolveWorkspaceByName,
} from "../../../lib/attachments.server";

export const dynamic = "force-dynamic";

/**
 * POST /api/attachments/sign
 *   { type, id }      — upload for an existing note/task
 *   { workspace }     — upload for a note/task that is still being created
 * Returns the signed parameters for one direct browser upload to Cloudinary.
 */
export async function POST(req: Request) {
  try {
    const user = await requireSessionUser();
    const body = (await req.json().catch(() => null)) as {
      type?: unknown;
      id?: unknown;
      workspace?: unknown;
    } | null;

    const workspaceId =
      typeof body?.workspace === "string" && body.workspace.trim()
        ? await resolveWorkspaceByName(user.id, body.workspace.trim())
        : await resolveEntityWorkspace(
            user.id,
            parseEntityType(body?.type),
            parsePositiveId(body?.id),
          );

    return Response.json(createUploadSignature(workspaceFolder(workspaceId)), {
      status: 200,
    });
  } catch (error) {
    return errorResponse(error, "sign-upload error");
  }
}
