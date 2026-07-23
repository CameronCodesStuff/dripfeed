// Converts "post at HH:MM in the user's timezone" into a concrete UTC
// instant, without pulling in a date library. Good to within a minute or two
// around DST transitions, which is fine for a "post once a day" feature.

function getZonedParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return {
    y: +parts.year,
    m: +parts.month,
    d: +parts.day,
    hh: parts.hour === "24" ? 0 : +parts.hour,
    mm: +parts.minute,
  };
}

function zonedTimeToUtc(y, m, d, hh, mm, timeZone) {
  let guess = Date.UTC(y, m - 1, d, hh, mm, 0);
  for (let i = 0; i < 2; i++) {
    const asZoned = getZonedParts(new Date(guess), timeZone);
    const diff =
      Date.UTC(asZoned.y, asZoned.m - 1, asZoned.d, asZoned.hh, asZoned.mm, 0) -
      Date.UTC(y, m - 1, d, hh, mm, 0);
    guess -= diff;
  }
  return new Date(guess);
}

// dailyPostTime: "HH:MM" 24h, timezone: IANA string e.g. "Pacific/Auckland"
function computeNextPostAt(dailyPostTime, timezone, from = new Date()) {
  const [hh, mm] = dailyPostTime.split(":").map(Number);
  const nowParts = getZonedParts(from, timezone);
  let candidate = zonedTimeToUtc(nowParts.y, nowParts.m, nowParts.d, hh, mm, timezone);
  if (candidate.getTime() <= from.getTime()) {
    candidate = new Date(candidate.getTime() + 24 * 3600 * 1000);
  }
  return candidate;
}

module.exports = { computeNextPostAt };
