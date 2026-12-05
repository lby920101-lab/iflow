// 最小 asar 读取器（P0 用；不参与构建）
// 头部：u32@0=4, u32@4=headerPickleSize, u32@8=jsonLen, JSON 从 offset 12 开始
// 数据区起点 baseOffset = 8 + headerPickleSize；表项 offset 相对 baseOffset
import fs from 'node:fs';

export function openAsar(path) {
  const fd = fs.openSync(path, 'r');
  const head = Buffer.alloc(12);
  fs.readSync(fd, head, 0, 12, 0);
  const size = head.readUInt32LE(4);
  const region = Buffer.alloc(size);
  fs.readSync(fd, region, 0, size, 8);
  let text = region.toString('utf8');
  text = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  const header = JSON.parse(text);
  const base = 8 + size;

  function lookup(relPath) {
    const parts = relPath.split('/').filter(Boolean);
    let node = header;
    for (const part of parts) {
      node = node.files?.[part];
      if (!node) return undefined;
    }
    return node;
  }

  function stat(relPath) {
    const node = lookup(relPath);
    if (!node) return undefined;
    if (node.files) return { type: 'dir' };
    return { type: 'file', size: node.size, offset: node.offset };
  }

  function read(relPath) {
    const node = lookup(relPath);
    if (!node || node.files) throw new Error(`不是文件: ${relPath}`);
    if (node.unpacked) throw new Error(`文件在 .asar.unpacked 中: ${relPath}`);
    const buf = Buffer.alloc(node.size);
    fs.readSync(fd, buf, 0, node.size, base + Number(node.offset));
    return buf;
  }

  function readJson(relPath) {
    return JSON.parse(read(relPath).toString('utf8'));
  }

  function list(relPath = '') {
    const node = lookup(relPath);
    if (!node) return [];
    if (!node.files) return [];
    return Object.entries(node.files).map(([name, v]) => ({
      name,
      type: v.files ? 'dir' : 'file',
      size: v.size,
    }));
  }

  return { header, lookup, stat, read, readJson, list, close: () => fs.closeSync(fd) };
}
