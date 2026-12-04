const { Schema, model } = require("mongoose");

const orderSchema = new Schema(
	{
		user: { type: Schema.Types.ObjectId, ref: "User", required: true },
		email: { type: String, default: "" },
		// A copy of the cart at checkout: if a product changes later, the order stays the same
		items: [
			{
				product: { type: Schema.Types.ObjectId, ref: "Product", required: true },
				title: { type: String, required: true },
				price: { type: Number, required: true },
				quantity: { type: Number, required: true, min: 1 },
			},
		],
		total: { type: Number, required: true, min: 0 },
		currency: { type: String, default: "gel" },
		status: {
			type: String,
			enum: ["pending", "paid", "shipped", "delivered", "cancelled"],
			default: "pending",
		},
		paymentStatus: { type: String, enum: ["unpaid", "paid", "failed", "refunded"], default: "unpaid" },
		stripeSessionId: { type: String, index: true },
		// The payment itself in Stripe: needed for a refund and the receipt
		stripePaymentIntentId: { type: String, default: "" },
		paidAt: { type: Date },
		// Filled when the payment came in but there was not enough stock: the admin must sort it out
		stockProblem: { type: String, default: "" },
		// What happened to the order and when, for the timeline on the details page
		history: [
			{
				status: { type: String, required: true },
				at: { type: Date, default: Date.now },
				note: { type: String, default: "" },
			},
		],
	},
	{ timestamps: true }
);

module.exports = model("Order", orderSchema);
