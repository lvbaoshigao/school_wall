'use strict';

// Offline only: npm --prefix server run optimize:wallpapers.
// Keep originals unchanged; the server falls back to them if this optional
// manifest or any content-addressed derivative is missing or out of date.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const LOCAL_IMAGE = /\.(jpe?g|png|gif|webp|bmp)$/i;
const GENERATED_IMAGE = /^local-[a-f0-9]{64}\.webp$/;
const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const transform = { version: 1, format: 'webp', bounds: 1920, quality: 82 };

async function replaceFile(file, bytes) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o644 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function readManifest(file) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 256 * 1024) return null;
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    return manifest?.version === 1 && manifest.images && typeof manifest.images === 'object' ? manifest : null;
  } catch { return null; }
}

async function optimizeWallpapers({ localDir = path.resolve(__dirname, '../../rele'), log = console.log } = {}) {
  localDir = path.resolve(localDir);
  const directory = path.join(localDir, 'optimized');
  await fs.mkdir(directory, { recursive: true });
  if (!(await fs.lstat(directory)).isDirectory()) throw new Error('optimized must be a real directory');
  const manifestPath = path.join(directory, 'manifest.json');
  const previous = await readManifest(manifestPath);
  const sources = (await fs.readdir(localDir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && !entry.name.startsWith('.') && !/[\\\u0000-\u001f]/.test(entry.name) && LOCAL_IMAGE.test(entry.name))
    .map(entry => entry.name).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const images = {};
  // Sequential encoding bounds native memory/CPU and never burdens HTTP requests.
  for (const source of sources) {
    const sourcePath = path.join(localDir, source);
    const stat = await fs.lstat(sourcePath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SOURCE_BYTES) throw new Error('Invalid source: ' + source);
    const bytes = await fs.readFile(sourcePath);
    const metadata = await sharp(bytes, { limitInputPixels: 40 * 1000 * 1000 }).metadata();
    if (metadata.pages > 1) { log(source + ': animated original retained'); continue; }
    const { data, info } = await sharp(bytes, { limitInputPixels: 40 * 1000 * 1000 })
      .rotate().resize({ width: transform.bounds, height: transform.bounds, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: transform.quality }).toBuffer({ resolveWithObject: true });
    const file = 'local-' + sha256(data) + '.webp';
    const outputPath = path.join(directory, file);
    let current;
    try { if ((await fs.lstat(outputPath)).isFile()) current = await fs.readFile(outputPath); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!current || sha256(current) !== sha256(data)) await replaceFile(outputPath, data);
    images[source] = { source_sha256: sha256(bytes), file, bytes: info.size, width: info.width, height: info.height };
    log(source + ': ' + bytes.length + ' -> ' + info.size + ' bytes (' + info.width + 'x' + info.height + ')');
  }
  const manifest = { version: 1, transform, images };
  const serialized = JSON.stringify(manifest, null, 2) + '\n';
  if (Buffer.byteLength(serialized) > 256 * 1024) throw new Error('Wallpaper manifest is too large');
  await replaceFile(manifestPath, serialized);

  // Preserve the previous generation for in-flight clients. Delete only our
  // regular content-addressed WebP files; leave originals and other files alone.
  const retained = new Set([...Object.values(previous?.images || {}), ...Object.values(images)]
    .map(image => image?.file).filter(file => typeof file === 'string' && GENERATED_IMAGE.test(file)));
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !GENERATED_IMAGE.test(entry.name) || retained.has(entry.name)) continue;
    const target = path.resolve(directory, entry.name);
    if (path.dirname(target) !== directory) throw new Error('Invalid derivative cleanup path');
    await fs.unlink(target);
  }
  return manifest;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 2 && args[0] === '--dir')) {
    console.error('Usage: node scripts/optimize-wallpapers.js [--dir /absolute/rele]');
    process.exitCode = 1;
  } else {
    optimizeWallpapers(args.length ? { localDir: args[1] } : {}).catch(error => {
      console.error('[Wallpapers] ' + error.message);
      process.exitCode = 1;
    });
  }
}

module.exports = { optimizeWallpapers };
