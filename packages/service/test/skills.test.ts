import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Project, SkillDetail, SkillList, Worker, WorkerTemplate } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const dirs: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function start(): Promise<{ service: StartedService; dshHome: string }> {
  const dshHome = tempDir('iflow-skills-dsh-');
  const service = await startService({
    home: tempDir('iflow-skills-home-'),
    dshHome,
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000, maxAttempts: 3, longPollMaxMs: 1_000 },
    tick: { intervalMs: 60_000 },
  });
  running.push(service);
  return { service, dshHome };
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

async function createProject(service: StartedService, slug = 'demo'): Promise<Project> {
  const response = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug, timezone: 'Asia/Shanghai' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Project;
}

function writeGlobalSkill(dshHome: string, name: string, description = 'global skill'): void {
  const dir = path.join(dshHome, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# Global\n`,
    'utf8',
  );
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('project skill library (P18)', () => {
  it('lists global skills read-only and CRUDs project skills under .dsh/skills', async () => {
    const { service, dshHome } = await start();
    const project = await createProject(service);
    writeGlobalSkill(dshHome, 'global-demo');

    const initial = (await (await api(service, '/v1/projects/demo/skills')).json()) as SkillList;
    expect(initial.items).toEqual([
      {
        name: 'global-demo',
        description: 'global skill',
        whenToUse: null,
        source: 'global',
        editable: false,
      },
    ]);
    expect(initial.roots.project).toBe(path.join(project.rootPath, '.dsh', 'skills'));
    expect(initial.roots.global).toBe(path.join(dshHome, 'skills'));

    const createdResponse = await api(service, '/v1/projects/demo/skills', {
      method: 'POST',
      body: JSON.stringify({
        name: 'code-review',
        description: 'Review code changes',
        whenToUse: 'When the task asks for a review',
        instructions: '# Code review\n\n- Check tests.',
      }),
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as SkillDetail;
    expect(created).toMatchObject({
      name: 'code-review',
      description: 'Review code changes',
      whenToUse: 'When the task asks for a review',
      source: 'project',
      editable: true,
      instructions: '# Code review\n\n- Check tests.',
    });
    const file = path.join(project.rootPath, '.dsh', 'skills', 'code-review', 'SKILL.md');
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toContain('name: code-review');

    // 重名项目技能 / 重名全局技能都不能被隐式覆盖。
    expect((await api(service, '/v1/projects/demo/skills', { method: 'POST', body: JSON.stringify({ name: 'code-review', description: 'x', instructions: 'x' }) })).status).toBe(409);
    expect((await api(service, '/v1/projects/demo/skills', { method: 'POST', body: JSON.stringify({ name: 'global-demo', description: 'x', instructions: 'x' }) })).status).toBe(409);

    const patchedResponse = await api(service, '/v1/projects/demo/skills/code-review', {
      method: 'PATCH',
      body: JSON.stringify({ description: 'Review code and tests', instructions: '# Updated' }),
    });
    expect(patchedResponse.status).toBe(200);
    const patched = (await patchedResponse.json()) as SkillDetail;
    expect(patched.description).toBe('Review code and tests');
    expect(patched.instructions).toBe('# Updated');
    expect(patched.whenToUse).toBe('When the task asks for a review');
    expect(fs.readFileSync(file, 'utf8')).toContain('description: "Review code and tests"');

    const listed = (await (await api(service, '/v1/projects/demo/skills')).json()) as SkillList;
    expect(listed.items.find((item) => item.name === 'code-review')).toMatchObject({ source: 'project', editable: true });
    expect(listed.items.find((item) => item.name === 'global-demo')).toMatchObject({ source: 'global', editable: false });

    // 全局技能只读：更新/删除都返回 403，不能碰 dshHome。
    expect((await api(service, '/v1/projects/demo/skills/global-demo', { method: 'PATCH', body: JSON.stringify({ description: 'x' }) })).status).toBe(403);
    expect((await api(service, '/v1/projects/demo/skills/global-demo', { method: 'DELETE' })).status).toBe(403);

    expect((await api(service, '/v1/projects/demo/skills/code-review', { method: 'DELETE' })).status).toBe(200);
    expect(fs.existsSync(path.join(project.rootPath, '.dsh', 'skills', 'code-review'))).toBe(false);
    expect((await api(service, '/v1/projects/demo/skills/code-review')).status).toBe(404);
  });

  it('validates skill names and keeps project skills isolated', async () => {
    const { service } = await start();
    await createProject(service, 'alpha');
    await createProject(service, 'beta');

    expect((await api(service, '/v1/projects/alpha/skills', { method: 'POST', body: JSON.stringify({ name: 'Bad Name', description: 'x', instructions: 'x' }) })).status).toBe(400);
    expect((await api(service, '/v1/projects/alpha/skills', { method: 'POST', body: JSON.stringify({ name: '../escape', description: 'x', instructions: 'x' }) })).status).toBe(400);
    expect((await api(service, '/v1/projects/alpha/skills', { method: 'POST', body: JSON.stringify({ name: 'alpha-only', description: 'x', instructions: 'x' }) })).status).toBe(201);

    const beta = (await (await api(service, '/v1/projects/beta/skills')).json()) as SkillList;
    expect(beta.items.map((item) => item.name)).not.toContain('alpha-only');
    expect((await api(service, '/v1/projects/beta/skills/alpha-only')).status).toBe(404);
  });
});

describe('template/worker skill inheritance and sync (P18)', () => {
  it('dedupes template skills, inherits them on worker creation, and patches workers', async () => {
    const { service } = await start();
    await createProject(service);

    const templateResponse = await api(service, '/v1/projects/demo/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: 'reviewer',
        persona: 'Review every change.',
        skills: ['code-review', 'iflow-collab', 'code-review'],
        tools: { permissions: { manageHandoffs: true } },
        roleplay: { enabled: true, style: '严谨的评审员' },
      }),
    });
    expect(templateResponse.status).toBe(201);
    const template = (await templateResponse.json()) as WorkerTemplate;
    expect(template.skills).toEqual(['code-review', 'iflow-collab']);
    expect(template.roleplay).toEqual({ enabled: true, style: '严谨的评审员' });

    const workerResponse = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'Reviewer', templateId: template.id }),
    });
    expect(workerResponse.status).toBe(201);
    const worker = (await workerResponse.json()) as Worker;
    expect(worker.skills).toEqual(['code-review', 'iflow-collab']);

    const patchedState = await api(service, `/v1/projects/demo/workers/${worker.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ skills: ['iflow-board'] }),
    });
    expect(patchedState.status).toBe(200);
    expect(((await patchedState.json()) as Worker).skills).toEqual(['iflow-board']);
    expect(((await (await api(service, `/v1/projects/demo/workers/${worker.id}/overview`)).json()) as {
      skills: { selected: string[] };
    }).skills.selected).toEqual(['iflow-board']);

    expect((await api(service, '/v1/projects/demo/templates', {
      method: 'POST',
      body: JSON.stringify({ name: 'bad', skills: ['Not-Kebab'] }),
    })).status).toBe(400);
  });

  it('syncs project skills into worker workspaces and removes stale copies without deleting worker-local skills', async () => {
    const { service } = await start();
    const project = await createProject(service);

    const existingResponse = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'Existing' }),
    });
    expect(existingResponse.status).toBe(201);
    const existing = (await existingResponse.json()) as Worker;
    const localSkill = path.join(existing.workspacePath, '.dsh', 'skills', 'worker-local');
    fs.mkdirSync(localSkill, { recursive: true });
    fs.writeFileSync(path.join(localSkill, 'SKILL.md'), '---\nname: worker-local\ndescription: local\n---\n', 'utf8');

    expect((await api(service, '/v1/projects/demo/skills', {
      method: 'POST',
      body: JSON.stringify({ name: 'ops-runbook', description: 'Ops runbook', instructions: '# Runbook' }),
    })).status).toBe(201);

    const syncedFile = path.join(existing.workspacePath, '.dsh', 'skills', 'ops-runbook', 'SKILL.md');
    expect(fs.existsSync(syncedFile)).toBe(true);
    expect(fs.readFileSync(syncedFile, 'utf8')).toContain('description: "Ops runbook"');

    const lateResponse = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'Late' }),
    });
    expect(lateResponse.status).toBe(201);
    const late = (await lateResponse.json()) as Worker;
    expect(fs.existsSync(path.join(late.workspacePath, '.dsh', 'skills', 'ops-runbook', 'SKILL.md'))).toBe(true);

    // 项目根里的技能被删除后，工人工作区的同步副本也清理；工人自己放的技能保留。
    expect((await api(service, '/v1/projects/demo/skills/ops-runbook', { method: 'DELETE' })).status).toBe(200);
    expect(fs.existsSync(path.join(existing.workspacePath, '.dsh', 'skills', 'ops-runbook'))).toBe(false);
    expect(fs.existsSync(path.join(late.workspacePath, '.dsh', 'skills', 'ops-runbook'))).toBe(false);
    expect(fs.existsSync(path.join(localSkill, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(project.rootPath, '.dsh', 'skills', 'ops-runbook'))).toBe(false);
  });
});
