const Stripe = require("stripe");

let stripe = null;

// One Stripe client for the whole server, made the first time it is needed
function getStripe() {
	if (!stripe) stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
	return stripe;
}

module.exports = { getStripe };
