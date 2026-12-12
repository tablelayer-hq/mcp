import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

// Builds the show_answer view into one self-contained HTML file (script and CSS
// inlined, no outside requests), served by the server as ui://answer/view.html.

const root = new URL('..', import.meta.url);
const out = await build({
  entryPoints: [new URL('view/answer.ts', root).pathname.replace(/^\/([A-Za-z]:)/, '$1')],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  write: false,
});
const js = out.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script');
const css = readFileSync(new URL('view/answer.css', root), 'utf8');
const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script type="module">${js}</script></body></html>`;
mkdirSync(new URL('dist/', root), { recursive: true });
writeFileSync(new URL('dist/answer.html', root), html);
console.log(`dist/answer.html ${(html.length / 1024).toFixed(0)} KB`);
