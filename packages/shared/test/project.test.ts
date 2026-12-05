import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_TIMEZONE,
  isValidTimeZone,
  ProjectCreateSchema,
  ProjectPatchSchema,
  ProjectSchema,
} from '../src/project.js';

const valid = {
  id: '6f9a4d3e-7c8b-4c1d-9e2f-0a1b2c3d4e5f',
  slug: 'demo-project',
  name: 'Demo Project',
  rootPath: 'C:/Users/x/.iflow/projects/demo-project',
  maxConcurrentWorkers: 4,
  timezone: 'Asia/Shanghai',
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

  it('accepts IANA timezones, defaults to Asia/Shanghai and rejects unknown zones', () => {
    expect(DEFAULT_PROJECT_TIMEZONE).toBe('Asia/Shanghai');
    expect(isValidTimeZone('Asia/Shanghai')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);

    expect(ProjectCreateSchema.parse({ slug: 'ok-slug', name: 'x' }).timezone).toBeUndefined();
    expect(ProjectCreateSchema.parse({ slug: 'ok-slug', name: 'x', timezone: 'Europe/Berlin' }).timezone).toBe(
      'Europe/Berlin',
    );
    expect(ProjectCreateSchema.safeParse({ slug: 'ok-slug', name: 'x', timezone: 'Mars/Olympus' }).success).toBe(false);
    expect(ProjectPatchSchema.safeParse({ timezone: 'Mars/Olympus' }).success).toBe(false);
    expect(ProjectPatchSchema.parse({ timezone: 'UTC' })).toEqual({ timezone: 'UTC' });

    const { timezone: _timezone, ...withoutTimezone } = valid;
    expect(ProjectSchema.safeParse(withoutTimezone).success).toBe(false);
  });
});
