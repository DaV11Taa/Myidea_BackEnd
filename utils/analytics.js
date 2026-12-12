const Order = require("../models/Order");
const User = require("../models/User");
const { TIME_ZONE, startOfDay, dayOf, addDays } = require("./time");
const { badRequest } = require("./orderFilter");

// A sale = an order whose money we kept. Pending was never paid, cancelled was never paid or refunded.
const SOLD = ["paid", "shipped", "delivered"];

const DEFAULT_DAYS = 30;
const MAX_DAYS = 366;

// ?from=2026-11-05&to=2026-12-04 (both days included) → the period, and the same number of days just before it.
// Without them: the last 30 days, today included.
function readPeriod(query) {
	const to = query.to || dayOf(new Date());
	const from = query.from || addDays(to, -(DEFAULT_DAYS - 1));
	if (!startOfDay(from)) throw badRequest("from must be a date like 2026-12-01");
	if (!startOfDay(to)) throw badRequest("to must be a date like 2026-12-31");
	if (from > to) throw badRequest("from must be on or before to");

	const days = [];
	for (let day = from; day <= to; day = addDays(day, 1)) {
		days.push(day);
		if (days.length > MAX_DAYS) throw badRequest(`Pick at most ${MAX_DAYS} days`);
	}
	const previousTo = addDays(from, -1);
	const previousFrom = addDays(previousTo, -(days.length - 1));
	return {
		from, to, days,
		start: startOfDay(from), end: startOfDay(addDays(to, 1)), // end is the first moment AFTER the period
		previous: { from: previousFrom, to: previousTo, start: startOfDay(previousFrom), end: startOfDay(from) },
	};
}

// Sales in a time window: the money arrived (paidAt) between start and end
function soldBetween(start, end) {
	return { status: { $in: SOLD }, paidAt: { $gte: start, $lt: end } };
}

// The four numbers on top of the dashboard
async function summary(start, end) {
	const [row] = await Order.aggregate([
		{ $match: soldBetween(start, end) },
		{
			$group: {
				_id: null, // null = everything in ONE group
				revenue: { $sum: "$total" },
				orders: { $sum: 1 },
				pieces: { $sum: { $sum: "$items.quantity" } },
				buyers: { $addToSet: "$user" }, // a set: each customer once
			},
		},
		{ $project: { _id: 0, revenue: 1, orders: 1, pieces: 1, buyers: { $size: "$buyers" } } },
	]);
	const result = row || { revenue: 0, orders: 0, pieces: 0, buyers: 0 };
	result.revenue = round2(result.revenue);
	result.averageOrder = result.orders ? round2(result.revenue / result.orders) : 0;
	result.newCustomers = await User.countDocuments({ role: "customer", createdAt: { $gte: start, $lt: end } });
	return result;
}

// Revenue and orders for every day of the period, days without sales as 0
async function salesByDay(period) {
	const rows = await Order.aggregate([
		{ $match: soldBetween(period.start, period.end) },
		{
			$group: {
				// The day in TBILISI. Without timezone, a sale at 02:00 would count for the day before.
				_id: { $dateToString: { format: "%Y-%m-%d", date: "$paidAt", timezone: TIME_ZONE } },
				revenue: { $sum: "$total" },
				orders: { $sum: 1 },
			},
		},
	]);
	const byDay = new Map(rows.map((r) => [r._id, r]));
	return period.days.map((day) => ({
		day,
		revenue: round2(byDay.get(day)?.revenue || 0),
		orders: byDay.get(day)?.orders || 0,
	}));
}

// The best sellers: one row per product, from the order items
async function topProducts(start, end, limit = 5) {
	const rows = await Order.aggregate([
		{ $match: soldBetween(start, end) },
		{ $unwind: "$items" }, // one order with 3 items → 3 documents, one per item
		{
			$group: {
				_id: "$items.product",
				title: { $first: "$items.title" },
				pieces: { $sum: "$items.quantity" },
				revenue: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
			},
		},
		{ $sort: { revenue: -1, pieces: -1 } },
		{ $limit: limit },
	]);
	return rows.map((r) => ({ productId: r._id, title: r.title, pieces: r.pieces, revenue: round2(r.revenue) }));
}

// How many orders were created in the period, per status: shows what still needs work
async function statusCounts(start, end) {
	const rows = await Order.aggregate([
		{ $match: { createdAt: { $gte: start, $lt: end } } },
		{ $group: { _id: "$status", count: { $sum: 1 } } },
	]);
	const counts = { pending: 0, paid: 0, shipped: 0, delivered: 0, cancelled: 0 };
	for (const r of rows) counts[r._id] = r.count;
	return counts;
}

// 120 vs 100 → 20 (%). Nothing before → null: "new", not "+∞%"
function change(now, before) {
	if (!before) return null;
	return Math.round(((now - before) / before) * 1000) / 10;
}

function round2(n) {
	return Math.round(n * 100) / 100;
}

module.exports = { SOLD, readPeriod, soldBetween, summary, salesByDay, topProducts, statusCounts, change, round2 };
