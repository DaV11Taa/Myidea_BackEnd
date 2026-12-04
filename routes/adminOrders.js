const express = require("express");
const Order = require("../models/Order");
const Product = require("../models/Product");
const { findList } = require("../utils/list");
const { NEXT_STATUS } = require("../utils/orders");
const { orderFilter, orderSort, orderNumber } = require("../utils/orderFilter");
const { ordersToCsv, ordersToXlsx } = require("../utils/orderExport");
const { getStripe } = require("../utils/stripe");

const router = express.Router();

// The most orders one export may hold, so one click cannot take the server down
const EXPORT_LIMIT = 5000;

// GET /api/admin/orders → orders, newest first
// Optional: ?status=paid  ?search=email or order number  ?from=2026-12-01 ?to=2026-12-31
//           ?sort=newest|oldest|total-desc|total-asc  ?page=1&limit=10
router.get("/", async (req, res) => {
	res.json(
		await findList(req, Order, orderFilter(req.query), {
			sort: orderSort(req.query.sort),
			populate: ["user", "name email"],
		})
	);
});

// GET /api/admin/orders/export?format=csv|xlsx (+ the same filters as the list)
// Must come BEFORE "/:id", or Express would think "export" is an id
router.get("/export", async (req, res) => {
	const format = req.query.format === "xlsx" ? "xlsx" : "csv";
	const orders = await Order.find(orderFilter(req.query))
		.sort(orderSort(req.query.sort))
		.limit(EXPORT_LIMIT)
		.populate("user", "name email");

	const day = new Date().toISOString().slice(0, 10);
	// attachment = "save this as a file" instead of showing it in the browser
	res.setHeader("Content-Disposition", `attachment; filename="orders-${day}.${format}"`);

	if (format === "csv") {
		res.setHeader("Content-Type", "text/csv; charset=utf-8");
		return res.send(ordersToCsv(orders));
	}
	res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
	res.send(Buffer.from(await ordersToXlsx(orders)));
});

// GET /api/admin/orders/:id → one order, with the card and receipt from Stripe when there is one
router.get("/:id", async (req, res) => {
	const order = await Order.findById(req.params.id).populate("user", "name email");
	if (!order) return res.status(404).json({ message: "Order not found" });

	let payment = null;
	if (order.stripePaymentIntentId) {
		try {
			// expand: also send the charge inside the payment, not just its id
			const intent = await getStripe().paymentIntents.retrieve(order.stripePaymentIntentId, {
				expand: ["latest_charge"],
			});
			const charge = intent.latest_charge;
			payment = {
				card: charge?.payment_method_details?.card
					? { brand: charge.payment_method_details.card.brand, last4: charge.payment_method_details.card.last4 }
					: null,
				receiptUrl: charge?.receipt_url || null,
				refunded: charge?.amount_refunded || 0,
			};
		} catch (err) {
			// Stripe being slow or down must not hide the order itself
			console.log("Could not load the payment from Stripe:", err.message);
		}
	}

	res.json({ ...order.toObject(), number: orderNumber(order), payment });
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
	order.history.push({ status, note: "Changed by an admin" });
	await order.save();
	res.json(order);
});

// POST /api/admin/orders/:id/refund → give the money back for a paid order that is not shipped yet
router.post("/:id/refund", async (req, res) => {
	// 1. Claim the order in ONE step (paid → cancelled), so two clicks cannot refund twice
	const order = await Order.findOneAndUpdate(
		{ _id: req.params.id, status: "paid", paymentStatus: "paid" },
		{
			$set: { status: "cancelled", paymentStatus: "refunded" },
			$push: { history: { status: "cancelled", at: new Date(), note: "Refunded by an admin" } },
		},
		{ returnDocument: "after" }
	);
	if (!order) {
		const found = await Order.findById(req.params.id);
		if (!found) return res.status(404).json({ message: "Order not found" });
		return res
			.status(400)
			.json({ message: `Only a paid order that is not shipped yet can be refunded. This one is ${found.status}.` });
	}

	// 2. Ask Stripe to send the money back
	try {
		let paymentIntent = order.stripePaymentIntentId;
		if (!paymentIntent) {
			// Orders paid before this lesson have no payment id yet: Stripe's session knows it
			const session = await getStripe().checkout.sessions.retrieve(order.stripeSessionId);
			paymentIntent = session.payment_intent;
		}
		// idempotencyKey: if this request is sent twice, Stripe refunds only once
		await getStripe().refunds.create({ payment_intent: paymentIntent }, { idempotencyKey: `refund-${order._id}` });
	} catch (err) {
		// Stripe said no: put the order back as it was, so the admin can try again
		await Order.updateOne(
			{ _id: order._id },
			{ $set: { status: "paid", paymentStatus: "paid" }, $pop: { history: 1 } }
		);
		throw err;
	}

	// 3. The products are for sale again. With a stock problem the stock was never taken: check it by hand
	if (!order.stockProblem) {
		for (const item of order.items) {
			await Product.updateOne({ _id: item.product }, { $inc: { stock: item.quantity } });
		}
	}

	res.json(order);
});

module.exports = router;
