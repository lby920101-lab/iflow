// 提取 asar 内某个目录树的全部文件（P0 只读工具；unpacked 文件从 .asar.unpacked 复制）
// 用法: node spike/lib/extract-tree.mjs <asar内目录> <目标目录>
import fs from 'node:fs';
import path from 'node:path';
import { openAsar } from './asar.mjs';

const asarPath = 'D:/dsh/resources/app.asar';
const unpackedRoot = 'D:/dsh/resources/app.asar.unpacked';
const [sub, outDir] = process.argv.slice(2);
if (!sub || !outDir) throw new Error('usage: node spike/lib/extract-tree.mjs <asar-dir> <out-dir>');
const a = openAsar(asarPath);
let count = 0;
let bytes = 0;
let unpackedCount = 0;
function walk(rel, out) {
  const node = a.lookup(rel);
  if (!node) throw new Error(`不存在: ${rel}`);
  if (node.files) {
    fs.mkdirSync(out, { recursive: true });
    for (const name of Object.keys(node.files)) walk(`${rel}/${name}`, path.join(out, name));
  } else {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (node.unpacked) {
      fs.copyFileSync(path.join(unpackedRoot, rel), out);
      unpackedCount += 1;
    } else {
      fs.writeFileSync(out, a.read(rel));
    }
    count += 1;
    bytes += node.size;
  }
}
walk(sub, path.join(outDir, path.basename(sub)));
a.close();
console.log(JSON.stringify({ extracted: count, unpacked: unpackedCount, bytes }));
