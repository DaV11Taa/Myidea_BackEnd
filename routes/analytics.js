const express = require("express");
const { readPeriod, summary, salesByDay, topProducts, statusCounts, change } = require("../utils/analytics");

const router = express.Router();

// GET /api/admin/analytics → everything the dashboard shows, in one answer
// Optional: ?from=2026-11-05&to=2026-12-04 (Tbilisi days, both included). Default: the last 30 days.
router.get("/", async (req, res) => {
	const period = readPeriod(req.query);

	// Five database questions at the same time instead of one after another
	const [now, before, days, top, statuses] = await Promise.all([
		summary(period.start, period.end),
		summary(period.previous.start, period.previous.end),
		salesByDay(period),
		topProducts(period.start, period.end),
		statusCounts(period.start, period.end),
	]);

	res.json({
		period: { from: period.from, to: period.to, days: period.days.length },
		previous: { from: period.previous.from, to: period.previous.to },
		summary: now,
		// How each number moved against the period just before, in %
		changes: {
			revenue: change(now.revenue, before.revenue),
			orders: change(now.orders, before.orders),
			averageOrder: change(now.averageOrder, before.averageOrder),
			newCustomers: change(now.newCustomers, before.newCustomers),
		},
		salesByDay: days,
		topProducts: top,
		statuses,
	});
});

module.exports = router;
