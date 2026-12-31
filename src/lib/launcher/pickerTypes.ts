// Row/section shapes for the launcher CharacterPickerDialog (phase 4).
// Kept in a .ts module so both the dialog and its callers import one type.

export interface PickerRow {
  /** null = the "story default" row (clears the slot override). */
  id: string | null;
  name: string;
  description?: string;
  thumbnailUrl?: string | null;
  badge?: string;
  disabled?: boolean;
  /** Provenance, for context menus and styling. */
  kind: "default" | "story" | "library";
}

export interface PickerSection {
  label: string;
  rows: PickerRow[];
}
