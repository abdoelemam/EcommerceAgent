export const MAX_DATE_RANGE_DAYS = 366;
export const DEFAULT_TIMEZONE = "Africa/Cairo";

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;
const TIMEZONE_RE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function isValidCalendarDate(year: number, month: number, day: number): boolean {
    if (year < 2000 || year > 2100) return false;
    if (month < 1 || month > 12) return false;
    if (day < 1 || day > 31) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    );
}

export function isValidDateOnly(value: string): boolean {
    const match = DATE_ONLY_RE.exec(value);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    return isValidCalendarDate(year, month, day);
}

export function isValidDateTime(value: string): boolean {
    const match = DATE_TIME_RE.exec(value);
    if (!match) return false;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] === undefined ? 0 : Number(match[6]);

    if (!isValidCalendarDate(year, month, day)) return false;
    if (hour > 23 || minute > 59 || second > 59) return false;

    const offset = match[8];
    if (offset && offset !== "Z") {
        const offsetHours = Number(offset.slice(1, 3));
        const offsetMinutes = Number(offset.slice(4, 6));
        if (offsetHours > 14 || offsetMinutes > 59) return false;
    }

    return Number.isFinite(Date.parse(value));
}

export function isValidFilterDate(value: string): boolean {
    return isValidDateOnly(value) || isValidDateTime(value);
}

/**
 * Parses a validated date filter.
 * Date-only values are UTC boundaries:
 *  - "start" => 00:00:00.000Z
 *  - "end"   => 23:59:59.999Z
 * Full ISO-8601 datetimes must include a timezone and are used exactly.
 */
export function parseFilterDate(
    value: string,
    boundary: "start" | "end"
): Date | null {
    const dateOnly = DATE_ONLY_RE.exec(value);
    if (dateOnly) {
        const year = Number(dateOnly[1]);
        const month = Number(dateOnly[2]);
        const day = Number(dateOnly[3]);
        if (!isValidCalendarDate(year, month, day)) return null;
        const start = Date.UTC(year, month - 1, day);
        return new Date(boundary === "end" ? start + 86_399_999 : start);
    }

    if (!isValidDateTime(value)) return null;
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

export function validateDateRange(from: Date, to: Date): string | null {
    if (from.getTime() > to.getTime()) {
        return "`from` must be before or equal to `to`";
    }
    if (to.getTime() - from.getTime() > MAX_DATE_RANGE_DAYS * 86_400_000) {
        return `Date range must not exceed ${MAX_DATE_RANGE_DAYS} days`;
    }
    return null;
}

export function isValidTimezone(timezone: string): boolean {
    if (timezone.length > 64 || !TIMEZONE_RE.test(timezone)) return false;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
        return true;
    } catch {
        return false;
    }
}

function getFormatter(timezone: string): Intl.DateTimeFormat {
    let formatter = formatterCache.get(timezone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat("en-US", {
            timeZone: timezone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
        });
        formatterCache.set(timezone, formatter);
    }
    return formatter;
}

interface ZonedParts {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
}

function getZonedParts(date: Date, timezone: string): ZonedParts {
    const parts = getFormatter(timezone).formatToParts(date);
    const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
        const part = parts.find((candidate) => candidate.type === type);
        return part ? Number(part.value) : 0;
    };
    return {
        year: lookup("year"),
        month: lookup("month"),
        day: lookup("day"),
        hour: lookup("hour") % 24,
        minute: lookup("minute"),
        second: lookup("second"),
    };
}

/**
 * Converts a wall-clock date/time in an IANA timezone to the corresponding
 * UTC instant. Iterates twice to converge across DST transitions.
 */
function zonedDateTimeToUtc(
    year: number,
    month: number,
    day: number,
    hour: number,
    minute: number,
    second: number,
    timezone: string
): Date {
    const targetWallClock = Date.UTC(year, month - 1, day, hour, minute, second);
    let utc = targetWallClock;

    for (let index = 0; index < 4; index += 1) {
        const parts = getZonedParts(new Date(utc), timezone);
        const observedWallClock = Date.UTC(
            parts.year,
            parts.month - 1,
            parts.day,
            parts.hour,
            parts.minute,
            parts.second
        );
        const offset = observedWallClock - utc;
        const next = targetWallClock - offset;
        if (next === utc) break;
        utc = next;
    }

    return new Date(utc);
}

/**
 * Returns [startUtc, endUtc) for a calendar day (YYYY-MM-DD) in a timezone.
 * `end` is exclusive and equals midnight of the following local day.
 */
export function getZonedDayRange(
    date: string,
    timezone: string
): { start: Date; end: Date } {
    const match = DATE_ONLY_RE.exec(date);
    if (!match || !isValidDateOnly(date)) {
        throw new Error("Invalid date");
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    const start = zonedDateTimeToUtc(year, month, day, 0, 0, 0, timezone);
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    const end = zonedDateTimeToUtc(
        next.getUTCFullYear(),
        next.getUTCMonth() + 1,
        next.getUTCDate(),
        0,
        0,
        0,
        timezone
    );

    return { start, end };
}
