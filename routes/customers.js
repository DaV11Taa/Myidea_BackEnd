const express = require("express");
const mongoose = require("mongoose");
const User = require("../models/User");
const Order = require("../models/Order");
const { searchFilter } = require("../utils/list");
const { SOLD, round2 } = require("../utils/analytics");

const router = express.Router();

const CUSTOMER_SORTS = {
	spent: { totalSpent: -1, _id: 1 },
	orders: { ordersCount: -1, _id: 1 },
	recent: { lastOrderAt: -1, _id: 1 },
	newest: { createdAt: -1, _id: 1 },
};

// GET /api/admin/customers → customers with what they bought
// Optional: ?search=name or email  ?sort=spent|orders|recent|newest  ?page=1&limit=10
router.get("/", async (req, res) => {
	const match = { role: "customer", ...searchFilter(req.query.search, ["name", "email"]) };
	const page = Math.max(1, parseInt(req.query.page, 10) || 1);
	const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

	const [items, total] = await Promise.all([
		User.aggregate([
			{ $match: match },
			// Bring each customer's orders along, like a JOIN in SQL
			{ $lookup: { from: Order.collection.name, localField: "_id", foreignField: "user", as: "orders" } },
			// Keep only the sales (no pending, no cancelled), then count and add them up
			{ $addFields: { sold: { $filter: { input: "$orders", cond: { $in: ["$$this.status", SOLD] } } } } },
			{
				$addFields: {
					ordersCount: { $size: "$sold" },
					totalSpent: { $sum: "$sold.total" },
					lastOrderAt: { $max: "$sold.paidAt" },
				},
			},
			{ $project: { orders: 0, sold: 0, passwordHash: 0 } }, // never send the password hash
			{ $sort: CUSTOMER_SORTS[req.query.sort] || CUSTOMER_SORTS.spent },
			{ $skip: (page - 1) * limit },
			{ $limit: limit },
		]),
		User.countDocuments(match),
	]);

	res.json({
		items: items.map((c) => ({ ...c, totalSpent: round2(c.totalSpent) })),
		total,
		page,
		pages: Math.max(1, Math.ceil(total / limit)),
	});
});

// GET /api/admin/customers/:id → one customer, every order, and their totals
router.get("/:id", async (req, res) => {
	if (!mongoose.isObjectIdOrHexString(req.params.id)) {
		return res.status(404).json({ message: "Customer not found" });
	}
	const customer = await User.findOne({ _id: req.params.id, role: "customer" }).select("-passwordHash");
	if (!customer) return res.status(404).json({ message: "Customer not found" });

	const orders = await Order.find({ user: customer._id }).sort({ createdAt: -1 });
	const sold = orders.filter((o) => SOLD.includes(o.status));
	const totalSpent = round2(sold.reduce((sum, o) => sum + o.total, 0));

	res.json({
		customer,
		stats: {
			ordersCount: sold.length,
			totalSpent,
			averageOrder: sold.length ? round2(totalSpent / sold.length) : 0,
			firstOrderAt: sold.length ? sold[sold.length - 1].paidAt : null,
			lastOrderAt: sold.length ? sold[0].paidAt : null,
			refunded: orders.filter((o) => o.paymentStatus === "refunded").length,
		},
		orders,
	});
});

// PATCH /api/admin/customers/:id → block or unblock, and the admin's private note
// Body: { "isBlocked": true } and/or { "adminNote": "Called on 4 Dec about a late parcel" }
router.patch("/:id", async (req, res) => {
	const changes = {};
	if (req.body?.isBlocked !== undefined) {
		if (typeof req.body.isBlocked !== "boolean") return res.status(400).json({ message: "isBlocked must be true or false" });
		changes.isBlocked = req.body.isBlocked;
	}
	if (req.body?.adminNote !== undefined) {
		if (typeof req.body.adminNote !== "string") return res.status(400).json({ message: "adminNote must be text" });
		changes.adminNote = req.body.adminNote.trim();
	}
	if (Object.keys(changes).length === 0) {
		return res.status(400).json({ message: "Send isBlocked and/or adminNote" });
	}
	if (!mongoose.isObjectIdOrHexString(req.params.id)) {
		return res.status(404).json({ message: "Customer not found" });
	}

	// role: "customer" in the filter: an admin account cannot be blocked from here
	const customer = await User.findOneAndUpdate({ _id: req.params.id, role: "customer" }, changes, {
		returnDocument: "after",
		runValidators: true,
	}).select("-passwordHash");
	if (!customer) return res.status(404).json({ message: "Customer not found" });
	res.json(customer);
});

module.exports = router;
