export function formatEuropeanDate(value: string | null | undefined): string {
  const raw = String(value ?? "");
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) return "—";
  if (raw.length > 10) return formatEuropeanDateTime(raw).split(" ")[0];
  return `${match[3]}-${match[2]}-${match[1]}`;
}

export function formatEuropeanDateTime(value: string | Date | null | undefined, timeZone = "Europe/London"): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("day")}-${part("month")}-${part("year")} ${part("hour")}:${part("minute")}`;
}

export function format24HourTime(value: string | null | undefined): string {
  const time = String(value ?? "");
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(time);
  return match ? `${match[1]}:${match[2]}` : time;
}

export function formatEuropeanServiceDateTime(date: string, time: string | null): string {
  if (time) return `${formatEuropeanDate(date)} ${format24HourTime(time)}`;
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(date)) return formatEuropeanDateTime(date);
  return formatEuropeanDate(date);
}
