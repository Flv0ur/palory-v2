export type TimeFormat = "12h" | "24h";

export function formatTime(
  dateOrTime: Date | string | null | undefined,
  timeFormat: TimeFormat
): string {
  if (!dateOrTime) return "";

  let date: Date;
  if (
    typeof dateOrTime === "string" &&
    /^([01]?\d|2[0-3]):[0-5]\d$/.test(dateOrTime)
  ) {
    const [hour, minute] = dateOrTime.split(":").map(Number);
    date = new Date(2000, 0, 1, hour, minute);
  } else {
    date =
      dateOrTime instanceof Date ? dateOrTime : new Date(dateOrTime);
  }
  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleTimeString([], {
    hour: timeFormat === "12h" ? "numeric" : "2-digit",
    minute: "2-digit",
    hourCycle: timeFormat === "12h" ? "h12" : "h23",
  });
}
