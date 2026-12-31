/**
 * First-launch setup and the "models this story needs" question: what is
 * missing, how big it is, and how it goes onto the one download queue.
 *
 * Nothing here talks to the network. Sizes of the image-search and memory
 * models come from the app's own registry (`expected_bytes`); a custom URL
 * in `models.yml` has no known size and is shown as such. The chat model's
 * sizes need a repo listing, which the setup screen asks for only after the
 * player clicks.
 */

import type { ChatModelBrowse, ChatModelOption, ModelRole, ModelRoleStatus } from '$lib/bridge';
import { queueModelDownload, queueRoleDownload } from '$lib/stores/downloadStore';

/**
 * The model family the sample stories are written against. A machine that
 * cannot hold any size of it gets the family's smaller sibling (the repo
 * listing returns it as `fallback`). `firstRun.test.ts` checks that every
 * sample story that names a model names this one.
 */
export const SETUP_CHAT_REPO = 'unsloth/gemma-4-26B-A4B-it-GGUF';

/** The roles offered beside the chat model, in download order (small first). */
export const SETUP_ROLES = ['text_embedding', 'clip'] as const;
export type SetupRole = (typeof SETUP_ROLES)[number];

export const ROLE_TITLES: Record<SetupRole, string> = {
  text_embedding: 'Memory search',
  clip: 'Image search',
};

export const ROLE_NOTES: Record<SetupRole, string> = {
  text_embedding: 'Lets characters find what was said earlier, beyond the last few lines.',
  clip: 'Finds the picture that fits a scene among a story\'s and a character\'s images.',
};

/** One missing role, ready to show. */
export interface NeededRole {
  role: SetupRole;
  title: string;
  /** The model's own name, so the player sees what is being downloaded. */
  model: string;
  note: string;
  /** Bytes still to download; null when a missing file has no known size. */
  bytes: number | null;
}

/** Same units as the Model Manager and the progress bar (1024-based). */
export function formatModelSize(bytes: number | null): string {
  if (bytes === null) return 'size unknown';
  if (bytes <= 0) return '0 MB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

/** Bytes a role still has to download: its missing files only. */
export function missingBytes(status: ModelRoleStatus): number | null {
  let total = 0;
  for (const file of status.files) {
    if (file.exists) continue;
    if (file.expected_bytes == null) return null;
    total += file.expected_bytes;
  }
  return total;
}

/** The setup roles that are not installed, in download order. */
export function neededRoles(statuses: ModelRoleStatus[], roles: readonly SetupRole[] = SETUP_ROLES): NeededRole[] {
  const needed: NeededRole[] = [];
  for (const role of roles) {
    const status = statuses.find((s) => s.role === (role as ModelRole));
    if (!status || status.installed) continue;
    needed.push({
      role,
      title: ROLE_TITLES[role],
      model: status.display_name,
      note: ROLE_NOTES[role],
      bytes: missingBytes(status),
    });
  }
  return needed;
}

/** Sum of known sizes, and whether any size is unknown. */
export function totalSize(sizes: (number | null)[]): { bytes: number; unknown: boolean } {
  let bytes = 0;
  let unknown = false;
  for (const size of sizes) {
    if (size === null) unknown = true;
    else bytes += size;
  }
  return { bytes, unknown };
}

export function formatTotal(sizes: (number | null)[]): string {
  const { bytes, unknown } = totalSize(sizes);
  if (unknown && bytes === 0) return 'size unknown';
  return unknown ? `${formatModelSize(bytes)} + unknown` : formatModelSize(bytes);
}

/** The listing to choose from: the smaller sibling when the repo itself has
 *  no size for this machine. */
export function setupLadder(browse: ChatModelBrowse): ChatModelBrowse {
  return browse.fallback ?? browse;
}

/** Sizes worth offering on the setup screen: they fit, or are already here. */
export function offeredOptions(ladder: ChatModelBrowse): ChatModelOption[] {
  return ladder.options.filter(
    (option) => option.installed || (option.fit.verdict !== 'wont_fit' && option.hidden_reason === null)
  );
}

/** The size the app recommends for this machine, if any. */
export function recommendedOption(ladder: ChatModelBrowse): ChatModelOption | null {
  return ladder.options.find((option) => option.recommended) ?? null;
}

/** Put the missing roles on the download queue. */
export function queueRoles(roles: NeededRole[]): void {
  for (const role of roles) {
    queueRoleDownload(role.role, role.title, role.bytes ?? 0);
  }
}

/**
 * Put the setup screen's choices on the queue: the small models first, so a
 * player who stops the long chat download still has them.
 */
export function queueSetup(
  roles: NeededRole[],
  chat: { ladder: ChatModelBrowse; option: ChatModelOption } | null
): void {
  queueRoles(roles);
  if (chat && !chat.option.installed) {
    queueModelDownload({
      repo: chat.ladder.repo,
      displayName: chat.ladder.display_name,
      option: chat.option,
      projector: chat.ladder.projector,
      draft: chat.ladder.draft,
      storyId: null,
      adoptAsDefault: true,
    });
  }
}
