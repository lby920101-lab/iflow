/**
 * 时间窗与定时（P4）的纯函数：不依赖 Node API，浏览器与 Node 共用。
 *
 * 时区换算全部走 `Intl.DateTimeFormat`（IANA 时区 + 运行时 tzdata），不引入时区库；
 * 「本地墙钟 → 瞬时」一律用两次 offset 修正，再用 `localDateTime` 回验，
 * 因此能区分 DST 跳空（不存在 → undefined）与重复（取较早瞬时）。
 *
 * 约定：
 * - 本文件的星期字段：1=周一 … 7=周日；cron 例外，0=周日 … 6=周六（POSIX 习惯）。
 * - 时间窗左闭右开 `[startMin, endMin)`；`endMin < startMin` 表示跨天，weekdays 指起始日。
 */

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

/** 本地墙钟（某一 IANA 时区下的日历字段）。 */
export interface LocalDateTime {
  year: number;
  /** 1–12。 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 1=周一 … 7=周日。 */
  weekday: number;
}

/** 墙钟入参：秒可省（按 0 处理）。 */
export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second?: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

/** 取墙钟用的格式化器（构造很贵，按时区缓存）。 */
function wallFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached !== undefined) return cached;
  const created = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  formatterCache.set(timeZone, created);
  return created;
}

/** 时区可用性探测（同 project.ts 的 isValidTimeZone，只是不引入 zod 依赖链）。 */
function isUsableTimeZone(timeZone: string): boolean {
  try {
    wallFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallParts(instantMs: number, timeZone: string): WallParts {
  const parts = wallFormatter(timeZone).formatToParts(Math.floor(instantMs));
  const read = (type: string): number => {
    for (const part of parts) {
      if (part.type === type) return Number.parseInt(part.value, 10);
    }
    return Number.NaN;
  };
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

/**
 * 把日历字段当成 UTC 直接算毫秒（跨月/跨日按 Date 的归一化规则滚动）。
 * 先设时刻再设年月日：年份 0–99 不会被当成 19xx，且 2 月 30 日会滚到 3 月。
 */
function utcFromWall(wall: WallClock): number {
  const date = new Date(0);
  date.setUTCHours(wall.hour, wall.minute, wall.second ?? 0, 0);
  date.setUTCFullYear(wall.year, wall.month - 1, wall.day);
  return date.getTime();
}

/** 由本地年月日算 ISO 星期（1=周一 … 7=周日）。 */
function isoWeekday(wall: WallClock): number {
  const jsDay = new Date(utcFromWall({ ...wall, hour: 0, minute: 0, second: 0 })).getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

/** 取某瞬时的本地墙钟；`weekday` 由本地年月日推算（不依赖 Date 的本地时区）。 */
export function localDateTime(instantMs: number, timeZone: string): LocalDateTime {
  const parts = wallParts(instantMs, timeZone);
  return { ...parts, weekday: isoWeekday(parts) };
}

/** 该时刻的时区偏移（本地墙钟 − UTC，毫秒；上海为 +8h，纽约为负）。 */
export function zoneOffsetMs(instantMs: number, timeZone: string): number {
  const wholeSecond = Math.floor(instantMs / 1000) * 1000;
  const parts = wallParts(wholeSecond, timeZone);
  return utcFromWall(parts) - wholeSecond;
}

/** 墙钟是否与目标字段完全一致（回验用）。 */
function matchesWall(actual: LocalDateTime, expected: WallClock, second: number): boolean {
  return (
    actual.year === expected.year &&
    actual.month === expected.month &&
    actual.day === expected.day &&
    actual.hour === expected.hour &&
    actual.minute === expected.minute &&
    actual.second === second
  );
}

/** 字段范围校验（越界一律视为非法墙钟，交给调用方返回 undefined）。 */
function isPlausibleWall(wall: WallClock, second: number): boolean {
  const values = [wall.year, wall.month, wall.day, wall.hour, wall.minute, second];
  if (!values.every((value) => Number.isInteger(value))) return false;
  if (wall.year < 1 || wall.year > 9999) return false;
  if (wall.month < 1 || wall.month > 12) return false;
  if (wall.day < 1 || wall.day > 31) return false;
  if (wall.hour < 0 || wall.hour > 23) return false;
  if (wall.minute < 0 || wall.minute > 59) return false;
  return second >= 0 && second <= 59;
}

/**
 * 本地墙钟 → UTC 毫秒。
 *
 * - DST 跳空（该墙钟不存在）返回 undefined；
 * - 重复（回拨那段）取**较早**的瞬时；
 * - 非法墙钟（如 2 月 30 日）返回 undefined。
 *
 * 实现：先用「墙钟当 UTC」求一次 offset，修正后再求一次 offset，
 * 两个候选都拿 `localDateTime` 回验，只保留年月日时分秒完全一致的解释。
 */
export function zonedWallToInstant(wall: WallClock, timeZone: string): number | undefined {
  const second = wall.second ?? 0;
  if (!isPlausibleWall(wall, second)) return undefined;
  if (!isUsableTimeZone(timeZone)) return undefined;
  const naive = utcFromWall(wall);
  if (!Number.isFinite(naive)) return undefined;

  const first = naive - zoneOffsetMs(naive, timeZone);
  const secondCandidate = naive - zoneOffsetMs(first, timeZone);
  const candidates = first === secondCandidate ? [first] : [first, secondCandidate];
  const valid = candidates.filter((candidate) => matchesWall(localDateTime(candidate, timeZone), wall, second));
  if (valid.length === 0) return undefined;
  return Math.min(...valid);
}

/** 一条时间窗：[startMin, endMin)，分钟计（0..1439），`endMin < startMin` 表示跨天。 */
export interface WorkWindowSpec {
  /** 起始日的星期（1=周一 … 7=周日）；跨天窗口只看起始日。 */
  weekdays: readonly number[];
  /** 含起点。 */
  startMin: number;
  /** 不含终点；小于 `startMin` 表示跨天。 */
  endMin: number;
}

/** `nextWorkWindowOpenAt` 的向前搜索天数（「未来 14 天内无窗口返回 null」）。 */
export const WORK_WINDOW_LOOKAHEAD_DAYS = 14;

/** 窗口起点的合法性（纯防御；非法窗口不参与匹配）。`endMin = 1440` 表示到午夜。 */
function isValidWindow(spec: WorkWindowSpec): boolean {
  return (
    Number.isInteger(spec.startMin) &&
    spec.startMin >= 0 &&
    spec.startMin <= 1439 &&
    Number.isInteger(spec.endMin) &&
    spec.endMin >= 0 &&
    spec.endMin <= 1440
  );
}

/** 前一天的星期（1..7）。 */
function previousWeekday(weekday: number): number {
  return weekday === 1 ? 7 : weekday - 1;
}

/**
 * 瞬时是否落在某条时间窗内。
 *
 * 跨天窗口的 weekdays 指**起始日**：周一 23:00–07:00 覆盖周一 23:00–24:00
 * 与周二 00:00–07:00；`startMin === endMin` 视为空窗口（始终不命中）。
 */
export function isInWorkWindow(instantMs: number, spec: WorkWindowSpec, timeZone: string): boolean {
  if (!isValidWindow(spec)) return false;
  if (spec.startMin === spec.endMin) return false;
  const wall = localDateTime(instantMs, timeZone);
  const minuteOfDay = wall.hour * 60 + wall.minute;
  if (spec.startMin < spec.endMin) {
    return spec.weekdays.includes(wall.weekday) && minuteOfDay >= spec.startMin && minuteOfDay < spec.endMin;
  }
  // 跨天：要么今天开局（23:30），要么昨天开局（次日 02:00）。
  if (minuteOfDay >= spec.startMin) return spec.weekdays.includes(wall.weekday);
  return minuteOfDay < spec.endMin && spec.weekdays.includes(previousWeekday(wall.weekday));
}

/**
 * 严格大于 `instantMs` 的最近一次窗口开启时刻；没有（14 天内）返回 null。
 *
 * 落在窗口内时，当前窗口的开启时刻不满足「严格大于」，自然返回下一次开启。
 * 开启墙钟落在 DST 跳空里则当天不开启（顺延到下一个匹配日）。
 */
export function nextWorkWindowOpenAt(
  instantMs: number,
  specs: readonly WorkWindowSpec[],
  timeZone: string,
): number | null {
  if (!Number.isFinite(instantMs)) return null;
  const after = Math.trunc(instantMs);
  const start = localDateTime(after, timeZone);
  const cursor = new Date(0);
  cursor.setUTCHours(0, 0, 0, 0);
  cursor.setUTCFullYear(start.year, start.month - 1, start.day);

  for (let offset = 0; offset < WORK_WINDOW_LOOKAHEAD_DAYS; offset += 1) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const day = cursor.getUTCDate();
    const jsWeekday = cursor.getUTCDay();
    const weekday = jsWeekday === 0 ? 7 : jsWeekday;
    cursor.setUTCDate(day + 1);

    let best: number | null = null;
    for (const spec of specs) {
      if (!isValidWindow(spec) || !spec.weekdays.includes(weekday)) continue;
      const openedAt = zonedWallToInstant(
        { year, month, day, hour: Math.floor(spec.startMin / 60), minute: spec.startMin % 60 },
        timeZone,
      );
      if (openedAt === undefined || openedAt <= after) continue;
      if (best === null || openedAt < best) best = openedAt;
    }
    if (best !== null) return best;
  }
  return null;
}

/** 标准 5 段 cron（分 时 日 月 周）；各字段升序去重，周字段归一到 0=周日 … 6=周六。 */
export interface CronSpec {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  /** 0=周日 … 6=周六。 */
  daysOfWeek: number[];
}

/** `nextCronOccurrence` 的默认向前搜索天数。 */
export const CRON_MAX_LOOKAHEAD_DAYS = 400;

const CRON_DIGITS = /^\d{1,2}$/u;

/** 单个 cron 数字：限定在 `min..max`，并报出是哪一段。 */
function cronNumber(text: string, label: string, min: number, max: number, raw: string): number {
  if (!CRON_DIGITS.test(text)) throw new Error(`cron「${label}」段不是合法数字：「${raw}」`);
  const value = Number.parseInt(text, 10);
  if (value < min || value > max) {
    throw new Error(`cron「${label}」段取值 ${value} 超出范围 ${min}..${max}：「${raw}」`);
  }
  return value;
}

/**
 * 解析一段 cron 字段。
 *
 * 支持 `*`、数字、`a-b`、`*` 与 `a-b` 加 `/n` 的步长、逗号列表；步长只允许作用在这两种形式上
 * （`5/15` 这类省略终点的写法直接报错，避免各实现语义不一致）。
 */
function parseCronField(text: string, label: string, min: number, max: number): number[] {
  const values = new Set<number>();
  for (const piece of text.split(',')) {
    const raw = piece.trim();
    if (raw.length === 0) throw new Error(`cron「${label}」段有空项：「${text}」`);

    const slashParts = raw.split('/');
    if (slashParts.length > 2) throw new Error(`cron「${label}」段步长写错：「${raw}」`);
    const [rangeText = '', stepText] = slashParts;

    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/u.test(stepText)) throw new Error(`cron「${label}」段步长必须是正整数：「${raw}」`);
      step = Number.parseInt(stepText, 10);
      if (step < 1) throw new Error(`cron「${label}」段步长必须 ≥ 1：「${raw}」`);
    }

    let low: number;
    let high: number;
    if (rangeText === '*') {
      low = min;
      high = max;
    } else if (rangeText.includes('-')) {
      const bounds = rangeText.split('-');
      if (bounds.length !== 2) throw new Error(`cron「${label}」段范围写错：「${raw}」`);
      const [lowText = '', highText = ''] = bounds;
      low = cronNumber(lowText, label, min, max, raw);
      high = cronNumber(highText, label, min, max, raw);
      if (high < low) throw new Error(`cron「${label}」段范围起点大于终点：「${raw}」`);
    } else {
      if (stepText !== undefined) throw new Error(`cron「${label}」段步长只能用于 * 或 a-b：「${raw}」`);
      low = cronNumber(rangeText, label, min, max, raw);
      high = low;
    }

    for (let value = low; value <= high; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

/**
 * 解析 5 段 cron 表达式（分 时 日 月 周）。
 *
 * 周字段 0 和 7 都表示周日，统一归一到 0..6；表达式非法抛 `Error`，消息带出哪一段非法。
 */
export function parseCron(expr: string): CronSpec {
  const fields = expr.trim().split(/\s+/u);
  if (fields.length !== 5) {
    throw new Error(`cron 表达式必须是 5 段（分 时 日 月 周），实际 ${fields.length} 段：「${expr}」`);
  }
  const [minute = '', hour = '', dayOfMonth = '', month = '', dayOfWeek = ''] = fields;
  // 按「分 时 日 月 周」顺序解析：多个字段同时非法时，报最靠前的那一段。
  const minutes = parseCronField(minute, '分', 0, 59);
  const hours = parseCronField(hour, '时', 0, 23);
  const daysOfMonth = parseCronField(dayOfMonth, '日', 1, 31);
  const months = parseCronField(month, '月', 1, 12);
  // 周字段 0 和 7 都表示周日，归一到 0..6 后重新去重排序。
  const daysOfWeek = [...new Set(parseCronField(dayOfWeek, '周', 0, 7).map((day) => (day === 7 ? 0 : day)))].sort(
    (a, b) => a - b,
  );
  return { minutes, hours, daysOfMonth, months, daysOfWeek };
}

/** 某本地日历日里，cron 匹配到的、严格大于 `after` 的最小瞬时。 */
function firstOccurrenceOnDay(
  spec: Pick<CronSpec, 'hours' | 'minutes'>,
  date: { year: number; month: number; day: number },
  after: number,
  timeZone: string,
): number | null {
  let best: number | null = null;
  for (const hour of spec.hours) {
    for (const minute of spec.minutes) {
      const instant = zonedWallToInstant({ ...date, hour, minute, second: 0 }, timeZone);
      if (instant === undefined || instant <= after) continue;
      if (best === null || instant < best) best = instant;
    }
  }
  return best;
}

/**
 * 严格大于 `afterMs` 的下一次 cron 触发时刻；`maxDays` 天内没有则返回 null。
 *
 * 日（month-day）与周（weekday）同时受限时按 **AND** 语义：两者都匹配才算。
 * 注意标准 Vixie cron 是 OR；本仓库为了「可预测」采用 AND（`0 0 13 * 5` = 13 号且周五）。
 * DST 跳空里不存在的触发时刻当天跳过（不用移位补救）。
 */
export function nextCronOccurrence(
  spec: CronSpec,
  afterMs: number,
  timeZone: string,
  maxDays: number = CRON_MAX_LOOKAHEAD_DAYS,
): number | null {
  if (!Number.isFinite(afterMs)) return null;
  const after = Math.trunc(afterMs);
  const lookahead = Number.isInteger(maxDays) && maxDays > 0 ? maxDays : CRON_MAX_LOOKAHEAD_DAYS;
  const start = localDateTime(after, timeZone);
  const cursor = new Date(0);
  cursor.setUTCHours(0, 0, 0, 0);
  cursor.setUTCFullYear(start.year, start.month - 1, start.day);

  for (let offset = 0; offset < lookahead; offset += 1) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const day = cursor.getUTCDate();
    const weekday = cursor.getUTCDay();
    cursor.setUTCDate(day + 1);

    if (!spec.months.includes(month)) continue;
    if (!spec.daysOfMonth.includes(day)) continue;
    if (!spec.daysOfWeek.includes(weekday)) continue;
    const found = firstOccurrenceOnDay(spec, { year, month, day }, after, timeZone);
    if (found !== null) return found;
  }
  return null;
}

/** 年份-月-日 后面必须跟 T/空格 + 时分（日期单写不接受）。 */
const SCHEDULE_INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?([Zz]|[+-]\d{2}:?\d{2})?$/u;

/** ISO 偏移（`Z` / `±HH:MM` / `±HHMM`）→ 毫秒。 */
function parseOffsetMs(text: string): number | undefined {
  if (text === 'Z' || text === 'z') return 0;
  const sign = text.startsWith('-') ? -1 : 1;
  const body = text.slice(1).replace(':', '');
  if (body.length !== 4) return undefined;
  const hours = Number.parseInt(body.slice(0, 2), 10);
  const minutes = Number.parseInt(body.slice(2, 4), 10);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return undefined;
  if (hours > 23 || minutes > 59) return undefined;
  return sign * (hours * MS_PER_HOUR + minutes * MS_PER_MINUTE);
}

/** 时间是否与墙钟的日历字段一致（UTC 视角；用于拒绝 2 月 30 日这类滚动的日期）。 */
function calendarMatches(instantMs: number, wall: WallClock): boolean {
  const date = new Date(instantMs);
  return (
    date.getUTCFullYear() === wall.year && date.getUTCMonth() + 1 === wall.month && date.getUTCDate() === wall.day
  );
}

/**
 * 解析调度用的时刻文本：
 * - 带偏移的 ISO：`2026-12-05T08:30:00+08:00`、`2026-12-05T08:30Z`；
 * - 本地墙钟：`YYYY-MM-DDTHH:mm(:ss)`，按 `timeZone` 解释（跳空 → undefined，重复取较早）。
 *
 * 其他写法（只写日期、无 T 的 time-only 等）一律返回 undefined。
 */
export function parseScheduleInstant(text: string, timeZone: string): number | undefined {
  const match = SCHEDULE_INSTANT_PATTERN.exec(text.trim());
  if (match === null) return undefined;
  const [, yearText = '', monthText = '', dayText = '', hourText = '', minuteText = '', secondText, fractionText, offsetText] =
    match;

  const wall: WallClock = {
    year: Number.parseInt(yearText, 10),
    month: Number.parseInt(monthText, 10),
    day: Number.parseInt(dayText, 10),
    hour: Number.parseInt(hourText, 10),
    minute: Number.parseInt(minuteText, 10),
    second: secondText === undefined ? 0 : Number.parseInt(secondText, 10),
  };
  const second = wall.second ?? 0;
  if (!isPlausibleWall(wall, second)) return undefined;
  const millisecond = fractionText === undefined ? 0 : Number.parseInt(fractionText.padEnd(3, '0'), 10);

  if (offsetText === undefined) {
    const instant = zonedWallToInstant(wall, timeZone);
    return instant === undefined ? undefined : instant + millisecond;
  }

  const offsetMs = parseOffsetMs(offsetText);
  if (offsetMs === undefined) return undefined;
  const naive = utcFromWall(wall);
  if (!calendarMatches(naive, wall)) return undefined;
  return naive - offsetMs + millisecond;
}
