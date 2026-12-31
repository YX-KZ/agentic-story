/** Choosing and fetching the chat model: shared by the launcher and the Model Manager. */

import { getSettings, saveSettings, type DirEntry, type Settings } from '$lib/bridge';

/**
 * With one chat model installed there is nothing to ask before playing, so it
 * becomes the default. This also covers a first-launch download that was
 * resumed after a restart: the queue entry that said "make it the default" is
 * gone by then. A default that is already set is never replaced.
 *
 * Returns the saved settings, or null when nothing changed.
 */
export async function adoptOnlyChatModel(models: DirEntry[]): Promise<Settings | null> {
  if (models.length !== 1) return null;
  const settings = await getSettings();
  if (settings.llm.model_path) return null;
  settings.llm.model_path = models[0].name;
  await saveSettings(settings);
  return settings;
}

/** A pasted link: the repo, and the file when the link points at one. */
export interface PastedModelLink {
  repo: string;
  file: string | null;
}

/**
 * Read a pasted Hugging Face link: a repo page, a file page, a download link,
 * or a bare `org/repo`, with or without `https://`. Null for anything else.
 */
export function parseModelLink(input: string): PastedModelLink | null {
  const text = input.trim().replace(/[?#].*$/, '');
  const path = text.replace(/^(https?:\/\/)?(www\.)?(huggingface\.co|hf\.co)\//i, '');
  if (path.includes('://')) return null;
  const [org, name, action, , ...rest] = path.split('/').filter(Boolean);
  const valid = /^[\w.-]+$/;
  // A dot in the first part of an unrecognised link is another site's name.
  if (!org || !name || !valid.test(org) || !valid.test(name)) return null;
  if (path === text && org.includes('.')) return null;
  const isFile = (action === 'blob' || action === 'resolve') && /\.gguf$/i.test(rest.at(-1) ?? '');
  return { repo: `${org}/${name}`, file: isFile ? decodeURIComponent(rest.join('/')) : null };
}
