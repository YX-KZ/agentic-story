// A file's path the way the user's OS writes it, and what that OS calls its
// file manager. For anything shown to or copied by the user: the webview's
// own address for a file (`http://asset.localhost/C%3A%5C…`) opens nowhere
// outside the app.

/**
 * The path with the OS's own separators. A media path is a folder plus a
 * folder-relative name, so on Windows it arrives mixed
 * (`C:\stories\x\media/a.png`). Elsewhere a backslash is a legal character in
 * a file name and the path is returned unchanged.
 */
export function nativePath(path: string): string {
  const windows = /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
  return windows ? path.replaceAll("/", "\\") : path;
}

/** Whether `path` is a full path on some OS (`C:\…`, `\\server\…`, `/home/…`),
 *  as opposed to a name relative to a folder. */
export function isAbsolutePath(path: string): boolean {
  return /^([A-Za-z]:[\\/]|\\\\|\/)/.test(path);
}

/** "Explorer", "Finder" or "file manager", for a "Show in …" label. */
export function fileManagerName(userAgent: string = globalThis.navigator?.userAgent ?? ""): string {
  if (/Windows/.test(userAgent)) return "Explorer";
  if (/Mac/.test(userAgent)) return "Finder";
  return "file manager";
}
