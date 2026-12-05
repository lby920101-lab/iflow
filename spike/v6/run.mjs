/**
 * V6 验收：账户凭据文件「可留空」「最小权限」，并记录 Windows / POSIX 差异。
 *
 * 运行: node spike/v6/run.mjs
 * 结论用于 overall.md D5 与 P4 的账户实现：密码只做身份区分、可留空、明文落 600/ACL 文件。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '../../scripts/lib/repo.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-v6-'));
const accountsDir = path.join(home, 'projects', 'demo', 'accounts');
const results = [];
const evidence = { phase: 'V6', platform: process.platform, home, checks: [], platformNotes: [] };

function check(id, ok, detail) {
  results.push({ id, ok, detail });
  evidence.checks.push({ id, ok, detail });
  process.stdout.write(`${ok ? '✓' : '✗'} ${id}${detail ? ` — ${detail}` : ''}\n`);
}

function writeCredential(name, secret) {
  fs.mkdirSync(accountsDir, { recursive: true });
  const file = path.join(accountsDir, `${name}.secret`);
  // wx：不覆盖已有文件；mode 600 在 POSIX 上生效，Windows 只影响只读位。
  const fd = fs.openSync(file, 'wx', 0o600);
  fs.writeSync(fd, secret);
  fs.closeSync(fd);
  return file;
}

function modeOf(file) {
  return (fs.statSync(file).mode & 0o777).toString(8).padStart(3, '0');
}

function restrictWindowsAcl(file) {
  const user = process.env.USERNAME ?? '';
  execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`], { stdio: 'pipe' });
  return execFileSync('icacls', [file], { encoding: 'utf8' });
}

function main() {
  process.stdout.write(`\nV6 · 凭据文件\nplatform=${process.platform} home=${home}\n\n`);

  const blank = writeCredential('blank-password', '');
  const withSecret = writeCredential('with-password', 'p@ssw0rd-示例');
  check('V6.1-blank-allowed', fs.readFileSync(blank, 'utf8') === '', `空密码文件可创建（${fs.statSync(blank).size} bytes）`);
  check('V6.2-content-roundtrip', fs.readFileSync(withSecret, 'utf8') === 'p@ssw0rd-示例', '密码原样读写（UTF-8）');
  check('V6.3-exclusive-create', (() => {
    try {
      writeCredential('with-password', 'x');
      return false;
    } catch (error) {
      return error.code === 'EEXIST';
    }
  })(), '已存在时不覆盖（wx）');

  evidence.modes = { blank: modeOf(blank), secret: modeOf(withSecret) };

  if (process.platform === 'win32') {
    const acl = restrictWindowsAcl(withSecret);
    const user = process.env.USERNAME ?? '';
    const userLines = acl.split(/\r?\n/u).filter((line) => line.includes(user));
    const otherPrincipal = acl
      .split(/\r?\n/u)
      .filter((line) => line.includes(':') && !line.includes(user) && !line.includes('Successfully processed'));
    check('V6.4-windows-acl', userLines.length === 1 && otherPrincipal.length === 0, `icacls 只剩 ${user} 一条授权`);
    check(
      'V6.5-windows-mode-not-enforced',
      evidence.modes.secret !== '600',
      `Windows 上 chmod 600 不改变 ACL：实际模式 ${evidence.modes.secret}（POSIX 应为 600）`,
    );
    evidence.platformNotes.push({
      os: 'win32',
      finding: 'fs.openSync(..., 0o600) 在 Windows 只设置只读位；权限必须用 icacls /inheritance:r /grant:r "<user>:F" 收紧。',
      command: `icacls "<file>" /inheritance:r /grant:r "%USERNAME%:F"`,
    });
    evidence.aclSample = acl.trim();
  } else {
    check('V6.4-posix-mode', evidence.modes.secret === '600', `POSIX 模式 ${evidence.modes.secret}`);
    evidence.platformNotes.push({ os: 'posix', finding: 'fs.openSync(..., 0o600) 直接生效；无需 ACL。' });
  }

  // 日志/API 脱敏是 P4 的实现项：这里只确认凭据正文不会出现在文件名/目录名里。
  check(
    'V6.6-no-secret-in-path',
    !withSecret.includes('p@ssw0rd'),
    '凭据正文不进入路径（文件名只含账户名）',
  );

  fs.mkdirSync(path.join(repoRoot, 'doc', 'p0', 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'doc', 'p0', 'evidence', 'v6.json'), `${JSON.stringify(evidence, null, 2)}\n`);

  const failed = results.filter((item) => !item.ok);
  process.stdout.write(`\nV6 ${failed.length === 0 ? 'PASS' : `FAIL (${failed.map((item) => item.id).join(', ')})`}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main();
