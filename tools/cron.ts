import { z } from "zod";
import { defineTool } from "executor:app";

// A record export publishes several tools from one file. Each key becomes a
// tool named `cron__<key>` in the catalog.

// ---------------------------------------------------------------------------
// Cron parsing (5-field: minute hour day-of-month month day-of-week)
// ---------------------------------------------------------------------------

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "dayOfMonth", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "dayOfWeek", min: 0, max: 6 },
] as const;

const MONTH_NAMES: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const DAY_NAMES: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

const ALIASES: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
};

interface ParsedField {
  readonly values: ReadonlySet<number>;
  readonly wildcard: boolean;
  readonly text: string;
}

class CronError extends Error {}

const resolveName = (token: string, field: (typeof FIELDS)[number]): string => {
  const lower = token.toLowerCase();
  if (field.name === "month" && lower in MONTH_NAMES) return String(MONTH_NAMES[lower]);
  if (field.name === "dayOfWeek" && lower in DAY_NAMES) return String(DAY_NAMES[lower]);
  return token;
};

const parseField = (raw: string, field: (typeof FIELDS)[number]): ParsedField => {
  const values = new Set<number>();
  let wildcard = false;

  for (const part of raw.split(",")) {
    const [rangePart, stepPart, ...extra] = part.split("/");
    if (extra.length > 0 || rangePart === undefined || rangePart === "") {
      throw new CronError(`invalid ${field.name} segment "${part}"`);
    }
    const step = stepPart === undefined ? 1 : Number.parseInt(stepPart, 10);
    if (!Number.isInteger(step) || step < 1) {
      throw new CronError(`invalid step in ${field.name} segment "${part}"`);
    }

    let lo: number;
    let hi: number;
    if (rangePart === "*") {
      if (stepPart === undefined && raw === "*") wildcard = true;
      lo = field.min;
      hi = field.max;
    } else {
      const [loRaw, hiRaw, ...rangeExtra] = rangePart.split("-");
      if (rangeExtra.length > 0 || loRaw === undefined || loRaw === "") {
        throw new CronError(`invalid ${field.name} segment "${part}"`);
      }
      lo = Number.parseInt(resolveName(loRaw, field), 10);
      hi = hiRaw === undefined ? lo : Number.parseInt(resolveName(hiRaw, field), 10);
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) {
        throw new CronError(`invalid ${field.name} segment "${part}"`);
      }
    }

    // dayOfWeek 7 is an alias for Sunday in most cron dialects.
    if (field.name === "dayOfWeek") {
      if (lo === 7) lo = 0;
      if (hi === 7) hi = 0 === lo && hi === 7 ? 0 : hi === 7 ? 6 : hi;
    }
    if (lo < field.min || hi > field.max || lo > hi) {
      throw new CronError(
        `${field.name} segment "${part}" is outside ${field.min}-${field.max}`,
      );
    }
    for (let v = lo; v <= hi; v += step) values.add(v);
  }

  if (values.size === 0) throw new CronError(`empty ${field.name} field`);
  return { values, wildcard, text: raw };
};

interface ParsedCron {
  readonly minute: ParsedField;
  readonly hour: ParsedField;
  readonly dayOfMonth: ParsedField;
  readonly month: ParsedField;
  readonly dayOfWeek: ParsedField;
  readonly normalized: string;
}

const parseCron = (expression: string): ParsedCron => {
  const trimmed = expression.trim().toLowerCase();
  const expanded = ALIASES[trimmed] ?? trimmed;
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) {
    throw new CronError(
      `expected 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}`,
    );
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = FIELDS.map((field, i) =>
    parseField(parts[i]!, field),
  );
  return {
    minute: minute!,
    hour: hour!,
    dayOfMonth: dayOfMonth!,
    month: month!,
    dayOfWeek: dayOfWeek!,
    normalized: expanded,
  };
};

// ---------------------------------------------------------------------------
// English description
// ---------------------------------------------------------------------------

const MONTH_LABELS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DAY_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const two = (n: number): string => String(n).padStart(2, "0");

const listValues = (values: ReadonlySet<number>, label: (n: number) => string): string => {
  const sorted = [...values].sort((a, b) => a - b).map(label);
  if (sorted.length === 1) return sorted[0]!;
  if (sorted.length === 2) return `${sorted[0]} and ${sorted[1]}`;
  return `${sorted.slice(0, -1).join(", ")}, and ${sorted.at(-1)}`;
};

const describeCron = (cron: ParsedCron): string => {
  const stepMatch = cron.minute.text.match(/^\*\/(\d+)$/);
  const time =
    cron.minute.wildcard && cron.hour.wildcard
      ? "every minute"
      : stepMatch && cron.hour.wildcard
        ? `every ${stepMatch[1]} minutes`
        : cron.hour.wildcard
          ? `at minute ${listValues(cron.minute.values, String)} of every hour`
          : cron.minute.values.size <= 3 && cron.hour.values.size <= 3
            ? `at ${[...cron.hour.values]
                .sort((a, b) => a - b)
                .flatMap((h) =>
                  [...cron.minute.values].sort((a, b) => a - b).map((m) => `${two(h)}:${two(m)}`),
                )
                .join(", ")}`
            : "at several times per day";

  const clauses: string[] = [time];
  if (!cron.dayOfMonth.wildcard) {
    clauses.push(`on day ${listValues(cron.dayOfMonth.values, String)} of the month`);
  }
  if (!cron.dayOfWeek.wildcard) {
    clauses.push(`on ${listValues(cron.dayOfWeek.values, (d) => DAY_LABELS[d]!)}`);
  }
  if (!cron.month.wildcard) {
    clauses.push(`in ${listValues(cron.month.values, (m) => MONTH_LABELS[m - 1]!)}`);
  }
  return `Runs ${clauses.join(", ")} (UTC).`;
};

// ---------------------------------------------------------------------------
// Next occurrences (UTC). dayOfMonth/dayOfWeek follow standard cron OR
// semantics: when both are restricted, a timestamp matching either fires.
// ---------------------------------------------------------------------------

const matches = (cron: ParsedCron, date: Date): boolean => {
  if (!cron.minute.values.has(date.getUTCMinutes())) return false;
  if (!cron.hour.values.has(date.getUTCHours())) return false;
  if (!cron.month.values.has(date.getUTCMonth() + 1)) return false;
  const domMatch = cron.dayOfMonth.values.has(date.getUTCDate());
  const dowMatch = cron.dayOfWeek.values.has(date.getUTCDay());
  if (!cron.dayOfMonth.wildcard && !cron.dayOfWeek.wildcard) return domMatch || dowMatch;
  return domMatch && dowMatch;
};

const nextOccurrences = (cron: ParsedCron, from: Date, count: number): Date[] => {
  const out: Date[] = [];
  const cursor = new Date(from.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  // Four years of minutes bounds the scan; anything sparser than that
  // (e.g. Feb 30) simply never matches.
  const limit = 4 * 366 * 24 * 60;
  for (let i = 0; i < limit && out.length < count; i += 1) {
    if (matches(cron, cursor)) out.push(new Date(cursor.getTime()));
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }
  return out;
};

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

const Expression = z
  .string()
  .min(1)
  .max(200)
  .describe('A 5-field cron expression ("*/15 9-17 * * mon-fri") or an alias like "@daily"');

export default {
  describe: defineTool({
    description:
      "Parse a cron expression and explain in plain English when it fires. Supports 5-field expressions, ranges, steps, lists, month/day names, and @aliases.",
    input: z.object({ expression: Expression }),
    output: z.object({
      normalized: z.string().describe("The expression with aliases expanded"),
      description: z.string(),
      fields: z.object({
        minute: z.string(),
        hour: z.string(),
        dayOfMonth: z.string(),
        month: z.string(),
        dayOfWeek: z.string(),
      }),
    }),
    annotations: { readOnly: true },
    async handler(input) {
      const cron = parseCron(input.expression);
      return {
        normalized: cron.normalized,
        description: describeCron(cron),
        fields: {
          minute: cron.minute.text,
          hour: cron.hour.text,
          dayOfMonth: cron.dayOfMonth.text,
          month: cron.month.text,
          dayOfWeek: cron.dayOfWeek.text,
        },
      };
    },
  }),

  next: defineTool({
    description:
      "Compute the next N run times of a cron expression after a given UTC instant.",
    input: z.object({
      expression: Expression,
      from: z
        .string()
        .datetime({ offset: true })
        .describe("ISO 8601 instant to search from, e.g. 2026-07-09T00:00:00Z"),
      count: z.number().int().min(1).max(50).default(5),
    }),
    output: z.object({
      description: z.string(),
      runs: z
        .array(z.string())
        .describe("ISO 8601 UTC timestamps of the next occurrences, in order"),
    }),
    annotations: { readOnly: true },
    async handler(input) {
      const cron = parseCron(input.expression);
      const runs = nextOccurrences(cron, new Date(input.from), input.count);
      return {
        description: describeCron(cron),
        runs: runs.map((d) => d.toISOString()),
      };
    },
  }),
};
