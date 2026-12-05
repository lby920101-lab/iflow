import { describe, expect, it } from 'vitest';
import {
  CRON_MAX_LOOKAHEAD_DAYS,
  isInWorkWindow,
  localDateTime,
  nextCronOccurrence,
  nextWorkWindowOpenAt,
  parseCron,
  parseScheduleInstant,
  zoneOffsetMs,
  zonedWallToInstant,
  type WorkWindowSpec,
} from '../src/time.js';

const SH = 'Asia/Shanghai';
const NY = 'America/New_York';

/** 上海（UTC+8，1991 年后无夏令时）的本地墙钟 → 瞬时。 */
function shanghai(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute, second) - 8 * 3_600_000;
}

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7] as const;

describe('localDateTime / zoneOffsetMs', () => {
  it('reads the local wall clock and derives the ISO weekday', () => {
    const instant = shanghai(2026, 1, 5, 9, 30, 15); // 2026-01-05 是周一
    expect(localDateTime(instant, SH)).toEqual({
      year: 2026,
      month: 1,
      day: 5,
      hour: 9,
      minute: 30,
      second: 15,
      weekday: 1,
    });
    expect(localDateTime(shanghai(2026, 1, 4, 0, 0, 0), SH).weekday).toBe(7); // 周日
    expect(localDateTime(shanghai(2026, 1, 10, 23, 59, 59), SH).weekday).toBe(6); // 周六
  });

  it('reports the zone offset as local minus UTC', () => {
    expect(zoneOffsetMs(shanghai(2026, 1, 5, 9, 0, 0), SH)).toBe(8 * 3_600_000);
    expect(zoneOffsetMs(Date.UTC(2026, 0, 5, 0, 0, 0), SH)).toBe(8 * 3_600_000);
    expect(zoneOffsetMs(Date.UTC(2026, 0, 15, 12, 0, 0), NY)).toBe(-5 * 3_600_000); // EST
  });
});

describe('zonedWallToInstant', () => {
  it('round-trips a plain wall clock in Asia/Shanghai', () => {
    expect(zonedWallToInstant({ year: 2026, month: 1, day: 5, hour: 9, minute: 0 }, SH)).toBe(
      shanghai(2026, 1, 5, 9, 0, 0),
    );
    expect(zonedWallToInstant({ year: 2026, month: 1, day: 5, hour: 9, minute: 0, second: 30 }, SH)).toBe(
      shanghai(2026, 1, 5, 9, 0, 30),
    );
  });

  it('rejects non-existent wall clocks (Feb 30) and out-of-range fields', () => {
    expect(zonedWallToInstant({ year: 2026, month: 2, day: 30, hour: 0, minute: 0 }, SH)).toBeUndefined();
    expect(zonedWallToInstant({ year: 2026, month: 13, day: 1, hour: 0, minute: 0 }, SH)).toBeUndefined();
    expect(zonedWallToInstant({ year: 2026, month: 1, day: 1, hour: 24, minute: 0 }, SH)).toBeUndefined();
    expect(zonedWallToInstant({ year: 2026, month: 1, day: 1, hour: 0, minute: 0 }, 'Mars/Olympus')).toBeUndefined();
  });

  it('returns undefined for the DST gap (America/New_York 2026-03-08 02:30)', () => {
    expect(zonedWallToInstant({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, NY)).toBeUndefined();
  });

  it('takes the earlier instant for a repeated wall clock (2026-11-01 01:30 = EDT, UTC-4)', () => {
    const ambiguous = zonedWallToInstant({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, NY);
    if (ambiguous === undefined) throw new Error('2026-11-01T01:30 在纽约应当存在（重复时刻）');
    expect(ambiguous).toBe(Date.UTC(2026, 10, 1, 5, 30)); // EDT
    expect(new Date(ambiguous).toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(zoneOffsetMs(ambiguous, NY)).toBe(-4 * 3_600_000);
    expect(localDateTime(ambiguous, NY)).toMatchObject({ month: 11, day: 1, hour: 1, minute: 30, weekday: 7 });
    // 不能取到 EST 那一次（06:30Z）
    expect(ambiguous).not.toBe(Date.UTC(2026, 10, 1, 6, 30));
  });
});

describe('isInWorkWindow: 23:59 -> 00:00 boundaries', () => {
  const firstMinute: WorkWindowSpec = { weekdays: EVERY_DAY, startMin: 0, endMin: 1 };

  it('hits 00:00:30 and misses 23:59:30 for [00:00, 00:01)', () => {
    expect(isInWorkWindow(shanghai(2026, 1, 5, 0, 0, 30), firstMinute, SH)).toBe(true);
    expect(isInWorkWindow(shanghai(2026, 1, 5, 23, 59, 30), firstMinute, SH)).toBe(false);
    // endMin 是开区间：00:01:00 不再命中
    expect(isInWorkWindow(shanghai(2026, 1, 5, 0, 1, 0), firstMinute, SH)).toBe(false);
  });

  it('treats weekdays as the start day for an overnight window', () => {
    // [23:59, 00:01) 跨天，只有周一起始
    const overnight: WorkWindowSpec = { weekdays: [1], startMin: 23 * 60 + 59, endMin: 1 };
    expect(isInWorkWindow(shanghai(2026, 1, 5, 23, 59, 30), overnight, SH)).toBe(true); // 周一 23:59:30
    expect(isInWorkWindow(shanghai(2026, 1, 6, 0, 0, 30), overnight, SH)).toBe(true); // 周二 00:00:30，周一起始
    expect(isInWorkWindow(shanghai(2026, 1, 7, 0, 0, 30), overnight, SH)).toBe(false); // 周三 00:00:30，周二起始
    expect(isInWorkWindow(shanghai(2026, 1, 6, 23, 59, 30), overnight, SH)).toBe(false); // 周二 23:59:30，周二起始
    expect(isInWorkWindow(shanghai(2026, 1, 6, 0, 1, 0), overnight, SH)).toBe(false); // 开区间终点
  });
});

describe('isInWorkWindow: weekends', () => {
  const workday: WorkWindowSpec = { weekdays: [1, 2, 3, 4, 5], startMin: 9 * 60, endMin: 17 * 60 };

  it('misses Saturday and hits Friday', () => {
    expect(isInWorkWindow(shanghai(2026, 1, 10, 10, 0, 0), workday, SH)).toBe(false); // 周六
    expect(isInWorkWindow(shanghai(2026, 1, 11, 10, 0, 0), workday, SH)).toBe(false); // 周日
    expect(isInWorkWindow(shanghai(2026, 1, 9, 10, 0, 0), workday, SH)).toBe(true); // 周五
    expect(isInWorkWindow(shanghai(2026, 1, 9, 8, 59, 0), workday, SH)).toBe(false);
  });

  it('returns next Monday morning from Friday evening', () => {
    expect(nextWorkWindowOpenAt(shanghai(2026, 1, 9, 18, 0, 0), [workday], SH)).toBe(shanghai(2026, 1, 12, 9, 0, 0));
    // 周六、周日点查也是下周一
    expect(nextWorkWindowOpenAt(shanghai(2026, 1, 10, 10, 0, 0), [workday], SH)).toBe(shanghai(2026, 1, 12, 9, 0, 0));
  });

  it('skips the current window when already inside it', () => {
    // 周一 10:00 已在窗口内 → 下一次开启是周二 09:00
    expect(nextWorkWindowOpenAt(shanghai(2026, 1, 5, 10, 0, 0), [workday], SH)).toBe(shanghai(2026, 1, 6, 9, 0, 0));
  });

  it('returns null when nothing opens within 14 days', () => {
    expect(nextWorkWindowOpenAt(shanghai(2026, 1, 5, 10, 0, 0), [], SH)).toBeNull();
    expect(
      nextWorkWindowOpenAt(shanghai(2026, 1, 5, 10, 0, 0), [{ weekdays: [], startMin: 0, endMin: 60 }], SH),
    ).toBeNull();
  });
});

describe('isInWorkWindow: overnight 23:00 -> 07:00', () => {
  const night: WorkWindowSpec = { weekdays: EVERY_DAY, startMin: 23 * 60, endMin: 7 * 60 };

  it('hits the start day 23:30, the next day 02:00, and misses 08:00', () => {
    expect(isInWorkWindow(shanghai(2026, 1, 5, 23, 30, 0), night, SH)).toBe(true);
    expect(isInWorkWindow(shanghai(2026, 1, 6, 2, 0, 0), night, SH)).toBe(true);
    expect(isInWorkWindow(shanghai(2026, 1, 6, 8, 0, 0), night, SH)).toBe(false);
    expect(isInWorkWindow(shanghai(2026, 1, 5, 8, 0, 0), night, SH)).toBe(false);
    expect(isInWorkWindow(shanghai(2026, 1, 6, 6, 59, 59), night, SH)).toBe(true);
    expect(isInWorkWindow(shanghai(2026, 1, 6, 7, 0, 0), night, SH)).toBe(false);
  });
});

describe('nextWorkWindowOpenAt: month/year rollover', () => {
  const midnight: WorkWindowSpec = { weekdays: EVERY_DAY, startMin: 0, endMin: 30 };

  it('rolls from 2026-12-31 23:59 to 2027-01-01 00:00', () => {
    const next = nextWorkWindowOpenAt(shanghai(2026, 12, 31, 23, 59, 0), [midnight], SH);
    expect(next).toBe(shanghai(2027, 1, 1, 0, 0, 0));
    if (next === null) throw new Error('应当找到 2027-01-01 00:00 的窗口');
    expect(localDateTime(next, SH)).toMatchObject({ year: 2027, month: 1, day: 1, hour: 0, minute: 0 });
  });
});

describe('parseCron', () => {
  it('parses */n, lists and ranges', () => {
    const quarter = parseCron('*/15 * * * *');
    expect(quarter.minutes).toEqual([0, 15, 30, 45]);
    expect(quarter.hours).toHaveLength(24);
    expect(quarter.daysOfMonth).toHaveLength(31);
    expect(quarter.months).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(quarter.daysOfWeek).toEqual([0, 1, 2, 3, 4, 5, 6]);

    expect(parseCron('0 9 * * 1-5').daysOfWeek).toEqual([1, 2, 3, 4, 5]);
    expect(parseCron('0,30 8-10/2 * * *').hours).toEqual([8, 10]);
    expect(parseCron('0,30 8-10/2 * * *').minutes).toEqual([0, 30]);
    expect(parseCron('0 0 1 1 *').daysOfMonth).toEqual([1]);
  });

  it('normalizes Sundays: 0 and 7 are the same', () => {
    expect(parseCron('0 12 * * 0').daysOfWeek).toEqual([0]);
    expect(parseCron('0 12 * * 7').daysOfWeek).toEqual([0]);
    expect(parseCron('0 12 * * 5-7').daysOfWeek).toEqual([0, 5, 6]);
  });

  it('throws with the offending section in the message', () => {
    expect(() => parseCron('*/15 * * *')).toThrow(/5 段/u);
    expect(() => parseCron('60 * * * *')).toThrow(/「分」/u);
    expect(() => parseCron('* 24 * * *')).toThrow(/「时」/u);
    expect(() => parseCron('0 0 0 * *')).toThrow(/「日」/u);
    expect(() => parseCron('0 0 * 13 *')).toThrow(/「月」/u);
    expect(() => parseCron('0 0 * * 8')).toThrow(/「周」/u);
    expect(() => parseCron('a b c d e')).toThrow(/「分」/u);
    expect(() => parseCron('*/0 * * * *')).toThrow(/步长/u);
    expect(() => parseCron('5-3 * * * *')).toThrow(/「分」/u);
    expect(() => parseCron('5/15 * * * *')).toThrow(/步长/u);
    expect(() => parseCron('')).toThrow(/5 段/u);
  });
});

describe('nextCronOccurrence', () => {
  it('every 15 minutes', () => {
    const spec = parseCron('*/15 * * * *');
    expect(nextCronOccurrence(spec, shanghai(2026, 1, 5, 10, 7, 0), SH)).toBe(shanghai(2026, 1, 5, 10, 15, 0));
    // 严格大于：正好落在触发点上要取下一次
    expect(nextCronOccurrence(spec, shanghai(2026, 1, 5, 10, 15, 0), SH)).toBe(shanghai(2026, 1, 5, 10, 30, 0));
    expect(nextCronOccurrence(spec, shanghai(2026, 1, 5, 23, 59, 0), SH)).toBe(shanghai(2026, 1, 6, 0, 0, 0));
  });

  it('weekdays 09:00 skips the weekend', () => {
    const spec = parseCron('0 9 * * 1-5');
    expect(nextCronOccurrence(spec, shanghai(2026, 1, 9, 10, 0, 0), SH)).toBe(shanghai(2026, 1, 12, 9, 0, 0));
    expect(nextCronOccurrence(spec, shanghai(2026, 1, 10, 10, 0, 0), SH)).toBe(shanghai(2026, 1, 12, 9, 0, 0));
  });

  it('daily 02:30', () => {
    const spec = parseCron('30 2 * * *');
    expect(nextCronOccurrence(spec, shanghai(2026, 1, 5, 3, 0, 0), SH)).toBe(shanghai(2026, 1, 6, 2, 30, 0));
    expect(nextCronOccurrence(spec, shanghai(2026, 1, 5, 1, 0, 0), SH)).toBe(shanghai(2026, 1, 5, 2, 30, 0));
  });

  it('Sunday noon: 0 and 7 agree', () => {
    expect(nextCronOccurrence(parseCron('0 12 * * 7'), shanghai(2026, 1, 10, 12, 0, 0), SH)).toBe(
      shanghai(2026, 1, 11, 12, 0, 0),
    );
    expect(nextCronOccurrence(parseCron('0 12 * * 0'), shanghai(2026, 1, 10, 12, 0, 0), SH)).toBe(
      shanghai(2026, 1, 11, 12, 0, 0),
    );
    expect(nextCronOccurrence(parseCron('0 12 * * 0'), shanghai(2026, 1, 11, 12, 0, 0), SH)).toBe(
      shanghai(2026, 1, 18, 12, 0, 0),
    );
  });

  it('crosses the year for 0 0 1 1 *', () => {
    expect(nextCronOccurrence(parseCron('0 0 1 1 *'), shanghai(2026, 6, 1, 0, 0, 0), SH)).toBe(
      shanghai(2027, 1, 1, 0, 0, 0),
    );
  });

  it('ANDs day-of-month with day-of-week when both are restricted', () => {
    // 2026-02-13 是周五；OR 语义会先命中 01-13（周二）
    expect(nextCronOccurrence(parseCron('0 0 13 * 5'), shanghai(2026, 1, 1, 0, 0, 0), SH)).toBe(
      shanghai(2026, 2, 13, 0, 0, 0),
    );
    // 13 号且周一：2026 年首次是 04-13；OR 语义会先命中 01-05（周一）或 01-13（13 号）
    expect(nextCronOccurrence(parseCron('0 0 13 * 1'), shanghai(2026, 1, 1, 0, 0, 0), SH)).toBe(
      shanghai(2026, 4, 13, 0, 0, 0),
    );
  });

  it('returns null past maxDays and finds the leap day when given more days', () => {
    expect(CRON_MAX_LOOKAHEAD_DAYS).toBe(400);
    const spec = parseCron('0 0 29 2 *');
    expect(nextCronOccurrence(spec, shanghai(2026, 3, 1, 0, 0, 0), SH)).toBeNull();
    expect(nextCronOccurrence(spec, shanghai(2026, 3, 1, 0, 0, 0), SH, 800)).toBe(shanghai(2028, 2, 29, 0, 0, 0));
  });
});

describe('parseScheduleInstant', () => {
  it('accepts ISO with Z / +08:00 / -05:00 offsets', () => {
    expect(parseScheduleInstant('2026-12-05T00:30:00Z', SH)).toBe(Date.UTC(2026, 11, 5, 0, 30, 0));
    expect(parseScheduleInstant('2026-12-05T08:30:00+08:00', SH)).toBe(Date.UTC(2026, 11, 5, 0, 30, 0));
    expect(parseScheduleInstant('2026-12-05T08:30+08:00', SH)).toBe(Date.UTC(2026, 11, 5, 0, 30, 0));
    expect(parseScheduleInstant('2026-12-05T00:30:00-05:00', SH)).toBe(Date.UTC(2026, 11, 5, 5, 30, 0));
    expect(parseScheduleInstant('2026-12-05T00:30:00.500Z', SH)).toBe(Date.UTC(2026, 11, 5, 0, 30, 0, 500));
  });

  it('accepts a local wall clock in the given time zone', () => {
    expect(parseScheduleInstant('2026-12-05T08:30', SH)).toBe(Date.UTC(2026, 11, 5, 0, 30, 0));
    expect(parseScheduleInstant('2026-12-05T08:30:15', SH)).toBe(Date.UTC(2026, 11, 5, 0, 30, 15));
    // 同一墙钟在纽约被当成 EST（UTC-5）
    expect(parseScheduleInstant('2026-12-05T08:30:00', NY)).toBe(Date.UTC(2026, 11, 5, 13, 30, 0));
    // DST 跳空的墙钟不接受
    expect(parseScheduleInstant('2026-03-08T02:30:00', NY)).toBeUndefined();
  });

  it('rejects malformed or impossible input', () => {
    expect(parseScheduleInstant('', SH)).toBeUndefined();
    expect(parseScheduleInstant('not-a-date', SH)).toBeUndefined();
    expect(parseScheduleInstant('2026-12-05', SH)).toBeUndefined(); // 只写日期不接受
    expect(parseScheduleInstant('2026-13-01T00:00', SH)).toBeUndefined();
    expect(parseScheduleInstant('2026-02-30T00:00', SH)).toBeUndefined();
    expect(parseScheduleInstant('2026-12-05T24:00', SH)).toBeUndefined();
    expect(parseScheduleInstant('2026-12-05T08:30:00+99:00', SH)).toBeUndefined();
  });
});
