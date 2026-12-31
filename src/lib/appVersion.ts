/**
 * The app version as people see it: two numbers, the second always with two
 * digits (0.90, 1.00, 1.01, 1.20), so versions sort the same for a reader and
 * for software. package.json, tauri.conf.json and Cargo.toml need three
 * numbers without leading zeros, so 1.01 is stored there as `1.1.0`.
 * `.github/workflows/release.yml` applies the same rule to the file names.
 */
export function publicVersion(stored: string): string {
  const match = /^(\d+)\.(\d+)\.\d+$/.exec(stored);
  return match ? `${match[1]}.${match[2].padStart(2, "0")}` : stored;
}
