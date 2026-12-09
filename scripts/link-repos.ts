import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

// Links the collector repository under .repos/ (gitignored) for the brand package,
// until it is published. Defaults derive from this folder's name (<base>-mcp →
// <base>-collector); COLLECTOR_REPO overrides. The SDK and CLI are workspaces here.

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const parent = dirname(root);
const base = basename(root).replace(/-mcp$/, '');
const targets: Record<string, string> = {
  collector: process.env['COLLECTOR_REPO'] ?? resolve(parent, `${base}-collector`),
};
mkdirSync(resolve(root, '.repos'), { recursive: true });
rmSync(resolve(root, '.repos', 'platform'), { force: true });
for (const [link, target] of Object.entries(targets)) {
  const path = resolve(root, '.repos', link);
  rmSync(path, { force: true });
  if (!existsSync(target)) {
    console.warn(`skip ${link}: ${target} does not exist`);
    continue;
  }
  symlinkSync(target, path);
  console.log(`.repos/${link} -> ${target}`);
}
