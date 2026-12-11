const express = require("express");
const User = require("../models/User");
const Order = require("../models/Order");
const { cartView } = require("../utils/cart");
const { getStripe } = require("../utils/stripe");
const { finalizeOrder } = require("../utils/orders");

const router = express.Router();

// Both values live in .env (and in Vercel). Without them nothing here can work.
router.use((req, res, next) => {
	if (!process.env.STRIPE_SECRET_KEY || !process.env.CLIENT_URL) {
		return res.status(500).json({ message: "Stripe is not configured on the server (STRIPE_SECRET_KEY, CLIENT_URL)" });
	}
	next();
});

// POST /api/checkout/session → make a Stripe payment page for my cart
router.post("/session", async (req, res) => {
	const user = await User.findById(req.user.id).select("email isBlocked");
	// A blocked customer keeps a valid token for up to an hour, so check here too, not only at login
	if (!user || user.isBlocked) return res.status(403).json({ message: "This account is blocked" });

	const cart = await cartView(req.user.id);
	if (cart.items.length === 0) return res.status(400).json({ message: "Your cart is empty" });
	if (!cart.canCheckout) {
		return res.status(409).json({ message: "Some items in your cart changed. Check your cart first" });
	}

	const frontend = process.env.CLIENT_URL.replace(/\/+$/, "");

	// 1. Write the order down first, as "pending": a copy of the cart with today's prices
	const order = await Order.create({
		user: req.user.id,
		email: user?.email || "",
		items: cart.items.map((item) => ({
			product: item.productId,
			title: item.title,
			price: item.price,
			quantity: item.quantity,
		})),
		total: cart.total,
		currency: (process.env.CURRENCY || "gel").toLowerCase(),
		history: [{ status: "pending", note: "Customer went to Stripe's page" }],
	});

	// 2. One line per cart item: the Stripe Price id and how many. cartView already checked
	// that every price matches our database (canCheckout), and the browser sent no prices
	const lineItems = cart.items.map((item) => ({ price: item.stripePriceId, quantity: item.quantity }));

	const session = await getStripe().checkout.sessions.create({
		mode: "payment",
		line_items: lineItems,
		customer_email: user?.email,
		// Who is paying, and which order this is: the webhook reads both back
		client_reference_id: req.user.id,
		metadata: { orderId: String(order._id) },
		// An unpaid page closes after 30 minutes (the shortest Stripe allows), then the order is cancelled
		expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
		success_url: `${frontend}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
		cancel_url: `${frontend}/?checkout=cancelled`,
	});

	// 3. Remember which Stripe page belongs to this order
	order.stripeSessionId = session.id;
	await order.save();

	res.json({ url: session.url });
});

// GET /api/checkout/session/:id → did my payment work?
router.get("/session/:id", async (req, res) => {
	if (!req.params.id.startsWith("cs_")) {
		return res.status(400).json({ message: "This is not a checkout session id" });
	}
	const session = await getStripe().checkout.sessions.retrieve(req.params.id);

	// Only the person who started this checkout may see it
	if (session.client_reference_id !== req.user.id) {
		return res.status(404).json({ message: "Checkout not found" });
	}

	// Usually the webhook has already finished the order. If not (it is late, or not set up yet),
	// finish it here. finalizeOrder does the work only once, whoever calls it first.
	await finalizeOrder(session);
	const order = await Order.findOne({ stripeSessionId: session.id, user: req.user.id });

	res.json({
		paid: session.payment_status === "paid",
		total: session.amount_total / 100,
		currency: session.currency,
		email: session.customer_details?.email || null,
		orderId: order ? order._id : null,
		orderStatus: order ? order.status : null,
	});
});

module.exports = router;
