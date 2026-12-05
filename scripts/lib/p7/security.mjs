/**
 * 安全清单探针（T7.6 + T7.8）。
 *
 * 覆盖：凭据零明文、ext 提权、路径穿越、XSS、依赖审计、多实例共享 DSH_HOME。
 * POSIX 600 / 大小写敏感 / install.sh 无法在本机（Windows）真机验证的，明确标 unverified。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { dshLayout } from '../dsh.mjs';
import { createApiToken, createChannel, createProject, createWikiPage, createWorker, extRequest, sendMessage } from './seed.mjs';
import { api, apiOk, startService, stopService } from './service.mjs';
import { listFiles, repoRoot, sha256File, tempDir, hostInfo, writeJson } from './util.mjs';
import { projectDb, projectAccounts } from './paths.mjs';

const SLUG = 'demo';

function fileContains(file, needle) {
  try {
    return fs.readFileSync(file).includes(needle);
  } catch {
    return false;
  }
}

function aclOf(file) {
  try {
    return execFileSync('icacls', [file], { encoding: 'utf8', windowsHide: true });
  } catch (error) {
    return `icacls 失败: ${String(error)}`;
  }
}

/** runtime.json 的权限信息（P7：Windows 上 mode 语义有限，以 ACL 为准并如实记录）。 */
function readRuntimeFileForSecurity(home) {
  const file = path.join(home, 'runtime.json');
  if (!fs.existsSync(file)) return null;
  return { file, mode: (fs.statSync(file).mode & 0o777).toString(8), acl: aclOf(file) };
}

/** 依赖审计：npm audit 需要 package-lock.json；pnpm 项目用 DSH 自带的 pnpm 跑 audit。 */
function dependencyAudit({ rawFile } = {}) {
  const attempts = [];
  // 1) npm audit（pnpm 项目没有 package-lock.json，通常 ENOLOCK；如实记录）
  try {
    const output = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--json'], {
      cwd: repoRoot,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 90_000,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    attempts.push({ tool: 'npm', ok: true, output: output.slice(0, 4_000) });
  } catch (error) {
    attempts.push({
      tool: 'npm',
      ok: false,
      code: error.status ?? null,
      stdout: (typeof error.stdout === 'string' ? error.stdout : '').slice(0, 2_000),
      stderr: (typeof error.stderr === 'string' ? error.stderr : String(error.message ?? error)).slice(0, 2_000),
    });
  }

  // 2) pnpm audit：优先 PATH，其次 DeepSeek Harness 自带的 pnpm（本机就是后者）。
  let pnpmAttempt;
  try {
    const output = execFileSync('pnpm', ['audit', '--json'], {
      cwd: repoRoot,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 90_000,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    pnpmAttempt = { tool: 'pnpm', ok: true, output };
  } catch (directError) {
    try {
      const layout = dshLayout();
      const output = execFileSync(process.execPath, [layout.pnpmCli, 'audit', '--json'], {
        cwd: repoRoot,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 120_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      pnpmAttempt = { tool: 'pnpm(DSH)', ok: true, output };
    } catch (error) {
      pnpmAttempt = {
        tool: 'pnpm(DSH)',
        ok: false,
        code: error.status ?? null,
        stderr: (typeof error.stderr === 'string' ? error.stderr : String(error.message ?? error)).slice(0, 2_000),
        directError: String(directError.message ?? directError).slice(0, 500),
      };
    }
  }
  attempts.push({ ...pnpmAttempt, output: pnpmAttempt.output?.slice(0, 4_000) });

  const vulnerabilityCounts = pnpmAttempt.ok ? parseAuditCounts(pnpmAttempt.output) : null;
  if (rawFile && pnpmAttempt.ok) {
    try {
      writeJson(rawFile, JSON.parse(pnpmAttempt.output));
    } catch {
      // 输出不是合法 JSON 时不落盘，避免伪造证据。
    }
  }

  const direct = ['packages/shared/package.json', 'packages/service/package.json', 'packages/plugin/package.json', 'package.json'].map(
    (file) => {
      const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8'));
      return {
        manifest: file,
        dependencies: manifest.dependencies ?? {},
        devDependencies: manifest.devDependencies ?? {},
        peerDependencies: manifest.peerDependencies ?? {},
      };
    },
  );
  const lockfile = path.join(repoRoot, 'pnpm-lock.yaml');
  return {
    attempts,
    vulnerabilityCounts,
    direct,
    lockfile: fs.existsSync(lockfile) ? { file: 'pnpm-lock.yaml', bytes: fs.statSync(lockfile).size } : null,
    packageLock: fs.existsSync(path.join(repoRoot, 'package-lock.json')),
    note: 'npm audit 对 pnpm 项目报 ENOLOCK；pnpm audit 用 DSH 自带 pnpm 执行，结果见 vulnerabilityCounts。',
  };
}

/** 解析 npm 风格 audit JSON（pnpm audit --json 同形）。 */
function parseAuditCounts(text) {
  try {
    const parsed = JSON.parse(text);
    const counts = parsed?.metadata?.vulnerabilities;
    if (counts) return { ...counts, advisories: Object.values(parsed.advisories ?? {}) };
    const advisories = Object.values(parsed.advisories ?? {});
    const counts2 = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
    for (const advisory of advisories) counts2[advisory.severity] = (counts2[advisory.severity] ?? 0) + 1;
    return { ...counts2, advisories };
  } catch {
    return null;
  }
}

async function crossProjectCheck(handle) {
  // 第二个项目 + 工人：ext token 只能看到自己项目的工人。
  await createProject(handle, { slug: 'other', name: 'Other' });
  const otherWorker = await createWorker(handle, { slug: 'other', name: 'OtherWorker' });
  return otherWorker;
}

export async function runSecurityAudit({ evidenceFile } = {}) {
  const startedAt = Date.now();
  const evidence = {
    format: 'iflow-p7-security',
    formatVersion: 1,
    host: hostInfo(),
    startedAt: new Date().toISOString(),
    checks: [],
    audit: null,
    ok: false,
  };
  const checks = evidence.checks;
  const add = (id, title, status, detail = {}) => {
    const normalized = status === true ? 'pass' : status === false ? 'fail' : status;
    checks.push({ id, title, status: normalized, detail });
    return normalized;
  };

  evidence.audit = dependencyAudit({
    rawFile: evidenceFile ? path.join(path.dirname(evidenceFile), 'dependency-audit.json') : undefined,
  });
  const counts = evidence.audit.vulnerabilityCounts;
  const highCritical = counts ? (counts.high ?? 0) + (counts.critical ?? 0) : null;
  add(
    'deps-1',
    '依赖漏洞审计（npm/pnpm audit）',
    counts === null ? 'unverified' : highCritical === 0 ? 'pass' : 'fail',
    {
      counts: counts ? { info: counts.info, low: counts.low, moderate: counts.moderate, high: counts.high, critical: counts.critical } : null,
      highCritical,
      advisories: counts?.advisories?.map((advisory) => ({
        severity: advisory.severity,
        module: advisory.module_name,
        vulnerable: advisory.vulnerable_versions,
        patched: advisory.patched_versions,
        title: advisory.title,
      })),
      npm: evidence.audit.attempts.find((item) => item.tool === 'npm') ?? null,
      pnpm: evidence.audit.attempts.find((item) => item.tool.startsWith('pnpm')) ?? null,
      note: counts === null ? '无法执行（离线/无可用包管理器）：如实记录，不记为通过。' : undefined,
    },
  );
  add('deps-2', '依赖清单与 lockfile 完整', evidence.audit.lockfile !== null ? 'pass' : 'fail', {
    lockfile: evidence.audit.lockfile,
    direct: evidence.audit.direct.map((item) => ({
      manifest: item.manifest,
      deps: Object.keys(item.dependencies ?? {}),
      devDeps: Object.keys(item.devDependencies ?? {}),
      peerDeps: Object.keys(item.peerDependencies ?? {}),
    })),
  });

  const homeA = tempDir('iflow-p7-sec-a-');
  const homeB = tempDir('iflow-p7-sec-b-');
  const sharedDsh = tempDir('iflow-p7-sec-dsh-');
  const sessionsDir = path.join(sharedDsh, 'sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  const logFile = path.join(sessionsDir, 'shared-session.jsonl');
  fs.writeFileSync(
    logFile,
    `${JSON.stringify({ seq: 1, type: 'user/message', time: Date.now(), data: { text: '共享会话日志' } })}\n` +
      `${JSON.stringify({ seq: 2, type: 'assistant/message', time: Date.now(), data: { usage: { inputTokens: 10, outputTokens: 5 } } })}\n`,
    'utf8',
  );
  const dshSnapshot = () => ({
    files: listFiles(sharedDsh),
    hash: sha256File(logFile),
  });
  const dshBefore = dshSnapshot();

  const password = '安全清单密码-不得到处出现-9f3c';
  let service;
  let second;
  try {
    service = await startService({
      home: homeA,
      env: { IFLOW_RATE_LIMIT: '100000', DSH_HOME: sharedDsh },
    });
    await createProject(service, { slug: SLUG, name: '安全清单', maxConcurrentWorkers: 8 });
    const worker = await createWorker(service, { name: 'Alice' });
    const channel = await createChannel(service, { name: 'general', createdBy: worker.id });
    await createMessage(service, channel.id, '<script>alert(1)</script><img src=x onerror=alert(2)>');
    await createWikiPage(service, {
      title: 'XSS 页面',
      bodyMd: '<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n![i](javascript:alert(2))',
    });
    await apiOk(service, 'POST', `/v1/projects/${SLUG}/accounts`, { name: 'sec', password });
    const readToken = await createApiToken(service, { name: 'sec-read', scopes: ['read'] });
    const writeToken = await createApiToken(service, { name: 'sec-write', scopes: ['read', 'write'] });
    const revokeToken = await createApiToken(service, { name: 'sec-revoke', scopes: ['read'] });
    const extRead = readToken.token;
    const extWrite = writeToken.token;
    const extRevoke = revokeToken.token;

    // ---------- 1. 凭据 ----------
    const rootPath = (await apiOk(service, 'GET', `/v1/projects/${SLUG}`)).json.rootPath;
    const accountsDir = projectAccounts(rootPath);
    const secretFiles = fs.readdirSync(accountsDir).filter((name) => name.endsWith('.secret'));
    const secretFile = path.join(accountsDir, secretFiles[0] ?? 'missing.secret');
    const acl = aclOf(secretFile);
    const user = process.env.USERNAME ?? process.env.USER ?? '';
    const aclOk = acl.includes(user) && !/Authenticated Users|Everyone|BUILTIN\\Users/iu.test(acl);
    add('cred-1', '账户密码文件 Windows ACL 仅当前用户', aclOk ? 'pass' : 'fail', {
      file: secretFile,
      acl: acl.trim(),
      mode: fs.existsSync(secretFile) ? (fs.statSync(secretFile).mode & 0o777).toString(8) : null,
      note: 'POSIX 600 由 fs.chmodSync(0o600) 写入；本机为 Windows，无法验证 POSIX 语义（见 unverified 项）。',
    });

    const accountList = (await apiOk(service, 'GET', `/v1/projects/${SLUG}/accounts`)).text;
    const diagnostics = (await apiOk(service, 'GET', `/v1/projects/${SLUG}/admin/diagnostics`)).text;
    add(
      'cred-2',
      '账户 API/诊断包不含密码正文与 secretRef',
      !accountList.includes(password) && !diagnostics.includes(password) && !accountList.includes('secretRef') && !diagnostics.includes(secretFile),
      { accountListHasPassword: accountList.includes(password), diagnosticsHasPassword: diagnostics.includes(password), diagnosticsHasSecretPath: diagnostics.includes(secretFile) },
    );

    const logLines = service
      .logs()
      .split(/\r?\n/u)
      .filter((line) => !line.startsWith('IFLOW_READY '))
      .join('\n');
    const runtime = readRuntimeFileForSecurity(homeA);
    add('cred-3', '服务日志不含密码/token 明文（握手行除外）', !logLines.includes(password) && !logLines.includes(extRead) && !logLines.includes(service.token), {
      hasPassword: logLines.includes(password),
      hasExtToken: logLines.includes(extRead),
      hasLocalToken: logLines.includes(service.token),
      readyLineIsSeparate: service.logs().includes('IFLOW_READY '),
      runtimeMode: runtime?.mode ?? null,
      runtimeAclHasOnlyUser: runtime ? !/Authenticated Users|Everyone|BUILTIN\\Users/iu.test(runtime.acl) : null,
      note: 'IFLOW_READY 是插件握手行（stdout，一次性 token），不是日志；日志里不出现 token。',
    });

    const dbFile = projectDb(rootPath);
    const dbHas = fileContains(dbFile, password) || fileContains(`${dbFile}-wal`, password);
    const plaintextTokenInDb = fileContains(dbFile, extRead) || fileContains(`${dbFile}-wal`, extRead);
    add('cred-4', '数据库不落密码/明文 token', !dbHas && !plaintextTokenInDb, { passwordInDb: dbHas, plaintextTokenInDb });

    const db = await import('./db.mjs');
    const conn = db.openDb(dbFile);
    let stored = null;
    try {
      stored = conn.prepare('SELECT name, prefix, hash, scopes_json FROM api_token ORDER BY created_at').all();
    } finally {
      conn.close();
    }
    const hashOk =
      stored.length === 3 &&
      stored.every((row) => /^[0-9a-f]{64}$/u.test(String(row.hash))) &&
      stored.every((row) => !String(row.hash).includes(extRead));
    add('cred-5', '对外 token 只存 sha256', hashOk, {
      rows: stored.map((row) => ({ name: row.name, prefix: row.prefix, hashLength: String(row.hash).length })),
    });

    // ---------- 2. 授权 / 提权 ----------
    const extInternal = await extRequest(service, extRead, '/v1/projects');
    const extInternal2 = await extRequest(service, extRead, `/v1/projects/${SLUG}`);
    add('authz-1', 'ext token 不能访问内部端点（403）', extInternal.status === 403 && extInternal2.status === 403, {
      statuses: [extInternal.status, extInternal2.status],
    });

    const extWriteAttempt = await extRequest(service, extRead, '/v1/ext/channels', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'forbidden' }),
    });
    add('authz-2', 'read scope 无误写权限（403）', extWriteAttempt.status === 403, { status: extWriteAttempt.status, body: extWriteAttempt.text.slice(0, 200) });

    const extWriteOk = await extRequest(service, extWrite, '/v1/ext/channels', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '含写 scope 可写' }),
    });
    add('authz-3', 'write scope 可写 ext 频道（正向对照）', extWriteOk.status === 201, { status: extWriteOk.status });

    await apiOk(service, 'POST', `/v1/projects/${SLUG}/admin/tokens/${revokeToken.id}/revoke`);
    const revoked = await extRequest(service, extRevoke, '/v1/ext/workers');
    add('authz-4', '吊销后的 ext token 401', revoked.status === 401, { status: revoked.status });

    const localOnExt = await api(service, 'GET', '/v1/ext/workers');
    add('authz-5', '本地 token 不能走 /v1/ext（403）', localOnExt.status === 403, { status: localOnExt.status });

    await crossProjectCheck(service);
    const extWorkers = await extRequest(service, extRead, '/v1/ext/workers');
    const workerNames = (extWorkers.json?.items ?? []).map((item) => item.name);
    add('authz-6', 'ext token 只看到自己项目的工人', extWorkers.status === 200 && workerNames.includes('Alice') && !workerNames.includes('OtherWorker'), {
      status: extWorkers.status,
      workerNames,
    });

    // ---------- 3. 路径穿越 ----------
    const badSlugs = ['../evil', '..%2Fevil', 'Demo', 'a', 'x/y'];
    const slugStatuses = [];
    for (const slug of badSlugs) {
      const response = await api(service, 'POST', '/v1/projects', { slug, name: 'bad' });
      slugStatuses.push({ slug, status: response.status });
    }
    add('path-1', '项目 slug 拒绝穿越/大写/过短（400）', slugStatuses.every((item) => item.status === 400), { slugStatuses });

    const traversalGets = [
      '/v1/projects/..%2F..%2Fetc',
      `/v1/projects/${SLUG}/channels/..%2F..%2F..%2Fetc/messages`,
      `/v1/projects/${SLUG}/wiki/pages/by-slug/..%2F..%2Fsecret`,
      '/ui/..%2F..%2Fetc%2Fpasswd',
    ];
    const traversalStatuses = [];
    for (const url of traversalGets) {
      const response = await api(service, 'GET', url);
      traversalStatuses.push({ url, status: response.status });
    }
    add('path-2', '路径穿越请求返回 404/400（不命中文件）', traversalStatuses.every((item) => item.status === 404 || item.status === 400), {
      traversalStatuses,
    });

    const queryToken = await fetch(`http://127.0.0.1:${service.port}/v1/projects?token=${encodeURIComponent(service.token)}`);
    add('path-3', '/v1/* 不接受 URL 查询 token（401）', queryToken.status === 401, { status: queryToken.status });

    // ---------- 4. XSS ----------
    const markdown = await import(pathToFileURL(path.join(repoRoot, 'packages', 'shared', 'dist', 'markdown.js')).href);
    const rendered = markdown.renderMarkdown(
      '<script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\n[x](javascript:alert(1))\n\n![i](javascript:alert(2))',
    );
    add(
      'xss-1',
      'Markdown 渲染转义脚本/事件属性/危险协议',
      !/<script/iu.test(rendered) &&
        !/<img[^>]*onerror/iu.test(rendered) &&
        !/(?:href|src)="javascript:/iu.test(rendered) &&
        rendered.includes('&lt;script&gt;'),
      { rendered: rendered.slice(0, 400), note: '原始 HTML 与事件属性被转义成文本；javascript: 链接被剥离为纯文本。' },
    );

    const uiResponse = await fetch(`http://127.0.0.1:${service.port}/ui?token=${encodeURIComponent(service.token)}`, {
      redirect: 'manual',
    });
    const uiFollow = await fetch(`http://127.0.0.1:${service.port}/ui`, {
      headers: { cookie: `iflow_token=${encodeURIComponent(service.token)}` },
    });
    const csp = uiFollow.headers.get('content-security-policy') ?? '';
    const uiHtml = await uiFollow.text();
    add('xss-2', '/ui 带 CSP、禁止被嵌入、不含用户内容', /script-src/iu.test(csp) && /frame-ancestors 'none'/iu.test(csp) && !uiHtml.includes('<script>alert(1)</script>'), {
      status: uiFollow.status,
      csp,
      redirectStatus: uiResponse.status,
      uiHtmlHasScriptPayload: uiHtml.includes('<script>alert(1)</script>'),
    });

    const apiContentType = (await api(service, 'GET', `/v1/projects/${SLUG}/channels/${channel.id}/messages?limit=5`)).headers['content-type'];
    add('xss-3', '消息接口以 JSON 返回（不拼 HTML）', String(apiContentType).includes('application/json'), { contentType: apiContentType });

    // ---------- 5. 多实例 / 共享 DSH_HOME ----------
    let sameHomeExit = null;
    let sameHomeError = '';
    try {
      second = await startService({ home: homeA, env: { IFLOW_RATE_LIMIT: '100000', DSH_HOME: sharedDsh } });
      sameHomeExit = 'started';
    } catch (error) {
      sameHomeError = String(error instanceof Error ? error.message : error);
      sameHomeExit = /exit=(\d+)/u.exec(sameHomeError)?.[1] ?? null;
    }
    add('multi-1', '同一 IFLOW_HOME 第二实例被拒绝（75）', sameHomeExit === '75', { exit: sameHomeExit });

    // 两个 home 共享同一 DSH_HOME：都登记指向同一会话日志的 worker_session，并发读日志。
    let serviceB = await startService({ home: homeB, env: { IFLOW_RATE_LIMIT: '100000', DSH_HOME: sharedDsh } });
    try {
      await createProject(serviceB, { slug: SLUG, name: '实例 B', maxConcurrentWorkers: 4 });
      const workerB = await createWorker(serviceB, { name: 'Bob' });
      for (const handle of [service, serviceB]) {
        const workerId = handle === service ? worker.id : workerB.id;
        await apiOk(handle, 'POST', `/v1/projects/${SLUG}/workers/${workerId}/sessions`, {
          sessionId: 'shared-session',
          cwd: rootPath,
          logRef: logFile,
        });
      }
      const readOne = (handle) =>
        api(handle, 'GET', `/v1/projects/${SLUG}/workers/${handle === service ? worker.id : workerB.id}/sessions/shared-session/log/raw?limit=10`);
      const results = await Promise.all(Array.from({ length: 20 }, (_value, index) => readOne(index % 2 === 0 ? service : serviceB)));
      const allOk = results.every((response) => response.status === 200);
      const sameContent = new Set(results.map((response) => JSON.stringify(response.json?.events?.length))).size === 1;
      const dshAfter = dshSnapshot();
      add('multi-2', '两实例共享 $DSH_HOME 并发读会话日志无异常', allOk && sameContent, {
        requests: results.length,
        statuses: [...new Set(results.map((response) => response.status))],
        eventCounts: results.map((response) => response.json?.events?.length),
      });
      add(
        'multi-3',
        '服务对 $DSH_HOME 只读（并发后文件清单/哈希不变）',
        JSON.stringify(dshBefore) === JSON.stringify(dshAfter) && dshAfter.files.length === 1,
        { before: dshBefore, after: dshAfter },
      );
    } finally {
      await stopService(serviceB);
    }

    // ---------- 6. POSIX / 无法验证项 ----------
    add('posix-1', 'POSIX 凭据 600 语义', 'unverified', {
      reason: '本机为 Windows；服务代码走 fs.chmodSync(0o600)，ACL 已按 Windows 语义验证；未在 POSIX 真机验证。',
    });
    add('posix-2', 'POSIX 大小写敏感路径', 'unverified', {
      reason: 'NTFS 大小写不敏感，无法真机验证；语义缓解：项目 slug 只允许小写字母/数字/连字符（path-1 已验证大写被拒）。',
    });
    add('posix-3', 'install.sh 在 POSIX 真机执行', 'unverified', {
      reason: '只按语义编写（node 探测 + install.mjs），本机无 POSIX 环境，未执行。',
    });

    const failed = checks.filter((item) => item.status === 'fail');
    evidence.ok = failed.length === 0;
    evidence.failed = failed.map((item) => item.id);
    evidence.unverified = checks.filter((item) => item.status === 'unverified').map((item) => item.id);
    evidence.completedAt = new Date().toISOString();
    evidence.durationMs = Date.now() - startedAt;
    if (evidenceFile) writeJson(evidenceFile, evidence);
    return evidence;
  } finally {
    if (second) await stopService(second).catch(() => undefined);
    if (service) await stopService(service).catch(() => undefined);
    for (const dir of [homeA, homeB, sharedDsh]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // 忽略清理失败。
      }
    }
  }
}

async function createMessage(handle, channelId, body) {
  return sendMessage(handle, { slug: SLUG, channelId, body });
}

export function printSecuritySummary(evidence) {
  process.stdout.write('\n安全清单:\n');
  for (const item of evidence.checks) {
    const icon = item.status === 'pass' ? '✓' : item.status === 'fail' ? '✗' : '⚠';
    process.stdout.write(`  ${icon} [${item.status}] ${item.id} ${item.title}\n`);
  }
  process.stdout.write(`\n依赖审计: ${evidence.audit.attempts.map((item) => `${item.tool}=${item.ok ? 'ok' : 'failed'}`).join(', ')}\n`);
  process.stdout.write(
    `\n${evidence.ok ? '✅' : '❌'} 安全探针${evidence.ok ? '全部通过' : '有失败项'}（unverified: ${evidence.unverified.join(', ') || '无'}）\n`,
  );
}
