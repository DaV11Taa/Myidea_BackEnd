const express = require("express");
const Order = require("../models/Order");

const router = express.Router();

// GET /api/orders/mine → my orders, newest first (not the cancelled ones nobody paid)
router.get("/mine", async (req, res) => {
	const orders = await Order.find({ user: req.user.id, status: { $ne: "cancelled" } }).sort({ createdAt: -1 });
	res.json(orders);
});

// GET /api/orders/mine/:id → one of my orders
router.get("/mine/:id", async (req, res) => {
	const order = await Order.findOne({ _id: req.params.id, user: req.user.id });
	if (!order) return res.status(404).json({ message: "Order not found" });
	res.json(order);
});

module.exports = router;
