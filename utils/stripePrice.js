const { getStripe } = require("./stripe");

// Stripe is asked about each price at most once a minute, so the shop page stays fast
const CACHE_MS = 60 * 1000;
const cache = new Map();

function clearPriceCache() {
	cache.clear();
}

// The price object from Stripe, or null if Stripe does not know this id
async function getStripePrice(priceId, { fresh = false } = {}) {
	const hit = cache.get(priceId);
	if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.price;

	let price = null;
	try {
		price = await getStripe().prices.retrieve(priceId);
	} catch (err) {
		// An id Stripe does not know is a problem with that product, not a reason to crash the shop
		if (err.statusCode !== 404) throw err;
	}
	cache.set(priceId, { price, at: Date.now() });
	return price;
}

// null when our database and Stripe agree on the price, otherwise the reason they don't
async function priceProblem(product, options) {
	if (!process.env.STRIPE_SECRET_KEY) return "Stripe is not configured on the server";
	if (!product.stripePriceId) return "No Stripe price id";

	const stripePrice = await getStripePrice(product.stripePriceId, options);
	if (!stripePrice || !stripePrice.active) return "Stripe price not found or archived";
	if (stripePrice.type !== "one_time") return "Stripe price is a subscription, not a one-time price";

	const currency = (process.env.CURRENCY || "gel").toLowerCase();
	if (stripePrice.currency !== currency) {
		return `Stripe price is in ${stripePrice.currency.toUpperCase()}, the shop uses ${currency.toUpperCase()}`;
	}

	// Both in tetri (whole numbers), so 19.99 and 1999 compare exactly
	const ours = Math.round(Number(product.price) * 100);
	if (stripePrice.unit_amount !== ours) {
		const lari = (tetri) => (tetri / 100).toFixed(2);
		return `Stripe says ${lari(stripePrice.unit_amount)}, our database says ${lari(ours)}`;
	}
	return null;
}

module.exports = { getStripePrice, priceProblem, clearPriceCache };
