// 从 app.asar 提取子路径到磁盘（P0 只读工具，不参与构建）
// 用法: node spike/lib/extract.mjs <asar内相对路径> <目标目录>
import fs from 'node:fs';
import path from 'node:path';
import { openAsar } from './asar.mjs';

const [asarPath = 'D:/dsh/resources/app.asar', ...rest] = process.argv.slice(2);
const [sub = '', outDir = '.'] = rest;
const a = openAsar(asarPath);

function walk(rel, out) {
  const node = a.lookup(rel);
  if (!node) throw new Error(`不存在: ${rel}`);
  if (node.files) {
    fs.mkdirSync(out, { recursive: true });
    for (const name of Object.keys(node.files)) walk(`${rel}/${name}`, path.join(out, name));
  } else {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, a.read(rel));
  }
}

walk(sub, path.join(outDir, path.basename(sub)));
a.close();
console.log('extracted', sub, '->', path.join(outDir, path.basename(sub)));
