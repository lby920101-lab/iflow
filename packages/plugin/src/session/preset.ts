import type { HostAgent, HostAgentContext, HostAgentPresetsService } from '../host.js';

/** 会话组装失败（preset 缺失/挂载失败）；错误信息面向日志与 UI。 */
export class SessionSetupError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SessionSetupError';
  }
}

export type AgentSetup = (agentCtx: HostAgentContext, agent: HostAgent) => void | Promise<void>;

function resolvePresets(agentCtx: HostAgentContext): HostAgentPresetsService {
  const service = agentCtx.get?.('agentPresets') as HostAgentPresetsService | undefined;
  if (!service || typeof service.mount !== 'function') {
    throw new SessionSetupError('宿主未提供 agentPresets 服务，无法挂载工人 preset（ADR-1 §7.3）');
  }
  return service;
}

/**
 * 生成 `ctx.agents.create/resume` 的 `setup`（T2.10）：
 * preset 负责工具集/系统提示词，必须在 setup 里 mount（create 无 preset 参数）；
 * 冷恢复同样走这个 setup，确保 resume 后重新挂载。
 *
 * `extraSetup` 给 T2.4 的工具策略/权限位留挂载点：preset 挂完后再执行。
 */
export function createPresetSetup(presetId: string, extraSetup?: AgentSetup): AgentSetup {
  const id = presetId.trim();
  if (id.length === 0) throw new SessionSetupError('工人 presetId 不能为空');
  return async (agentCtx, agent) => {
    const presets = resolvePresets(agentCtx);
    try {
      await presets.mount(agentCtx, id);
    } catch (error) {
      throw new SessionSetupError(`挂载 agent preset 失败: ${id}`, { cause: error });
    }
    if (extraSetup) await extraSetup(agentCtx, agent);
  };
}

/** 只检查 preset 服务是否可用（用于启动自检，不创建会话）。 */
export function assertPresetService(agentCtx: HostAgentContext): void {
  resolvePresets(agentCtx);
}
