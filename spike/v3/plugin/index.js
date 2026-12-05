/**
 * P0 spike 插件（V3 会话可控 / V4 usage 可采）。
 *
 * 由 `--patch` 以 file URL 临时挂进 iflow-dev profile，不修改 profile 文件、不参与构建。
 * 关键点：
 * - 不 import 任何 `@deepseek-ai/dsh-*`（外部目录解析不到）；用户消息用与
 *   `dsh-llm` createUserMessage 等价的字面量（`{ id, role: 'user', content, source }`，
 *   见 `.dsh-extract/pkgs/@deepseek-ai/dsh-llm/lib/index.js:59`）。
 * - `ctx.agents.create/resume` 由宿主注入；事件既订阅 `session/event`（实时口径），
 *   也直接读 `agent.session.snapshotEvents()`（持久口径，作为交叉校验与兜底）。
 * - 每个步骤向 stderr 打一行 `[iflow-<tag>] {json}`；`run.mjs` 只认这些行。
 */

import { randomUUID } from 'node:crypto';

export const name = 'iflow-v3-v4-spike';
/** agents 是创建/恢复会话的入口；webServer 用于把 apply 推迟到端口绑定之后（启动完成）。 */
export const inject = ['agents', 'webServer'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 与 dsh-llm createUserMessage 等价的消息形状。 */
function userMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'iflow-spike' },
  };
}

function messageText(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content
    .filter((block) => block?.type === 'text')
    .map((block) => block.text)
    .join('');
}

function usageOf(usage) {
  if (usage === undefined || usage === null) return null;
  return {
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    cacheReadTokens: usage.cacheReadTokens ?? null,
    cacheWriteTokens: usage.cacheWriteTokens ?? null,
    totalTokens: usage.totalTokens ?? null,
  };
}

/**
 * 把会话日志折叠成 turn / step 视图。日志只来自 snapshotEvents（持久事实），
 * 实时订阅仅用于证明 `session/event` 可用。
 */
function summarize(log) {
  const turns = [];
  let current = null;
  for (const event of log) {
    const data = event.data ?? {};
    if (event.type === 'turn/start') {
      current = {
        turn: data.turn,
        startSeq: event.seq,
        startTime: event.time,
        steps: [],
        users: [],
        assistants: [],
        inbox: [],
        end: null,
      };
      turns.push(current);
      continue;
    }
    if (current === null) continue;
    if (event.type === 'turn/end' && data.turn === current.turn) {
      current.end = {
        seq: event.seq,
        time: event.time,
        reason: data.reason ?? null,
        durationMs: event.time - current.startTime,
      };
    } else if (event.type === 'user/message') {
      current.users.push({
        seq: event.seq,
        time: event.time,
        text: messageText(data).slice(0, 160),
        source: data?.source?.kind ?? null,
      });
    } else if (event.type === 'assistant/message') {
      current.assistants.push({
        seq: event.seq,
        time: event.time,
        turn: data.turn ?? null,
        step: data.step ?? null,
        text: messageText(data.message).slice(0, 200),
        provider: data?.message?.source?.provider ?? null,
        model: data?.message?.source?.model ?? null,
        usage: usageOf(data.usage),
        usagePresent: data.usage !== undefined,
        streamPresent: data.stream !== undefined,
      });
    } else if (event.type === 'step/start' && data.turn === current.turn) {
      current.steps.push({
        step: data.step,
        startSeq: event.seq,
        startTime: event.time,
        endSeq: null,
        endTime: null,
        durationMs: null,
        llmMs: null,
        assistantSeq: null,
      });
    } else if (event.type === 'step/end' && data.turn === current.turn) {
      const step = current.steps.find((item) => item.step === data.step);
      if (step) {
        step.endSeq = event.seq;
        step.endTime = event.time;
        step.durationMs = event.time - step.startTime;
      }
    } else if (event.type === 'agent/inbox/spliced') {
      current.inbox.push({
        seq: event.seq,
        time: event.time,
        target: data.target ?? null,
        inserted: Array.isArray(data.inserted)
          ? data.inserted.map((message) => ({ id: message?.id ?? null, text: messageText(message).slice(0, 80) }))
          : [],
      });
    } else if (event.type === 'request/header') {
      current.requestHeader = {
        seq: event.seq,
        turn: current.turn,
        provider: data?.header?.config?.provider ?? null,
        model: data?.header?.config?.model ?? null,
        reason: data.reason ?? null,
      };
    }
  }
  // 把 assistant/message 关联到 step，并计算“请求到首条 assistant 落盘”的耗时。
  for (const turn of turns) {
    for (const assistant of turn.assistants) {
      const step = turn.steps.find((item) => item.step === assistant.step);
      if (step && step.assistantSeq === null) {
        step.assistantSeq = assistant.seq;
        step.llmMs = assistant.time - step.startTime;
      }
    }
  }
  return turns;
}

function countTypes(log) {
  const counts = {};
  for (const event of log) counts[event.type] = (counts[event.type] ?? 0) + 1;
  return counts;
}

export function apply(ctx, config) {
  const tag = String(config?.tag ?? 'v3');
  const log = (payload) => {
    try {
      console.error(`[iflow-${tag}] ${JSON.stringify(payload)}`);
    } catch (error) {
      console.error(`[iflow-${tag}] {"step":"log-error","message":"${String(error)}"}`);
    }
  };

  const sessionIds = new Set();
  const live = { global: [], agent: [] };

  ctx.on('session/event', (session, event) => {
    if (!sessionIds.has(session.id)) return;
    live.global.push({ seq: event.seq, type: event.type, time: event.time });
  });

  const scenario = String(config?.scenario ?? 'v3');
  void run(scenario).catch((error) => {
    log({ step: 'error', scenario, message: String(error?.stack ?? error) });
    log({ step: 'done', scenario, ok: false, error: String(error?.message ?? error) });
  });

  async function run(which) {
    if (which === 'v4') return runV4();
    return runV3();
  }

  // ---------------------------------------------------------------- V3
  async function runV3() {
    const startedAt = Date.now();
    const sessionId = randomUUID();
    sessionIds.add(sessionId);
    log({
      step: 'begin',
      scenario: 'v3',
      sessionId,
      cwd: config.cwd,
      provider: config.provider,
      model: config.model,
      node: process.version,
    });

    const createStart = Date.now();
    let handle = await ctx.agents.create({
      sessionId,
      meta: { cwd: config.cwd },
      // 不挂 preset（create 没有 preset 参数；挂载需 setup + agentPresets.mount）。
      // 本验证只需要“能对话的裸会话”，故省略并在 findings 里说明。
      agentOptions: { provider: config.provider, model: config.model },
    });
    let agent = handle.agent;
    log({
      step: 'create',
      ok: true,
      sessionId,
      agentId: agent.id,
      headerCwd: agent.session?.header?.cwd ?? null,
      preset: null,
      ms: Date.now() - createStart,
    });

    // agent 级订阅（doc 里的第 2 种口径），用于与全局订阅交叉校验。
    const offAgent = agent.ctx.on('session/event', (session, event) => {
      if (session.id !== sessionId) return;
      live.agent.push({ seq: event.seq, type: event.type, time: event.time });
    });

    // --- followup + steer（同一个 turn 内两个 step） ---
    const followupText = '请用大约 150 字介绍你自己，最后另起一行写“第一段完成”。';
    const steerText = '补充要求：请在回复最后只写两个字：收到。';
    const followupAt = Date.now();
    agent.followup(userMessage(followupText));
    const followupQueuedMs = Date.now() - followupAt;
    const statusBeforeSteer = agent.status;
    agent.steer(userMessage(steerText));
    log({
      step: 'steer',
      ok: true,
      followupQueuedMs,
      statusBeforeSteer,
      statusAfterSteer: agent.status,
      followupText,
      steerText,
    });
    await withTimeout(agent.whenIdle(), 120_000, 'followup+steer whenIdle');
    const afterSteer = summarize(agent.session.snapshotEvents());
    const steerTurn = afterSteer.find((turn) =>
      turn.users.some((message) => message.text.includes('收到')) && turn.steps.length > 0,
    );
    const steerAssistant = steerTurn?.assistants.find((item) => item.text.length > 0) ?? null;
    log({
      step: 'steer-result',
      ok: true,
      statusNow: agent.status,
      turn: steerTurn?.turn ?? null,
      steps: steerTurn?.steps.length ?? 0,
      userMessages: steerTurn?.users.map((item) => ({ seq: item.seq, text: item.text })) ?? [],
      assistants: steerTurn?.assistants.map((item) => ({ seq: item.seq, step: item.step, text: item.text })) ?? [],
      steerInSameTurn: Boolean(steerTurn?.users.some((message) => message.text.includes('收到'))),
      reply: steerAssistant?.text ?? null,
      inboxSplices: steerTurn?.inbox ?? [],
    });

    // --- interrupt：followup 一个长任务，turn 跑到 step 中再 cancel ---
    const interruptText = '请写一篇不少于 400 字的短文，主题是“为什么需要可复核的验证证据”。';
    const beforeInterruptSeq = agent.session.snapshotEvents().length;
    agent.followup(userMessage(interruptText));
    const started = await waitForEvent(
      agent,
      (event) => event.type === 'turn/start' && event.seq >= beforeInterruptSeq,
      30_000,
      'interrupt turn/start',
    );
    await waitForEvent(
      agent,
      (event) => event.type === 'step/start' && event.data?.turn === started.data.turn,
      30_000,
      'interrupt step/start',
    );
    await sleep(400);
    const statusBeforeCancel = agent.status;
    const cancelAt = Date.now();
    agent.cancel({ kind: 'user' }, { keepInbox: true });
    await withTimeout(agent.whenIdle(), 60_000, 'interrupt whenIdle');
    const interruptLog = agent.session.snapshotEvents().slice(beforeInterruptSeq);
    const turnEnd = interruptLog.find(
      (event) => event.type === 'turn/end' && event.data?.turn === started.data.turn,
    );
    log({
      step: 'interrupt',
      ok: true,
      statusBeforeCancel,
      turn: started.data.turn,
      turnEndSeq: turnEnd?.seq ?? null,
      turnEndReason: turnEnd?.data?.reason ?? null,
      msToIdle: Date.now() - cancelAt,
      emittedTypes: [...new Set(interruptLog.map((event) => event.type))],
    });

    // --- 冷恢复：dispose 释放写锁后 resume 同一 sessionId ---
    const beforeDisposeEvents = agent.session.snapshotEvents();
    const historyBeforeResume = beforeDisposeEvents.length;
    const beforeSeqSet = new Set(beforeDisposeEvents.map((event) => event.seq));
    const disposeAt = Date.now();
    await handle.dispose();
    log({ step: 'dispose', ok: true, historyBeforeResume, ms: Date.now() - disposeAt });

    const resumeAt = Date.now();
    handle = await ctx.agents.resume({
      resumeSessionId: sessionId,
      agentOptions: { provider: config.provider, model: config.model },
    });
    agent = handle.agent;
    const resumedEvents = agent.session.snapshotEvents();
    const historyAfterResume = resumedEvents.length;
    const addedAfterResume = resumedEvents
      .filter((event) => !beforeSeqSet.has(event.seq))
      .map((event) => ({ seq: event.seq, type: event.type, reason: event.data?.reason ?? null }));
    const prefixEqual =
      resumedEvents.length >= beforeDisposeEvents.length &&
      beforeDisposeEvents.every(
        (event, index) =>
          resumedEvents[index]?.seq === event.seq && resumedEvents[index]?.type === event.type,
      );
    log({
      step: 'resume',
      ok: true,
      sessionId,
      agentId: agent.id,
      historyBeforeResume,
      historyAfterResume,
      historyEqual: historyBeforeResume === historyAfterResume,
      prefixEqual,
      addedAfterResume,
      resumedTurnCount: summarize(resumedEvents).length,
      ms: Date.now() - resumeAt,
    });

    const resumedText = '请只回复两个字：继续。';
    const resumeTurnBefore = summarize(agent.session.snapshotEvents()).length;
    agent.followup(userMessage(resumedText));
    await withTimeout(agent.whenIdle(), 90_000, 'resume followup whenIdle');
    const finalLog = agent.session.snapshotEvents();
    const finalTurns = summarize(finalLog);
    const resumedTurn = finalTurns[resumeTurnBefore] ?? finalTurns.at(-1) ?? null;
    log({
      step: 'resume-followup',
      ok: true,
      historyBeforeResume,
      historyAfterResume,
      historyAfterFollowup: finalLog.length,
      grew: finalLog.length > historyBeforeResume,
      turn: resumedTurn?.turn ?? null,
      reply: resumedTurn?.assistants.at(-1)?.text ?? null,
    });

    offAgent();
    const finalEvents = agent.session.snapshotEvents();
    log({
      step: 'v3-summary',
      sessionId,
      totalEvents: finalEvents.length,
      eventTypeCounts: countTypes(finalEvents),
      liveGlobalEvents: live.global.length,
      liveAgentEvents: live.agent.length,
      liveGlobalDistinctSeqs: new Set(live.global.map((item) => item.seq)).size,
      turns: summarize(finalEvents),
      elapsedMs: Date.now() - startedAt,
    });
    log({ step: 'done', scenario: 'v3', ok: true, totalMs: Date.now() - startedAt });
  }

  // ---------------------------------------------------------------- V4
  async function runV4() {
    const startedAt = Date.now();
    const sessionId = randomUUID();
    sessionIds.add(sessionId);

    const usageRecords = [];
    const recordUsage = (source, session, event) => {
      if (session.id !== sessionId) return;
      if (event.type !== 'assistant/message') return;
      usageRecords.push({
        source,
        seq: event.seq,
        time: event.time,
        turn: event.data?.turn ?? null,
        step: event.data?.step ?? null,
        usage: usageOf(event.data?.usage),
        model: event.data?.message?.source?.model ?? null,
        provider: event.data?.message?.source?.provider ?? null,
      });
    };
    ctx.on('session/event', (session, event) => recordUsage('global', session, event));

    log({
      step: 'begin',
      scenario: 'v4',
      sessionId,
      cwd: config.cwd,
      provider: config.provider,
      model: config.model,
    });

    const createStart = Date.now();
    const handle = await ctx.agents.create({
      sessionId,
      meta: { cwd: config.cwd },
      agentOptions: { provider: config.provider, model: config.model },
    });
    const agent = handle.agent;
    log({
      step: 'create',
      ok: true,
      sessionId,
      agentId: agent.id,
      headerCwd: agent.session?.header?.cwd ?? null,
      ms: Date.now() - createStart,
    });
    const offAgent = agent.ctx.on('session/event', (session, event) => recordUsage('agent', session, event));

    const prompts = ['请只回复一个字：好。', '请只回复两个字：收到。'];
    for (let index = 0; index < prompts.length; index += 1) {
      const at = Date.now();
      agent.followup(userMessage(prompts[index]));
      await withTimeout(agent.whenIdle(), 90_000, `v4 turn ${index + 1}`);
      log({
        step: 'turn',
        ok: true,
        index: index + 1,
        prompt: prompts[index],
        ms: Date.now() - at,
      });
    }

    offAgent();
    const finalLog = agent.session.snapshotEvents();
    const turns = summarize(finalLog);
    const assistantEvents = finalLog.filter((event) => event.type === 'assistant/message');
    const usageInSnapshot = assistantEvents.filter((event) => event.data?.usage !== undefined).length;

    // ---- 每 step：model / token / 耗时（耗时 = step/start → assistant/message 落盘） ----
    const steps = [];
    for (const turn of turns) {
      for (const step of turn.steps) {
        const assistant = turn.assistants.find((item) => item.step === step.step) ?? null;
        const header = turn.requestHeader ?? null;
        steps.push({
          turn: turn.turn,
          step: step.step,
          startSeq: step.startSeq,
          endSeq: step.endSeq,
          startTime: step.startTime,
          endTime: step.endTime,
          durationMs: step.durationMs,
          llmMs: step.llmMs,
          assistantSeq: step.assistantSeq,
          text: assistant?.text ?? null,
          model: assistant?.model ?? header?.model ?? null,
          provider: assistant?.provider ?? header?.provider ?? null,
          modelSource:
            assistant?.model !== null && assistant?.model !== undefined
              ? 'assistant/message.data.message.source.model'
              : header?.model !== null && header?.model !== undefined
                ? 'request/header.data.header.config.model'
                : null,
          usage: assistant?.usage ?? null,
          usageSource:
            assistant?.usagePresent === true ? 'assistant/message.data.usage' : null,
          requestHeader: header,
        });
      }
    }

    // ---- 幂等键：源码结论是 (sessionId,turn,step) 在同 step 重试时重复；可靠键是 seq ----
    const keyTurnStep = new Map();
    for (const step of steps) {
      const key = `${sessionId}:${step.turn}:${step.step}`;
      keyTurnStep.set(key, (keyTurnStep.get(key) ?? 0) + 1);
    }
    const seqKeys = new Map();
    for (const event of finalLog) seqKeys.set(`${sessionId}:${event.seq}`, (seqKeys.get(`${sessionId}:${event.seq}`) ?? 0) + 1);
    const retryEvents = finalLog.filter((event) => event.type === 'llm/retry');
    const retryStarted = finalLog.filter((event) => event.type === 'llm/retry-started');
    const maxTurnStepDup = Math.max(0, ...keyTurnStep.values());
    const maxSeqDup = Math.max(0, ...seqKeys.values());

    // ---- 投影交叉校验（O(1) 总量，跨重启稳定） ----
    let projection = null;
    try {
      const projections = ctx.get('sessionProjections');
      if (projections) {
        const snapshot = projections.snapshot(agent.session);
        projection = {
          asOfSeq: snapshot.asOfSeq ?? null,
          tokenUsage: snapshot.values?.tokenUsage ?? null,
          sessionStats: snapshot.values?.sessionStats ?? null,
        };
      }
    } catch (error) {
      projection = { error: String(error?.message ?? error) };
    }

    const usageSum = steps.reduce(
      (sum, step) => ({
        inputTokens: sum.inputTokens + (step.usage?.inputTokens ?? 0),
        outputTokens: sum.outputTokens + (step.usage?.outputTokens ?? 0),
      }),
      { inputTokens: 0, outputTokens: 0 },
    );

    log({
      step: 'v4-summary',
      sessionId,
      totalEvents: finalLog.length,
      eventTypeCounts: countTypes(finalLog),
      assistantMessages: assistantEvents.length,
      assistantMessagesWithUsage: usageInSnapshot,
      steps,
      turns: turns.map((turn) => ({
        turn: turn.turn,
        startSeq: turn.startSeq,
        end: turn.end,
        steps: turn.steps.length,
        assistants: turn.assistants.length,
        users: turn.users.length,
        assistantsDetail: turn.assistants.map((item) => ({
          seq: item.seq,
          step: item.step,
          model: item.model,
          usage: item.usage,
          text: item.text,
        })),
      })),
      live: {
        globalRecords: usageRecords.filter((item) => item.source === 'global').length,
        agentRecords: usageRecords.filter((item) => item.source === 'agent').length,
        distinctSeqs: new Set(usageRecords.map((item) => item.seq)).size,
        records: usageRecords,
      },
      idempotency: {
        key: 'sessionId + turn + step',
        rows: [...keyTurnStep.entries()].map(([key, count]) => ({ key, count })),
        maxRowsPerTurnStep: maxTurnStepDup,
        uniqueTurnStepKeys: keyTurnStep.size,
        stepRows: steps.length,
        seqKey: 'sessionId + seq',
        seqRows: seqKeys.size,
        maxRowsPerSeq: maxSeqDup,
        llmRetryEvents: retryEvents.length,
        llmRetryStartedEvents: retryStarted.length,
        retryInduced: false,
        note:
          '本次未制造可重试失败（未诱导重试）；源码结论：同 step 重试会追加 assistant/attempt 或 assistant/message，因此 (sessionId,turn,step) 不唯一，sessionId+seq 恒唯一。',
      },
      dataSources: {
        usage: 'assistant/message.data.usage（持久事件；实时 session/event 同源）',
        model:
          steps.some((step) => step.modelSource === 'assistant/message.data.message.source.model')
            ? 'assistant/message.data.message.source.model'
            : 'request/header.data.header.config.model',
        timing: 'step/start.time → step/end.time（durationMs）与 step/start.time → assistant/message.time（llmMs）',
        live: 'ctx.on("session/event") 与 agent.ctx.on("session/event") 双订阅',
      },
      projection,
      usageSum,
      elapsedMs: Date.now() - startedAt,
    });
    log({ step: 'done', scenario: 'v4', ok: true, totalMs: Date.now() - startedAt });
  }

  async function waitForEvent(agent, predicate, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const events = agent.session.snapshotEvents();
      const found = events.find(predicate);
      if (found !== undefined) return found;
      await sleep(25);
    }
    throw new Error(`等待事件超时（${timeoutMs}ms）：${label}`);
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
