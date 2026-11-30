import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";

// How a PDF opens until the file has a layout of its own: one column of pages, or one page at a time.
export const PDF_LAYOUTS = ["column", "single"] as const;
export type PdfLayout = (typeof PDF_LAYOUTS)[number];
export const PDF_LAYOUT_OPTIONS: readonly { label: string; value: PdfLayout }[] = [
  { label: "Column", value: "column" },
  { label: "One page", value: "single" },
];

export const viewerSettings = defineSettings({
  id: "viewer",
  scope: "host",
  version: 1,
  schema: z.object({
    // A timeline card per agent turn listing the documents that changed while it ran.
    turnCards: z.boolean().default(true),
    kindColors: z.boolean().default(true),
    // Where a document opens on a wide layout; unset until the first-open chooser is answered, and read as auto.
    openDocuments: z.enum(["auto", "side", "full"]).optional(),
    // The layout a PDF opens in where the file was never read here, or has no layout saved.
    pdfLayout: z.enum(PDF_LAYOUTS).default("column"),
    // Off opens every document at its first page and saves no reading position.
    rememberPosition: z.boolean().default(true),
  }),
});
export type ViewerSettings = z.infer<typeof viewerSettings.schema>;

// The host serves these as ordinary plugin RPCs, so surfaces without the settings hook can read them.
export const viewerSettingsRpc = settingsRpc(viewerSettings.id);
