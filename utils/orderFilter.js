const { escapeRegex } = require("./list");

// The orders the admin can pick. Anything else falls back to "newest".
const ORDER_SORTS = {
	newest: { createdAt: -1 },
	oldest: { createdAt: 1 },
	"total-desc": { total: -1 },
	"total-asc": { total: 1 },
};

// "2026-12-04" → a Date at the start of that day, or null if it is not a date
function toDay(value) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return null;
	const day = new Date(`${value}T00:00:00`);
	return Number.isNaN(day.getTime()) ? null : day;
}

// The order number people see is the last 6 characters of the id, in capitals: #0A1B2C
function orderNumber(order) {
	return String(order._id).slice(-6).toUpperCase();
}

// ?status ?search ?from ?to → a MongoDB filter.
// The list, the export and anything else that shows "these orders" use this one function,
// so the file you download always holds exactly the orders on the screen.
function orderFilter(query) {
	const { status, search, from, to } = query;
	const filter = {};

	if (status) filter.status = status;

	const text = String(search ?? "").trim();
	if (text) {
		const either = [{ email: { $regex: escapeRegex(text), $options: "i" } }];
		// "0a1b2c" or "#0A1B2C": also look for an order whose id ENDS with these characters
		const hex = text.replace(/^#/, "").toLowerCase();
		if (/^[0-9a-f]{1,24}$/.test(hex)) {
			either.push({ $expr: { $regexMatch: { input: { $toString: "$_id" }, regex: `${hex}$` } } });
		}
		filter.$or = either;
	}

	if (from !== undefined && from !== "") {
		const start = toDay(from);
		if (!start) throw badRequest("from must be a date like 2026-12-01");
		filter.createdAt = { $gte: start };
	}
	if (to !== undefined && to !== "") {
		const end = toDay(to);
		if (!end) throw badRequest("to must be a date like 2026-12-31");
		end.setDate(end.getDate() + 1); // "to the 31st" means up to the END of the 31st
		filter.createdAt = { ...filter.createdAt, $lt: end };
	}
	return filter;
}

function orderSort(sort) {
	return ORDER_SORTS[sort] || ORDER_SORTS.newest;
}

// An error the error handler turns into a 400 with this message
function badRequest(message) {
	const err = new Error(message);
	err.status = 400;
	return err;
}

module.exports = { ORDER_SORTS, orderFilter, orderSort, orderNumber, toDay };
