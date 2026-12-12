const { escapeRegex } = require("./list");
const { startOfDay, addDays } = require("./time");

// The orders the admin can pick. Anything else falls back to "newest".
const ORDER_SORTS = {
	newest: { createdAt: -1 },
	oldest: { createdAt: 1 },
	"total-desc": { total: -1 },
	"total-asc": { total: 1 },
};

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

	// Days are Tbilisi days (utils/time.js), even on a server that runs on UTC
	if (from !== undefined && from !== "") {
		const start = startOfDay(from);
		if (!start) throw badRequest("from must be a date like 2026-12-01");
		filter.createdAt = { $gte: start };
	}
	if (to !== undefined && to !== "") {
		if (!startOfDay(to)) throw badRequest("to must be a date like 2026-12-31");
		// "to the 31st" means up to the END of the 31st: the start of the next day
		filter.createdAt = { ...filter.createdAt, $lt: startOfDay(addDays(to, 1)) };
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

module.exports = { ORDER_SORTS, orderFilter, orderSort, orderNumber, badRequest };
