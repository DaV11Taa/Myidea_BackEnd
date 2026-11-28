// Gives every product a Stripe Price with the same amount, so it shows in the shop.
// Run: npm run stripe:prices   (uses STRIPE_SECRET_KEY and MONGO_URI from .env, test mode only)
//
// - No stripePriceId yet → creates a Stripe Product with a Price and saves the price id
// - Price id exists but the amount or currency is different → adds a new Price to the same
//   Stripe Product (Stripe prices can never be edited) and saves the new id
// - Already matching → nothing to do
require("dotenv").config();
const mongoose = require("mongoose");
const Product = require("../models/Product");
const { getStripe } = require("../utils/stripe");

async function run() {
	const key = process.env.STRIPE_SECRET_KEY || "";
	if (!key.startsWith("sk_test_")) throw new Error("Set STRIPE_SECRET_KEY to a TEST key (sk_test_...) in .env");
	const currency = (process.env.CURRENCY || "gel").toLowerCase();
	const stripe = getStripe();
	await mongoose.connect(process.env.MONGO_URI);

	const products = await Product.find({});
	let created = 0, replaced = 0, ok = 0;

	for (const product of products) {
		const amount = Math.round(Number(product.price) * 100); // tetri
		let current = null;
		if (product.stripePriceId) {
			try {
				current = await stripe.prices.retrieve(product.stripePriceId);
			} catch (err) {
				if (err.statusCode !== 404) throw err;
			}
		}

		if (current && current.active && current.type === "one_time" && current.currency === currency && current.unit_amount === amount) {
			ok++;
			continue;
		}

		let priceId;
		if (current) {
			// Same Stripe product, new price. The old price is archived so nobody picks it by mistake
			const price = await stripe.prices.create({ product: current.product, currency, unit_amount: amount });
			// Stripe will not archive a product's default price, so the new price becomes the default first
			await stripe.products.update(current.product, { default_price: price.id });
			if (current.active) await stripe.prices.update(current.id, { active: false });
			priceId = price.id;
			replaced++;
		} else {
			const stripeProduct = await stripe.products.create({
				name: product.title,
				default_price_data: { currency, unit_amount: amount },
				metadata: { productId: String(product._id) },
			});
			priceId = stripeProduct.default_price;
			created++;
		}
		await Product.updateOne({ _id: product._id }, { $set: { stripePriceId: priceId } });
		console.log(`${product.title}: ${priceId}`);
	}

	console.log(`Done: ${created} new, ${replaced} replaced, ${ok} already matching.`);
	await mongoose.disconnect();
}

run().catch(async (err) => {
	console.error("Failed:", err.message);
	await mongoose.disconnect();
	process.exit(1);
});
