/**
 * P4 T4.8 spike 插件：在真实 DSH 宿主里注入一次可重试的 LLM 失败并观察会话事件。
 *
 * 做法（不改 DSH 源码、不花真实 token）：
 * - 注册一个假的 provider `iflow-spike`（adapter 直接产流），`providerRetryPolicy`
 *   声明 normal/maxRetries=1/SERVER 可重试/20ms 退避；
 * - 第一次请求产出一条 text-delta + 一个 `finish {kind:'error', code:'SERVER'}`，
 *   触发 dsh-llm-retry 在**同一个 (turn, step)** 上补一条 `llm/retry`，随后重试；
 * - 第二次请求产出正常文本 + usage + `finish {kind:'stop'}`。
 *
 * 只向 stderr 打 `[iflow-t4] {json}` 行，`run.mjs` 只认这些行。
 */

import { createHash, randomUUID } from 'node:crypto';

export const name = 'iflow-t4-spike';
export const inject = ['agents', 'llm'];

const PROVIDER = 'iflow-spike';
const MODEL = 'iflow-spike-flash';
const TAG = 'iflow-t4';

/** 模拟一次失败的 step：只产一个终止的 error chunk（started=true 才会走重试）。 */
async function* failedAttempt() {
  yield { type: 'text-delta', index: 0, text: '[spike] 第一次尝试（将被重试）' };
  yield {
    type: 'finish',
    reason: {
      kind: 'error',
      failure: { code: 'SERVER', message: 'iflow T4.8 spike: injected retryable failure', status: 500 },
    },
  };
}

/** 重试后的正常 step：文本 + usage（含 cache 分列）+ stop。 */
async function* successfulAttempt() {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text: '收到。' };
  yield { type: 'block-end', index: 0, block: { type: 'text', text: '收到。' } };
  yield {
    type: 'usage',
    usage: { inputTokens: 211, outputTokens: 2, cacheReadTokens: 640, cacheWriteTokens: 0, totalTokens: 853 },
  };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

export function apply(ctx, config) {
  const log = (payload) => {
    try {
      console.error(`[${TAG}] ${JSON.stringify(payload)}`);
    } catch (error) {
      console.error(`[${TAG}] {"step":"log-error","message":${JSON.stringify(String(error))}}`);
    }
  };

  // 诊断：agent-loop 只有在它 inject 的服务都就绪时才会注册 factory；
  // 临时 profile 组合缺哪个服务，这一行就能看出来。
  log({
    step: 'services',
    present: Object.fromEntries(
      [
        'agents',
        'sessions',
        'llm',
        'tools',
        'systemPrompt',
        'sessionProjections',
        'agentPresets',
        'sessionPersistence',
        'agentLoop',
      ].map((key) => [key, Boolean(ctx.get(key))]),
    ),
  });

  let calls = 0;
  const adapter = {
    providerInfo: (provider) => ({ id: provider, name: 'iflow T4.8 fake adapter' }),
    providerRetryPolicy: () => ({
      mode: 'normal',
      maxRetries: 1,
      retryableCodes: ['SERVER'],
      initialDelayMs: 20,
      maxDelayMs: 50,
      jitterRatio: 0,
    }),
    listModels: async () => [{ id: MODEL, name: 'iflow T4.8 fake model' }],
    resolveModel: async (provider, model) => ({ provider, id: model, name: model, context: { contextWindow: 1_000_000 } }),
    // 等价于 LlmAdapter.prepareCall 的默认实现：绑定本次请求的模型信息与流入口。
    async prepareCall(provider, model, signal) {
      return {
        model: await adapter.resolveModel(provider, model, signal),
        stream: (options) => adapter.stream(options),
      };
    },
    stream: () => {
      calls += 1;
      log({ step: 'llm-call', call: calls });
      return calls === 1 ? failedAttempt() : successfulAttempt();
    },
  };

  try {
    ctx.llm.registerAdapter([PROVIDER], adapter);
  } catch (error) {
    log({ step: 'error', where: 'registerAdapter', message: String(error?.stack ?? error) });
    log({ step: 'done', ok: false });
    return;
  }

  const scenario = String(config?.scenario ?? 't48');
  const cwd = String(config?.cwd ?? process.cwd());
  void run(scenario, cwd).catch((error) => {
    log({ step: 'error', where: 'run', message: String(error?.stack ?? error) });
    log({ step: 'done', ok: false });
  });

  async function run(which, workDir) {
    if (which === 'billing') return runBilling(workDir);
    if (which !== 't48') throw new Error(`未知场景: ${which}`);
    return runT48(workDir);
  }

  /**
   * 验收 1 的抽样：跑 5 个真实会话（真实 provider/model），把每个会话的
   * usage 原样吐出；金额折算在 `billing.mjs` 里用账本同一套纯函数完成。
   */
  async function runBilling(workDir) {
    const startedAt = Date.now();
    const provider = String(config?.provider ?? 'deepseek-account');
    const model = String(config?.model ?? 'deepseek-flash');
    const sessions = [];
    log({ step: 'begin', scenario: 'billing', cwd: workDir, provider, model, node: process.version });
    for (let index = 1; index <= 5; index += 1) {
      const sessionId = randomUUID();
      const handle = await createWithRetry({
        sessionId,
        meta: { cwd: workDir },
        agentOptions: { provider, model },
      });
      const agent = handle.agent;
      const samples = [];
      const off = agent.ctx.on('session/event', (session, event) => {
        if (session?.id !== sessionId) return;
        if (event.type !== 'assistant/message' || event.data?.usage === undefined) return;
        samples.push({
          seq: event.seq,
          at: event.time,
          turn: event.data.turn ?? null,
          step: event.data.step ?? null,
          model: event.data?.message?.source?.model ?? null,
          usage: event.data.usage,
        });
      });
      agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: `请只回复一个字：好。` }],
        source: { kind: 'iflow-t4-billing' },
      });
      await withTimeout(agent.whenIdle(), 120_000, `billing session ${index}`);
      off();
      sessions.push({ index, sessionId, samples, status: agent.status });
      log({ step: 'session', index, sessionId, samples: samples.length, status: agent.status });
      await handle.dispose();
    }
    log({
      step: 'billing-summary',
      provider,
      model,
      sessions,
      totalMs: Date.now() - startedAt,
    });
    log({ step: 'done', ok: true, totalMs: Date.now() - startedAt });
  }

  /** agent-loop 的 factory 是异步激活的：等它就绪再 create。 */
  async function createWithRetry(options) {
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        return await ctx.agents.create(options);
      } catch (error) {
        if (!/no agent factory registered/u.test(String(error?.message ?? error)) || Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }

  async function runT48(workDir) {
    const startedAt = Date.now();
    const sessionId = randomUUID();
    log({ step: 'begin', sessionId, cwd: workDir, provider: PROVIDER, model: MODEL, node: process.version });
    const handle = await createWithRetry({
      sessionId,
      meta: { cwd: workDir },
      agentOptions: { provider: PROVIDER, model: MODEL },
    });
    const agent = handle.agent;
    log({ step: 'create', ok: true, sessionId, agentId: agent.id });

    // 一次 followup：内部会在同一 step 上先失败、再重试成功。
    agent.followup({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: '请只回复两个字：收到。' }],
      source: { kind: 'iflow-t4-spike' },
    });
    await withTimeout(agent.whenIdle(), 60_000, 't48 whenIdle');
    log({ step: 'turn', ok: true, agentStatus: agent.status, ms: Date.now() - startedAt });

    const snapshot = agent.session.snapshotEvents();
    const turnEnds = snapshot
      .filter((event) => event.type === 'turn/end')
      .map((event) => ({ seq: event.seq, reason: event.data?.reason ?? null }));
    const seqs = new Set(snapshot.map((event) => event.seq));
    const retries = snapshot.filter((event) => event.type === 'llm/retry');
    const retryStarted = snapshot.filter((event) => event.type === 'llm/retry-started');
    const assistants = snapshot.filter(
      (event) => event.type === 'assistant/message' || event.type === 'assistant/attempt',
    );
    const usageMessages = snapshot.filter(
      (event) => event.type === 'assistant/message' && event.data?.usage !== undefined,
    );

    const coordinateCounts = new Map();
    for (const event of assistants) {
      const turn = event.data?.turn;
      const step = event.data?.step;
      const key = `${sessionId}:${turn}:${step}`;
      const bucket = coordinateCounts.get(key) ?? { key, turn, step, kinds: [], seqs: [] };
      bucket.kinds.push(event.type);
      bucket.seqs.push(event.seq);
      coordinateCounts.set(key, bucket);
    }
    const usageCoordinateCounts = new Map();
    for (const event of usageMessages) {
      const key = `${sessionId}:${event.data?.turn}:${event.data?.step}`;
      usageCoordinateCounts.set(key, (usageCoordinateCounts.get(key) ?? 0) + 1);
    }

    const ledgerIds = usageMessages.map((event) => ({
      sessionId,
      seq: event.seq,
      turn: event.data?.turn ?? null,
      step: event.data?.step ?? null,
      ledgerId: createHash('sha256').update(`${sessionId}:${event.seq}`).digest('hex').slice(0, 32),
    }));

    const usageEvent = usageMessages[0] ?? null;
    const usage = usageEvent?.data?.usage ?? null;
    const cacheSplit = usage
      ? {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadTokens ?? 0,
          cacheWriteTokens: usage.cacheWriteTokens ?? 0,
          totalTokens: usage.totalTokens ?? null,
          sumsToTotal:
            usage.totalTokens ===
            (usage.inputTokens ?? 0) +
              (usage.outputTokens ?? 0) +
              (usage.cacheReadTokens ?? 0) +
              (usage.cacheWriteTokens ?? 0),
          totalMinusUncachedInput:
            (usage.totalTokens ?? 0) - ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)),
        }
      : null;

    log({
      step: 't48-summary',
      sessionId,
      totalEvents: snapshot.length,
      distinctSeqs: seqs.size,
      seqUnique: seqs.size === snapshot.length,
      turnEnds,
      llmCalls: calls,
      retryEvents: retries.map((event) => ({
        seq: event.seq,
        turn: event.data?.turn,
        step: event.data?.step,
        retry: event.data?.retry,
        retryId: event.data?.retryId,
        provider: event.data?.provider,
        code: event.data?.failure?.code,
        delayMs: event.data?.delayMs,
        policyKey: event.data?.policyKey,
      })),
      retryStartedEvents: retryStarted.map((event) => ({
        seq: event.seq,
        turn: event.data?.turn,
        step: event.data?.step,
        retry: event.data?.retry,
      })),
      assistantEvents: assistants.map((event) => ({
        seq: event.seq,
        type: event.type,
        turn: event.data?.turn,
        step: event.data?.step,
        usage: event.data?.usage ?? null,
      })),
      usageMessages: usageMessages.map((event) => ({
        seq: event.seq,
        turn: event.data?.turn,
        step: event.data?.step,
        model: event.data?.message?.source?.model ?? null,
        usage: event.data?.usage ?? null,
      })),
      coordinates: [...coordinateCounts.values()],
      usageCoordinateCounts: [...usageCoordinateCounts.entries()].map(([key, count]) => ({ key, count })),
      ledgerIds,
      cacheSplit,
      eventTypeCounts: snapshot.reduce((counts, event) => {
        counts[event.type] = (counts[event.type] ?? 0) + 1;
        return counts;
      }, {}),
    });
    log({ step: 'done', ok: true, sessionId, totalMs: Date.now() - startedAt });
  }

  async function withTimeout(promise, timeoutMs, label) {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`等待超时（${timeoutMs}ms）：${label}`)), timeoutMs);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
