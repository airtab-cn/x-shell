import { build } from 'esbuild';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const outdir = resolve('dist/ui');
const locales = 'src/renderer/locales';
const result = await build({
  entryPoints: { renderer: 'src/renderer/index.tsx' },
  outdir,
  write: false,
  bundle: true,
  splitting: true,
  format: 'esm',
  chunkNames: 'chunks/[name]-[hash]',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  target: ['safari16.4', 'chrome130'],
});
const assets = [
  ...result.outputFiles,
  { path: join(outdir, 'index.html'), contents: await readFile('src/renderer/index.html') },
  { path: join(outdir, 'logo.png'), contents: await readFile('src-tauri/icons/128x128.png') },
  ...await Promise.all((await readdir(locales)).filter(file => file.endsWith('.json')).map(async file => ({
    path: join(outdir, 'locales', file), contents: await readFile(join(locales, file)),
  }))),
];

await Promise.all(assets.map(async ({ path, contents }) => {
  const existing = await readFile(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing?.equals(contents)) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}));

const chunks = join(outdir, 'chunks');
const paths = new Set(assets.map(asset => asset.path));
for (const file of await readdir(chunks)) {
  const path = join(chunks, file);
  if (/^[\w-]+-[A-Z\d]{8}\.js$/.test(file) && !paths.has(path)) await unlink(path);
}
