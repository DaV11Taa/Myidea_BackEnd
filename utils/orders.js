const Order = require("../models/Order");
const Product = require("../models/Product");
const Cart = require("../models/Cart");

// The order of statuses an admin may move an order through
const NEXT_STATUS = {
	pending: ["cancelled"],
	paid: ["shipped"],
	shipped: ["delivered"],
	delivered: [],
	cancelled: [],
};

// A paid Checkout Session → a paid order, less stock, an empty cart.
// Called by the webhook AND by the result page. Whoever comes first does the work,
// the second call finds the order already paid and does nothing (idempotent).
async function finalizeOrder(session) {
	// Card payments are "paid" at once. Other methods may still be on the way.
	if (session.payment_status !== "paid") return { done: false, reason: "not paid yet" };

	const orderId = session.metadata?.orderId;
	if (!orderId) return { done: false, reason: "not one of our orders" };

	// The whole trick: change unpaid → paid in ONE database step.
	// If two calls arrive together, only one of them finds paymentStatus "unpaid".
	const order = await Order.findOneAndUpdate(
		{ _id: orderId, stripeSessionId: session.id, paymentStatus: "unpaid" },
		{
			$set: {
				paymentStatus: "paid",
				status: "paid",
				paidAt: new Date(),
				email: session.customer_details?.email || "",
				stripePaymentIntentId: session.payment_intent || "",
			},
			$push: { history: { status: "paid", at: new Date() } },
		},
		{ returnDocument: "after" }
	);
	if (!order) return { done: false, reason: "already paid" };

	// Take the bought items out of stock, but never below 0
	const short = [];
	for (const item of order.items) {
		const result = await Product.updateOne(
			{ _id: item.product, stock: { $gte: item.quantity } },
			{ $inc: { stock: -item.quantity } }
		);
		if (result.modifiedCount === 0) short.push(item.title);
	}
	if (short.length > 0) {
		order.stockProblem = `Paid, but not enough stock for: ${short.join(", ")}`;
		await order.save();
	}

	// The customer bought the cart, so it starts empty again
	await Cart.updateOne({ user: order.user }, { $set: { items: [] } });
	return { done: true, order };
}

// The customer left Stripe's page, or the bank said no: the order will never be paid
async function cancelOrder(session, paymentStatus = "unpaid") {
	const result = await Order.updateOne(
		{ stripeSessionId: session.id, paymentStatus: "unpaid" },
		{
			$set: { status: "cancelled", paymentStatus },
			$push: { history: { status: "cancelled", at: new Date(), note: paymentStatus === "failed" ? "Payment failed" : "Stripe page expired" } },
		}
	);
	return result.modifiedCount === 1;
}

module.exports = { NEXT_STATUS, finalizeOrder, cancelOrder };
