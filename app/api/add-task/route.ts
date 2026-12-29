import { sql } from "../../lib/db";
import {
  parsePublicIds,
  registerAttachments,
} from "../../lib/attachments.server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const {
      title,
      priority,
      description,
      due_date,
      assignee,
      workspace,
      created_by,
      attachments,
    } = await req.json();

    if (!title || !priority || !description || !due_date || !assignee) {
      return Response.json(
        { message: "Please fill in all required fields" },
        { status: 400 },
      );
    }

    const idRow = await sql`SELECT id FROM users WHERE name = ${assignee} LIMIT 1`;

    if (!idRow.length) {
      return Response.json({ message: "Assignee not found" }, { status: 400 });
    }
    const id = (idRow[0] as { id: number }).id;

    let createdById: number | null = null;
    if (typeof created_by === "number" && Number.isFinite(created_by)) {
      createdById = created_by;
    } else if (typeof created_by === "string" && created_by.trim()) {
      const createdRow = await sql`
        SELECT id
        FROM users
        WHERE name = ${created_by.trim()}
        LIMIT 1
      `;

      if (!createdRow.length) {
        return Response.json(
          { message: "Creator not found" },
          { status: 400 },
        );
      }

      createdById = (createdRow[0] as { id: number }).id;
    }

    const workspaceName = String(workspace ?? "").trim();
    let workspaceId: number | null = null;

    if (workspaceName) {
      if (createdById === null) {
        return Response.json(
          { message: "created_by is required when workspace is provided" },
          { status: 400 },
        );
      }

      const wsRow = await sql`
        SELECT w.id
        FROM workspaces w
        LEFT JOIN workspace_members wm
          ON wm.workspace_id = w.id AND wm.user_id = ${createdById}
        WHERE w.workspace_name = ${workspaceName}
          AND (w.owner_id = ${createdById} OR wm.user_id IS NOT NULL)
        ORDER BY w.id ASC
        LIMIT 1
      `;

      if (!wsRow.length) {
        return Response.json(
          { message: "Forbidden" },
          { status: 403 },
        );
      }

      workspaceId = (wsRow[0] as { id: number }).id;
    }

    let taskId: number | null = null;
    const eventCreatorId = createdById ?? id;

    if (workspaceId !== null) {
      if (createdById !== null) {
        const inserted = await sql`
          INSERT INTO tasks (title, description, priority, due_date, assignee_id, workspace_id, created_by, assignee)
          VALUES (${title}, ${description}, ${priority}, ${due_date}, ${id}, ${workspaceId}, ${createdById}, ${assignee})
          RETURNING id
        `;
        taskId = (inserted[0] as { id: number } | undefined)?.id ?? null;
      } else {
        const inserted = await sql`
          INSERT INTO tasks (title, description, priority, due_date, assignee_id, workspace_id, assignee)
          VALUES (${title}, ${description}, ${priority}, ${due_date}, ${id}, ${workspaceId}, ${assignee})
          RETURNING id
        `;
        taskId = (inserted[0] as { id: number } | undefined)?.id ?? null;
      }
    } else {
      if (createdById !== null) {
        const inserted = await sql`
          INSERT INTO tasks (title, description, priority, due_date, assignee_id, created_by, assignee)
          VALUES (${title}, ${description}, ${priority}, ${due_date}, ${id}, ${createdById}, ${assignee})
          RETURNING id
        `;
        taskId = (inserted[0] as { id: number } | undefined)?.id ?? null;
      } else {
        const inserted = await sql`
          INSERT INTO tasks (title, description, priority, due_date, assignee_id, assignee)
          VALUES (${title}, ${description}, ${priority}, ${due_date}, ${id}, ${assignee})
          RETURNING id
        `;
        taskId = (inserted[0] as { id: number } | undefined)?.id ?? null;
      }
    }

    const publicIds = parsePublicIds(attachments);
    if (taskId && workspaceId !== null && publicIds.length) {
      try {
        await registerAttachments({
          userId: eventCreatorId,
          workspaceId,
          type: "task",
          entityId: taskId,
          publicIds,
        });
      } catch (error) {
        console.error("add-task attachments error", error);
      }
    }

    if (taskId && workspaceId !== null) {
      await sql`
        INSERT INTO calendar_events (
          workspace_id,
          created_by,
          assignee_id,
          title,
          description,
          start_at,
          end_at,
          all_day,
          color,
          status,
          linked_task_id
        )
        VALUES (
          ${workspaceId},
          ${eventCreatorId},
          ${id},
          ${title},
          ${description},
          ${due_date},
          ${due_date},
          ${true},
          ${null},
          ${"planned"},
          ${taskId}
        )
      `;
    }

    return Response.json({ message: "Task added successfully", id: taskId }, { status: 200 });
  } catch (error) {
    console.error(error);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}
