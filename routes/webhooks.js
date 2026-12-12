const express = require("express");
const { getStripe } = require("../utils/stripe");
const { finalizeOrder, cancelOrder } = require("../utils/orders");

const router = express.Router();

// POST /api/webhooks/stripe → Stripe tells us what happened to a payment.
// express.raw keeps the body exactly as Stripe sent it: the signature check needs every byte.
router.post("/stripe", express.raw({ type: "application/json" }), async (req, res) => {
	const secret = process.env.STRIPE_WEBHOOK_SECRET;
	if (!secret) return res.status(500).json({ message: "STRIPE_WEBHOOK_SECRET is not set on the server" });

	// 1. Is this really from Stripe? Anyone can send a POST to this address.
	let event;
	try {
		event = getStripe().webhooks.constructEvent(req.body, req.headers["stripe-signature"], secret);
	} catch (err) {
		const reason = err.message.split("\n")[0]; // Stripe's message is long: the first line says it
		console.log("Webhook rejected:", reason);
		return res.status(400).json({ message: `Webhook signature check failed: ${reason}` });
	}

	// 2. Do the work for the events we care about. Everything else: just say "got it".
	const session = event.data.object;
	if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
		const result = await finalizeOrder(session);
		console.log(`Webhook ${event.type}:`, result.done ? `order ${result.order._id} is paid` : result.reason);
	} else if (event.type === "checkout.session.expired") {
		const cancelled = await cancelOrder(session);
		console.log(`Webhook ${event.type}:`, cancelled ? "order cancelled" : "nothing to cancel");
	} else if (event.type === "checkout.session.async_payment_failed") {
		await cancelOrder(session, "failed");
		console.log(`Webhook ${event.type}: payment failed, order cancelled`);
	}

	// 3. Answer 200 quickly. Any other answer (or an error) makes Stripe send the event again later.
	res.json({ received: true });
});

module.exports = router;
