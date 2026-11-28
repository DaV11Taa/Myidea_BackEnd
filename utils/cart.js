const Cart = require("../models/Cart");
const Product = require("../models/Product");
const { priceProblem } = require("./stripePrice");

// The product fields the cart needs
const PRODUCT_FIELDS = "title price stock images isActive stripePriceId";

// 19.99 → 1999. Money is counted in tetri (whole numbers), because 0.1 + 0.2 is not 0.3 in JavaScript
function toCents(price) {
	return Math.round(Number(price) * 100);
}

// What the cart page shows: the saved items plus TODAY's price and stock from the database
async function cartView(userId) {
	const cart = await Cart.findOne({ user: userId });
	const saved = cart ? cart.items : [];

	const products = await Product.find({ _id: { $in: saved.map((item) => item.product) } }).select(PRODUCT_FIELDS);
	const byId = new Map(products.map((p) => [String(p._id), p]));
	// Does each product's price still match Stripe? (asked once per product, all at the same time)
	const priceProblems = new Map(
		await Promise.all(products.map(async (p) => [String(p._id), await priceProblem(p)]))
	);

	let totalCents = 0;
	let count = 0;
	let canCheckout = saved.length > 0;

	const items = saved.map((item) => {
		const product = byId.get(String(item.product));

		let problem = null;
		if (!product || !product.isActive) problem = "No longer available";
		else if (product.stock === 0) problem = "Out of stock";
		else if (product.stock < item.quantity) problem = `Only ${product.stock} left`;
		else if (priceProblems.get(String(product._id))) problem = "Price is being updated, try again later";
		if (problem) canCheckout = false;

		const price = product ? product.price : item.priceSnapshot;
		const lineCents = toCents(price) * item.quantity;
		totalCents += lineCents;
		count += item.quantity;

		return {
			productId: String(item.product),
			// Not secret: checkout sends it to Stripe
			stripePriceId: product ? product.stripePriceId : null,
			title: product ? product.title : "Removed item",
			image: product?.images?.[0]?.url || null,
			price,
			// The snapshot: the price when it went into the cart. The total still uses today's price
			addedPrice: item.priceSnapshot,
			priceChanged: toCents(price) !== toCents(item.priceSnapshot),
			quantity: item.quantity,
			lineTotal: lineCents / 100,
			problem,
		};
	});

	return { items, count, total: totalCents / 100, canCheckout };
}

module.exports = { PRODUCT_FIELDS, toCents, cartView };
