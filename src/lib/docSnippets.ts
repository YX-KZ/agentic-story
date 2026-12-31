/**
 * Snippet extraction for the authoring-kit recipes.
 *
 * Recipe fixtures mark regions with comment lines:
 *
 *     // snippet: region_name
 *     ...ink code...
 *     // end-snippet
 *
 * Recipe Markdown declares injection anchors:
 *
 *     <!-- snippet: recipe_capture_name#ask_name -->
 *     ```ink
 *     (injected by docs:generate — do not edit)
 *     ```
 *
 * `docs:generate` rewrites the fenced block under each anchor with the
 * region's current code; the freshness test re-injects in memory and diffs,
 * so a fixture edit without regeneration fails `pnpm test`.
 */

const REGION_START = /^\s*\/\/\s*snippet:\s*(\S+)\s*$/;
const REGION_END = /^\s*\/\/\s*end-snippet\s*$/;
const ANCHOR = /^<!--\s*snippet:\s*([\w-]+)#(\S+)\s*-->\s*$/;

/** Parse `// snippet:` regions out of a fixture source. */
export function extractSnippets(source: string): Map<string, string> {
  const regions = new Map<string, string>();
  let current: string | null = null;
  let lines: string[] = [];
  for (const line of source.split("\n")) {
    const start = line.match(REGION_START);
    if (start) {
      if (current !== null) {
        throw new Error(`snippet "${current}" not closed before "${start[1]}" opens`);
      }
      current = start[1];
      lines = [];
      continue;
    }
    if (REGION_END.test(line)) {
      if (current === null) throw new Error("end-snippet without an open snippet");
      regions.set(current, lines.join("\n").trim());
      current = null;
      continue;
    }
    if (current !== null) lines.push(line);
  }
  if (current !== null) throw new Error(`snippet "${current}" never closed`);
  return regions;
}

/**
 * Rewrite each anchor's following fenced code block with the resolved region.
 * `resolve(fixture, region)` returns the code (throws for unknown refs).
 * Returns the updated markdown and the list of refs used.
 */
export function injectSnippets(
  markdown: string,
  resolve: (fixture: string, region: string) => string,
): { content: string; refs: Array<{ fixture: string; region: string }> } {
  const out: string[] = [];
  const refs: Array<{ fixture: string; region: string }> = [];
  const lines = markdown.split("\n");
  let i = 0;
  while (i < lines.length) {
    const anchor = lines[i].match(ANCHOR);
    out.push(lines[i]);
    if (!anchor) {
      i++;
      continue;
    }
    const [, fixture, region] = anchor;
    refs.push({ fixture, region });
    // The anchor must be immediately followed by a fenced block (allow one
    // blank line); replace its body with the resolved snippet.
    let j = i + 1;
    if (j < lines.length && lines[j].trim() === "") {
      out.push(lines[j]);
      j++;
    }
    if (j >= lines.length || !lines[j].startsWith("```")) {
      throw new Error(`anchor ${fixture}#${region} is not followed by a fenced code block`);
    }
    const fence = lines[j];
    let k = j + 1;
    while (k < lines.length && lines[k].trim() !== "```") k++;
    if (k >= lines.length) throw new Error(`unclosed fence after anchor ${fixture}#${region}`);
    out.push(fence);
    out.push(resolve(fixture, region));
    out.push("```");
    i = k + 1;
  }
  return { content: out.join("\n"), refs };
}
