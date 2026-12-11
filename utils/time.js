// The shop lives in Georgia, but the server may not: Vercel's clock runs on UTC.
// Every "which day is it?" question goes through this file, so the answer is always Tbilisi time.

const TIME_ZONE = process.env.TIME_ZONE || "Asia/Tbilisi";
// Georgia stays on UTC+4 all year (no summer time), so the offset never changes
const UTC_OFFSET = process.env.UTC_OFFSET || "+04:00";
const OFFSET_MS = (UTC_OFFSET.startsWith("-") ? -1 : 1) * (Number(UTC_OFFSET.slice(1, 3)) * 60 + Number(UTC_OFFSET.slice(4, 6))) * 60 * 1000;

// "2026-12-04" → the moment that day starts in the shop (2026-12-03 20:00 UTC), or null if it is not a date
function startOfDay(day) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) return null;
	const start = new Date(`${day}T00:00:00${UTC_OFFSET}`);
	return Number.isNaN(start.getTime()) ? null : start;
}

// A moment → the shop's day, "2026-12-04"
function dayOf(date) {
	return new Date(new Date(date).getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

// "2026-12-04", 1 → "2026-12-05" (and -1 → "2026-12-03")
function addDays(day, n) {
	const d = new Date(`${day}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}

// A moment → "2026-12-04 20:05", the shop's clock
function dateTimeText(date) {
	if (!date) return "";
	const shifted = new Date(new Date(date).getTime() + OFFSET_MS).toISOString();
	return `${shifted.slice(0, 10)} ${shifted.slice(11, 16)}`;
}

// Excel has no time zones: it shows a date's UTC numbers. So we give it the shop's clock time.
function shopClock(date) {
	return date ? new Date(new Date(date).getTime() + OFFSET_MS) : null;
}

module.exports = { TIME_ZONE, UTC_OFFSET, startOfDay, dayOf, addDays, dateTimeText, shopClock };
