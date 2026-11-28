const { Schema, model } = require("mongoose");

const productSchema = new Schema(
	{
		title: { type: String, required: true, trim: true },
		description: { type: String, default: "" },
		brand: { type: String, trim: true, default: "" },
		// Short facts shown on the list and the item page, for example { label: "KV", value: "1950" }
		specs: [
			{
				label: { type: String, required: true, trim: true },
				value: { type: String, required: true, trim: true },
			},
		],
		price: { type: Number, required: true, min: 0 },
		// The Price id from the Stripe dashboard (price_...). Its amount must match price
		stripePriceId: { type: String, trim: true, default: "" },
		stock: { type: Number, default: 0, min: 0 },
		category: { type: Schema.Types.ObjectId, ref: "Category", required: true },
		images: [
			{
				url: { type: String, required: true },
				publicId: { type: String, required: true },
			},
		],
		isActive: { type: Boolean, default: true },
	},
	{ timestamps: true }
);

module.exports = model("Product", productSchema);
