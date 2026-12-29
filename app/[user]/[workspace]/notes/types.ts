import type { AttachmentPreview } from "../../../lib/attachments";

export type Note = {
  id: number;
  title: string;
  content: string;
  is_pinned: boolean;
  owner: string;
  images: AttachmentPreview[];
};
