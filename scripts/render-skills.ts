import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadBrand } from '@ctx/brand';

// Renders skills/*/SKILL.md templates with the brand manifest into dist/skills
// (run at release; the templates never contain the product name).
const brand = loadBrand();
const root = resolve(new URL('..', import.meta.url).pathname);
for (const dir of readdirSync(join(root, 'skills'))) {
  const text = readFileSync(join(root, 'skills', dir, 'SKILL.md'), 'utf8').replaceAll('{{cli}}', brand.cli).replaceAll('{{productName}}', brand.productName);
  const out = join(root, 'dist', 'skills', `${brand.cli}-${dir}`);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'SKILL.md'), text);
  console.log(`${out}/SKILL.md`);
}
