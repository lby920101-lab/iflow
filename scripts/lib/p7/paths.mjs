/**
 * 项目目录约定（P8）：脚本侧与 `packages/shared` 的常量保持一致。
 *
 * - `<rootPath>/.iflow/data/iflow.db`：项目库；
 * - `<rootPath>/.iflow/workspaces/<workerId>`：工人工作区；
 * - `<rootPath>/.iflow/accounts`：账户凭据；
 * - `<rootPath>/.iflow/project.json`：项目清单。
 */
import path from 'node:path';

export function projectDir(rootPath) {
  return path.join(rootPath, '.iflow');
}

export function projectDb(rootPath) {
  return path.join(rootPath, '.iflow', 'data', 'iflow.db');
}

export function projectWorkspaces(rootPath) {
  return path.join(rootPath, '.iflow', 'workspaces');
}

export function projectAccounts(rootPath) {
  return path.join(rootPath, '.iflow', 'accounts');
}

export function projectManifest(rootPath) {
  return path.join(rootPath, '.iflow', 'project.json');
}

export function homeProjectRoot(home, slug) {
  return path.join(home, 'projects', slug);
}

export function projectDbOfHome(home, slug) {
  return projectDb(homeProjectRoot(home, slug));
}
