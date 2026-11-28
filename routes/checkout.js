const express = require("express");
const Cart = require("../models/Cart");
const User = require("../models/User");
const { cartView } = require("../utils/cart");
const { getStripe } = require("../utils/stripe");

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
	const cart = await cartView(req.user.id);
	if (cart.items.length === 0) return res.status(400).json({ message: "Your cart is empty" });
	if (!cart.canCheckout) {
		return res.status(409).json({ message: "Some items in your cart changed. Check your cart first" });
	}

	const user = await User.findById(req.user.id).select("email");
	const frontend = process.env.CLIENT_URL.replace(/\/+$/, "");

	// One line per cart item: the Stripe Price id and how many. cartView already checked
	// that every price matches our database (canCheckout), and the browser sent no prices
	const lineItems = cart.items.map((item) => ({ price: item.stripePriceId, quantity: item.quantity }));

	const session = await getStripe().checkout.sessions.create({
		mode: "payment",
		line_items: lineItems,
		customer_email: user?.email,
		// Who is paying: we read this back on the result page (and next week in the webhook)
		client_reference_id: req.user.id,
		success_url: `${frontend}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
		cancel_url: `${frontend}/?checkout=cancelled`,
	});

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

	const paid = session.payment_status === "paid";
	// For now the cart is emptied here. Next week Stripe tells our server directly (webhook).
	if (paid) await Cart.updateOne({ user: req.user.id }, { $set: { items: [] } });

	res.json({
		paid,
		total: session.amount_total / 100,
		currency: session.currency,
		email: session.customer_details?.email || null,
	});
});

module.exports = router;
