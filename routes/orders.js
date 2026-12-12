const express = require("express");
const Order = require("../models/Order");

const router = express.Router();

// GET /api/orders/mine → my orders, newest first.
// Cancelled ones nobody paid are left out; a refunded one stays, so the customer sees the money went back
router.get("/mine", async (req, res) => {
	const orders = await Order.find({
		user: req.user.id,
		$or: [{ status: { $ne: "cancelled" } }, { paymentStatus: "refunded" }],
	}).sort({ createdAt: -1 });
	res.json(orders);
});

// GET /api/orders/mine/:id → one of my orders
router.get("/mine/:id", async (req, res) => {
	const order = await Order.findOne({ _id: req.params.id, user: req.user.id });
	if (!order) return res.status(404).json({ message: "Order not found" });
	res.json(order);
});

module.exports = router;
