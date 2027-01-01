import {copyFile, lstat, mkdir, readFile, readdir, stat, unlink} from 'node:fs/promises';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = resolve(root, 'dist');
const manifest = JSON.parse(await readFile(join(root, 'release-assets.json'), 'utf8'));
const extras = ['sw.js', 'release-assets.json', '_headers', '_redirects', '.nojekyll'];
const files = new Set([...manifest.assets.map(item => item.url.slice(2)), ...extras]);
const expectedSizes = new Map(manifest.assets.map(item => [item.url.slice(2),item.bytes]));
const limit = 30_000_000;
let bytes = 0, largest = 0;
for (const file of files) {
    if (!resolve(dist, file).startsWith(dist + sep)) throw Error(`无效发布路径 ${file}`);
    const {size} = await stat(join(root, file));
    if (expectedSizes.has(file) && size !== expectedSizes.get(file)) throw Error('清单生成后文件已改变，请重建：'+file);
    bytes += size;
    largest = Math.max(largest, size);
}
if (bytes > limit || largest > 25 * 1024 * 1024) throw Error(`发布大小超限 ${bytes} / ${largest}`);

// dist is generated. Never traverse a link or copy an entire development directory.
await mkdir(dist, {recursive:true});
if ((await lstat(dist)).isSymbolicLink()) throw Error('dist 不能是链接');
async function prune(dir) {
    for (const item of await readdir(dir, {withFileTypes:true})) {
        const file = join(dir, item.name);
        if (item.isSymbolicLink()) throw Error(`发布目录含链接 ${file}`);
        if (item.isDirectory()) await prune(file);
        else if (!files.has(relative(dist, file).split(sep).join('/'))) await unlink(file);
    }
}
await prune(dist);
for (const file of files) {
    const dest = join(dist, file);
    await mkdir(dirname(dest), {recursive:true});
    await copyFile(join(root, file), dest);
}
console.log(JSON.stringify({version:manifest.version, files:files.size, bytes, largest, remaining:limit-bytes}));
