const express = require("express");
const Order = require("../models/Order");
const { searchFilter, findList } = require("../utils/list");
const { NEXT_STATUS } = require("../utils/orders");

const router = express.Router();

// GET /api/admin/orders → all orders, newest first
// Optional: ?status=paid  ?search=email  ?page=1&limit=10
router.get("/", async (req, res) => {
	const filter = searchFilter(req.query.search, ["email"]);
	if (req.query.status) filter.status = req.query.status;
	res.json(await findList(req, Order, filter, { populate: ["user", "name email"] }));
});

// GET /api/admin/orders/:id → one order
router.get("/:id", async (req, res) => {
	const order = await Order.findById(req.params.id).populate("user", "name email");
	if (!order) return res.status(404).json({ message: "Order not found" });
	res.json(order);
});

// PATCH /api/admin/orders/:id/status → move an order one step: paid → shipped → delivered
// Body: { "status": "shipped" }
router.patch("/:id/status", async (req, res) => {
	const { status } = req.body || {};
	const order = await Order.findById(req.params.id);
	if (!order) return res.status(404).json({ message: "Order not found" });

	const allowed = NEXT_STATUS[order.status] || [];
	if (!allowed.includes(status)) {
		const message = allowed.length
			? `A ${order.status} order can only become ${allowed.join(" or ")}`
			: `A ${order.status} order cannot change any more`;
		return res.status(400).json({ message });
	}

	order.status = status;
	await order.save();
	res.json(order);
});

module.exports = router;
