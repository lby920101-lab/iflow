import { describe, expect, it } from 'vitest';
import { ProjectCreateSchema, ProjectPatchSchema, ProjectSchema } from '../src/project.js';

const valid = {
  id: '6f9a4d3e-7c8b-4c1d-9e2f-0a1b2c3d4e5f',
  slug: 'demo-project',
  name: 'Demo Project',
  rootPath: 'C:/Users/x/.iflow/projects/demo-project',
  maxConcurrentWorkers: 4,
  createdAt: '2026-12-05T00:00:00.000Z',
  archivedAt: null,
};

describe('project contract', () => {
  it('accepts a well-formed project', () => {
    expect(ProjectSchema.parse(valid)).toEqual(valid);
  });

  it('rejects invalid slugs and unknown fields', () => {
    expect(ProjectCreateSchema.safeParse({ slug: 'Bad Slug', name: 'x' }).success).toBe(false);
    expect(ProjectCreateSchema.safeParse({ slug: 'a', name: 'x' }).success).toBe(false);
    expect(ProjectCreateSchema.safeParse({ slug: 'ok-slug', name: 'x', extra: 1 }).success).toBe(false);
  });

  it('trims names and applies bounds', () => {
    const parsed = ProjectCreateSchema.parse({ slug: 'ok-slug', name: '  name  ' });
    expect(parsed.name).toBe('name');
    expect(ProjectCreateSchema.safeParse({ slug: 'ok-slug', name: 'x', maxConcurrentWorkers: 0 }).success).toBe(false);
    expect(ProjectCreateSchema.safeParse({ slug: 'ok-slug', name: 'x', maxConcurrentWorkers: 33 }).success).toBe(false);
  });

  it('keeps patches strict and optional', () => {
    expect(ProjectPatchSchema.parse({})).toEqual({});
    expect(ProjectPatchSchema.safeParse({ archived: 'yes' }).success).toBe(false);
    expect(ProjectPatchSchema.safeParse({ name: 'x', slug: 'nope' }).success).toBe(false);
  });
});
