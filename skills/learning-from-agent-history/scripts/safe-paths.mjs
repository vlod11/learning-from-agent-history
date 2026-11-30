// Path guard for every file the scripts open. Reads stay below a known root (an agent's config folder, the project
// folder) or touch exactly one export file the person named; anything that could reach elsewhere is refused.
import { statSync, existsSync } from "node:fs";
import { resolve, relative, isAbsolute, sep, basename, extname } from "node:path";

// Letters in any script (Czech, Cyrillic, ...), digits, combining marks, spaces, and . _ ( ) + -
// No separators are allowed, so after refusing ".." a segment cannot climb out of its folder ("." is harmless).
const PLAIN_NAME = /^[\p{L}\p{N}\p{M} ._()+-]+$/u;
const isPlainName = (name) => name !== ".." && name === name.trim() && PLAIN_NAME.test(name);

/** `base` joined with `parts`; throws if a segment is not a plain name or the result would leave `base`. */
export function pathUnder(base, ...parts) {
  const root = resolve(base);
  const segments = [];
  for (const part of parts) segments.push(...String(part).split(/[\\/]+/).filter((piece) => piece !== ""));
  const refused = segments.find((segment) => !isPlainName(segment));
  if (refused !== undefined) throw new Error(`Refusing path segment: ${refused}`);
  const full = resolve(root, ...segments);
  const fromRoot = relative(root, full);
  const escapes = fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot);
  if (escapes) throw new Error(`Refusing path outside ${root}`);
  return full;
}

// Export types count-history accepts. Keys, databases and archives are never opened.
const IMPORTABLE = new Set([".json", ".md", ".txt"]);

/** Validates the export file the person pointed at and returns its absolute path. */
export function checkImportFile(file) {
  const absolute = resolve(`${file}`);
  const fileName = basename(absolute);
  const extension = extname(fileName).toLowerCase();
  if (!isPlainName(fileName)) throw new Error(`Rename the export to a plain name (letters, digits, spaces, dots, dashes): ${fileName}`);
  if (!IMPORTABLE.has(extension)) throw new Error(`Unsupported import type ${extension || "(none)"}: pass conversations.json, or a .md or .txt file`);
  const isRegularFile = existsSync(absolute) && statSync(absolute).isFile();
  if (!isRegularFile) throw new Error(`Import file not found or not a regular file: ${file}`);
  return absolute;
}
