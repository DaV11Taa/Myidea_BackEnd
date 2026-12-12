// Tests for the cart, checkout with Stripe Price ids and the price check. No real database or Stripe: both are faked. Run: npm test
process.env.JWT_SECRET = "test-secret";
process.env.STRIPE_SECRET_KEY = "sk_test_fake";
process.env.CLIENT_URL = "http://localhost:5173/";
const path = require("path");
const mongoose = require("mongoose");
mongoose.connect = async () => {}; // no real database in tests
const jwt = require("jsonwebtoken");
const Stripe = require("stripe");

// ---- fake Stripe (records calls) ----
const stripeCalls = { create: [], retrieve: [], prices: [] };
const stripePrices = {};
const sessions = {};
const fakeStripe = {
	prices: {
		async retrieve(id) {
			stripeCalls.prices.push(id);
			if (!stripePrices[id]) throw new Stripe.errors.StripeInvalidRequestError({ message: `No such price: '${id}'`, statusCode: 404 });
			return stripePrices[id];
		},
	},
	checkout: {
		sessions: {
			async create(params) {
				stripeCalls.create.push(params);
				if (fakeStripe.failNext) {
					fakeStripe.failNext = false;
					throw new Stripe.errors.StripeInvalidRequestError({ message: "Invalid currency: xyz", statusCode: 400 });
				}
				const id = "cs_test_" + (stripeCalls.create.length);
				const amount = params.line_items.reduce((s, l) => s + stripePrices[l.price].unit_amount * l.quantity, 0);
				sessions[id] = { id, client_reference_id: params.client_reference_id, payment_status: "unpaid", status: "open", amount_total: amount, currency: stripePrices[params.line_items[0].price].currency, customer_details: { email: params.customer_email }, metadata: params.metadata, expires_at: params.expires_at };
				return { id, url: "https://checkout.stripe.com/c/pay/" + id };
			},
			async retrieve(id) {
				stripeCalls.retrieve.push(id);
				if (!sessions[id]) throw new Stripe.errors.StripeInvalidRequestError({ message: `No such checkout.session: '${id}'`, statusCode: 404 });
				return sessions[id];
			},
		},
	},
};
const stripePath = require.resolve(path.join(__dirname, "../utils/stripe.js"));
require.cache[stripePath] = { id: stripePath, filename: stripePath, loaded: true, exports: { getStripe: () => fakeStripe } };

// ---- fake database ----
const Cart = require("../models/Cart");
const Product = require("../models/Product");
const User = require("../models/User");
const Order = require("../models/Order");
const db = { carts: new Map(), products: new Map(), users: new Map(), orders: new Map() };
function chain(value) {
	const p = Promise.resolve(value);
	return { select() { return chain(value); }, sort() { return chain(value); }, populate() { return chain(value); }, then: p.then.bind(p), catch: p.catch.bind(p) };
}
Cart.findOne = (filter) => {
	const raw = db.carts.get(String(filter.user));
	return chain(raw ? Cart.hydrate(JSON.parse(JSON.stringify(raw))) : null);
};
Cart.prototype.save = async function () {
	await this.validate();
	db.carts.set(String(this.user), this.toObject());
	return this;
};
Cart.updateOne = async (filter, update) => {
	const raw = db.carts.get(String(filter.user));
	if (raw) raw.items = update.$set.items;
	return { matchedCount: raw ? 1 : 0 };
};
Product.find = (filter = {}) => {
	let list = [...db.products.values()];
	if (filter._id) { const ids = filter._id.$in.map(String); list = ids.map((id) => db.products.get(id)).filter(Boolean); }
	if (filter.isActive !== undefined) list = list.filter((p) => p.isActive === filter.isActive);
	if (filter.brand) list = list.filter((p) => p.brand === filter.brand);
	if (filter.stock && filter.stock.$gt === 0) list = list.filter((p) => p.stock > 0);
	return chain(list.map((p) => Product.hydrate(p)));
};
Product.findById = (id) => { const k = String(id).toLowerCase(); return chain(db.products.has(k) ? Product.hydrate(db.products.get(k)) : null); };
User.findById = (id) => chain(db.users.has(String(id)) ? User.hydrate(db.users.get(String(id))) : null);
// Orders (Lesson 11): checkout writes a pending order, the result page finishes it
Order.create = async (fields) => { const o = new Order(fields); await o.validate(); db.orders.set(String(o._id), o.toObject()); return o; };
Order.prototype.save = async function () { await this.validate(); db.orders.set(String(this._id), this.toObject()); return this; };
Order.findOne = (filter) => chain([...db.orders.values()].filter((o) => o.stripeSessionId === filter.stripeSessionId && String(o.user) === String(filter.user)).map((o) => Order.hydrate(o))[0] || null);
Order.findOneAndUpdate = async (filter, update) => {
	const o = db.orders.get(String(filter._id));
	if (!o || o.stripeSessionId !== filter.stripeSessionId || o.paymentStatus !== filter.paymentStatus) return null;
	Object.assign(o, update.$set);
	return Order.hydrate(o);
};
Product.updateOne = async (filter, update) => {
	const p = db.products.get(String(filter._id));
	if (!p || p.stock < filter.stock.$gte) return { modifiedCount: 0 };
	p.stock += update.$inc.stock;
	return { modifiedCount: 1 };
};

const catId = new mongoose.Types.ObjectId();
let priceN = 0;
function addProduct(fields) {
	const p = new Product({ category: catId, ...fields });
	// A matching Stripe price, unless the test sets stripePriceId itself
	if (!("stripePriceId" in fields)) {
		p.stripePriceId = `price_test_${++priceN}`;
		stripePrices[p.stripePriceId] = { id: p.stripePriceId, active: true, type: "one_time", currency: "gel", unit_amount: Math.round(fields.price * 100) };
	}
	db.products.set(String(p._id), p.toObject());
	return String(p._id);
}
const { clearPriceCache } = require("../utils/stripePrice");
const forge = addProduct({ title: "Forge 75", price: 89.99, stock: 3, images: [{ url: "https://res.cloudinary.com/x/forge.jpg", publicId: "forge" }] });
const mouse = addProduct({ title: "Orbit Mouse", price: 0.1, stock: 20 });
const mouse2 = addProduct({ title: "Tiny", price: 0.2, stock: 20 });
const empty = addProduct({ title: "Falcon", price: 39, stock: 0 });
const hidden = addProduct({ title: "Hidden", price: 10, stock: 5, isActive: false });

function addUser(name, role = "customer") {
	const u = new User({ name, email: `${name.toLowerCase()}@example.com`, passwordHash: "x", role });
	db.users.set(String(u._id), u.toObject());
	return { id: String(u._id), token: jwt.sign({ sub: String(u._id), role }, process.env.JWT_SECRET) };
}
const nika = addUser("Nika");
const mari = addUser("Mari");

// ---- runner ----
const app = require("../server");
let base;
let pass = 0, fail = 0;
function check(name, cond, extra) {
	if (cond) { pass++; console.log("PASS", name); }
	else { fail++; console.log("FAIL", name, extra !== undefined ? JSON.stringify(extra) : ""); }
}
async function req(method, url, { token, body, raw } = {}) {
	const headers = {};
	if (token) headers.Authorization = `Bearer ${token}`;
	if (body !== undefined || raw !== undefined) headers["Content-Type"] = "application/json";
	const res = await fetch(base + url, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
	let data = null;
	try { data = await res.json(); } catch {}
	return { status: res.status, data };
}

(async () => {
	const server = app.listen(0);
	base = `http://127.0.0.1:${server.address().port}`;
	const T = nika.token;

	let r = await req("GET", "/api/cart");
	check("GET cart without token → 401", r.status === 401, r);
	r = await req("GET", "/api/cart", { token: T });
	check("empty cart", r.status === 200 && r.data.items.length === 0 && r.data.total === 0 && r.data.canCheckout === false && r.data.count === 0, r.data);

	r = await req("POST", "/api/cart/items", { token: T, body: { productId: forge } });
	check("add default quantity 1", r.status === 200 && r.data.items.length === 1 && r.data.items[0].quantity === 1 && r.data.total === 89.99, r.data);
	check("line has title, image, price", r.data.items[0].title === "Forge 75" && r.data.items[0].image.includes("forge.jpg") && r.data.items[0].price === 89.99);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: forge, quantity: 2 } });
	check("add same product again adds up (3)", r.status === 200 && r.data.items.length === 1 && r.data.items[0].quantity === 3 && r.data.total === 269.97, r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: forge.toUpperCase(), quantity: 1 } });
	check("more than stock → 400 Only 3 left", r.status === 400 && r.data.message === "Only 3 left", r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: empty } });
	check("out of stock product → 400", r.status === 400 && r.data.message === "Out of stock", r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: hidden } });
	check("hidden product → 404", r.status === 404, r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: new mongoose.Types.ObjectId().toString() } });
	check("unknown product → 404", r.status === 404, r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: "abc" } });
	check("bad id → 400", r.status === 400 && /valid id/.test(r.data.message), r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: "aaaaaaaaaaaa" } });
	check("12-letter text is not an id → 400", r.status === 400, r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: mouse, quantity: 0 } });
	check("quantity 0 on add → 400", r.status === 400, r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: mouse, quantity: 2.5 } });
	check("quantity 2.5 → 400", r.status === 400, r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: mouse, quantity: "abc" } });
	check("quantity text → 400", r.status === 400, r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: mouse, quantity: 11 } });
	check("quantity 11 → 400", r.status === 400, r.data);
	r = await req("POST", "/api/cart/items", { token: T });
	check("no body → 400, not 500", r.status === 400, r);
	r = await req("POST", "/api/cart/items", { token: T, raw: "{bad json" });
	check("broken JSON → 400", r.status === 400, r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: mouse, quantity: "2" } });
	check("quantity '2' as text is accepted", r.status === 200 && r.data.items.find((i) => i.productId === mouse).quantity === 2, r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: mouse, quantity: 9 } });
	check("2 + 9 → 400 at most 10", r.status === 400 && /At most 10/.test(r.data.message), r.data);
	r = await req("POST", "/api/cart/items", { token: T, body: { productId: mouse2, quantity: 1 } });
	check("cents: 269.97 + 0.2 + 0.2 = 270.37 exactly", r.data.total === 270.37 && r.data.count === 6, r.data);

	// someone sends a price: ignored
	r = await req("POST", "/api/cart/items", { token: mari.token, body: { productId: forge, quantity: 1, price: 0.01 } });
	check("price in the body is ignored", r.status === 200 && r.data.items[0].price === 89.99, r.data);
	r = await req("GET", "/api/cart", { token: T });
	check("Mari's add does not touch Nika's cart", r.data.count === 6, r.data);

	// PUT
	r = await req("PUT", `/api/cart/items/${mouse}`, { token: T, body: { quantity: 5 } });
	check("PUT sets quantity to 5", r.status === 200 && r.data.items.find((i) => i.productId === mouse).quantity === 5, r.data);
	r = await req("PUT", `/api/cart/items/${forge}`, { token: T, body: { quantity: 4 } });
	check("PUT above stock → 400", r.status === 400 && r.data.message === "Only 3 left", r.data);
	r = await req("PUT", `/api/cart/items/${mouse}`, { token: T, body: { quantity: -1 } });
	check("PUT -1 → 400", r.status === 400, r.data);
	r = await req("PUT", `/api/cart/items/${empty}`, { token: T, body: { quantity: 1 } });
	check("PUT product not in cart → 404", r.status === 404, r.data);
	r = await req("PUT", `/api/cart/items/abc`, { token: T, body: { quantity: 1 } });
	check("PUT bad id → 404, no crash", r.status === 404, r.data);
	r = await req("PUT", `/api/cart/items/${mouse2}`, { token: T, body: { quantity: 0 } });
	check("PUT 0 removes the item", r.status === 200 && !r.data.items.some((i) => i.productId === mouse2), r.data);
	r = await req("PUT", `/api/cart/items/${mouse}`, { token: mari.token, body: { quantity: 1 } });
	check("PUT on someone else's item → 404 (own cart only)", r.status === 404, r.data);

	// prices and stock change after adding
	db.products.get(forge).price = 79.5;
	clearPriceCache();
	r = await req("GET", "/api/cart", { token: T });
	check("price changed only in our database → line problem, canCheckout false", r.data.items.find((i) => i.productId === forge).problem === "Price is being updated, try again later" && r.data.canCheckout === false, r.data);
	r = await req("GET", "/api/shop/products");
	check("… and the product is hidden from the shop", r.status === 200 && !r.data.some((p) => p._id === forge), r.data);
	r = await req("POST", "/api/cart/items", { token: mari.token, body: { productId: forge } });
	check("… and cannot be added: 409", r.status === 409 && /not for sale/.test(r.data.message), r.data);
	// the admin makes a new Stripe price of 79.50 and pastes its id
	stripePrices.price_forge_new = { id: "price_forge_new", active: true, type: "one_time", currency: "gel", unit_amount: 7950 };
	db.products.get(forge).stripePriceId = "price_forge_new";
	clearPriceCache();
	r = await req("GET", "/api/cart", { token: T });
	check("both prices match again → no problem", r.data.items.find((i) => i.productId === forge).problem === null, r.data);
	check("cart shows today's price", r.data.items.find((i) => i.productId === forge).price === 79.5 && r.data.total === 79.5 * 3 + 0.5, r.data);
	const fp = r.data.items.find((i) => i.productId === forge);
	check("snapshot kept: addedPrice 89.99, priceChanged true", fp.addedPrice === 89.99 && fp.priceChanged === true, fp);
	check("unchanged line: priceChanged false", r.data.items.filter((i) => i.productId !== forge).every((i) => i.priceChanged === false), r.data);
	db.products.get(forge).stock = 2;
	r = await req("GET", "/api/cart", { token: T });
	const fl = r.data.items.find((i) => i.productId === forge);
	check("stock dropped → problem 'Only 2 left', canCheckout false", fl.problem === "Only 2 left" && r.data.canCheckout === false, r.data);
	r = await req("POST", "/api/checkout/session", { token: T });
	check("checkout with a problem → 409", r.status === 409, r.data);
	check("Stripe not called when cart has a problem", stripeCalls.create.length === 0);
	r = await req("PUT", `/api/cart/items/${forge}`, { token: T, body: { quantity: 2 } });
	check("fix quantity → canCheckout true", r.data.canCheckout === true, r.data);

	// checkout
	r = await req("POST", "/api/checkout/session", { token: T });
	check("checkout → url", r.status === 200 && r.data.url.startsWith("https://checkout.stripe.com/"), r.data);
	const p = stripeCalls.create[0];
	check("mode payment", p.mode === "payment");
	check("line_items are Stripe Price ids and quantities only", p.line_items.every((l) => Object.keys(l).sort().join() === "price,quantity"), p.line_items);
	check("Forge uses its new Stripe price", p.line_items.some((l) => l.price === "price_forge_new" && l.quantity === 2), p.line_items);
	check("no prices or names sent by us", !JSON.stringify(p.line_items).includes("price_data"));
	check("customer_email is the user's email", p.customer_email === "nika@example.com", p.customer_email);
	check("client_reference_id is the user id", p.client_reference_id === nika.id);
	check("success_url: no double slash, has placeholder", p.success_url === "http://localhost:5173/?checkout=success&session_id={CHECKOUT_SESSION_ID}", p.success_url);
	check("cancel_url", p.cancel_url === "http://localhost:5173/?checkout=cancelled", p.cancel_url);

	process.env.CURRENCY = "USD";
	clearPriceCache();
	r = await req("POST", "/api/checkout/session", { token: T });
	check("CURRENCY=USD but Stripe prices in GEL → 409, Stripe not called", r.status === 409 && stripeCalls.create.length === 1, r.data);
	delete process.env.CURRENCY;
	clearPriceCache();

	r = await req("POST", "/api/checkout/session", { token: (addUser("Empty")).token });
	check("empty cart checkout → 400", r.status === 400 && /empty/.test(r.data.message), r.data);

	fakeStripe.failNext = true;
	r = await req("POST", "/api/checkout/session", { token: T });
	check("Stripe error → 502 with Stripe's message", r.status === 502 && r.data.message === "Stripe: Invalid currency: xyz", r.data);

	// the public shop list and the admin price check
	const noId = addProduct({ title: "No id", price: 5, stock: 5, stripePriceId: "" });
	const unknownId = addProduct({ title: "Unknown id", price: 5, stock: 5, stripePriceId: "price_missing" });
	const archived = addProduct({ title: "Archived", price: 5, stock: 5 });
	stripePrices[db.products.get(archived).stripePriceId].active = false;
	const monthly = addProduct({ title: "Monthly", price: 5, stock: 5 });
	stripePrices[db.products.get(monthly).stripePriceId].type = "recurring";
	const usd = addProduct({ title: "Dollars", price: 5, stock: 5 });
	stripePrices[db.products.get(usd).stripePriceId].currency = "usd";
	clearPriceCache();
	r = await req("GET", "/api/shop/products");
	const shown = r.data.map((x) => x.title).sort().join();
	check("shop shows only active products whose price matches", r.status === 200 && shown === ["Falcon", "Forge 75", "Orbit Mouse", "Tiny"].sort().join(), shown);
	const calls = stripeCalls.prices.length;
	await req("GET", "/api/shop/products");
	check("second shop load within a minute asks Stripe nothing", stripeCalls.prices.length === calls, stripeCalls.prices.length - calls);
	r = await req("GET", "/api/shop/price-check", { token: T });
	check("price check: customers get 403", r.status === 403, r.data);
	const admin = addUser("Boss", "admin");
	r = await req("GET", "/api/shop/price-check", { token: admin.token });
	const why = Object.fromEntries((r.data || []).map((x) => [x.title, x.problem]));
	check("price check lists every product", r.status === 200 && r.data.length === db.products.size, r.data);
	check("reason: no id", why["No id"] === "No Stripe price id", why);
	check("reason: unknown id (Stripe 404 does not crash)", why["Unknown id"] === "Stripe price not found or archived", why);
	check("reason: archived", why["Archived"] === "Stripe price not found or archived", why);
	check("reason: subscription", /subscription/.test(why["Monthly"]), why);
	check("reason: currency", why["Dollars"] === "Stripe price is in USD, the shop uses GEL", why);
	check("matching product: null", why["Tiny"] === null, why);
	db.products.get(mouse2).price = 0.25;
	r = await req("GET", "/api/shop/price-check", { token: admin.token });
	check("reason: amounts differ, both shown", r.data.find((x) => x.title === "Tiny").problem === "Stripe says 0.20, our database says 0.25", r.data.find((x) => x.title === "Tiny"));
	db.products.get(mouse2).price = 0.2;
	clearPriceCache();
	r = await req("POST", "/api/cart/items", { token: mari.token, body: { productId: noId } });
	check("product without Stripe id cannot be added → 409", r.status === 409, r.data);

	// result
	const sid = "cs_test_1";
	r = await req("GET", `/api/checkout/session/${sid}`, { token: T });
	check("unpaid session → paid false, cart kept", r.status === 200 && r.data.paid === false, r.data);
	r = await req("GET", "/api/cart", { token: T });
	check("cart still there before payment", r.data.items.length === 2, r.data);
	r = await req("GET", `/api/checkout/session/${sid}`, { token: mari.token });
	check("someone else's session → 404", r.status === 404, r.data);
	r = await req("GET", `/api/checkout/session/abc`, { token: T });
	check("not a cs_ id → 400", r.status === 400, r.data);
	r = await req("GET", `/api/checkout/session/cs_test_nope`, { token: T });
	check("unknown session → 404 from Stripe", r.status === 404 && r.data.message.startsWith("Stripe: No such"), r.data);
	sessions[sid].payment_status = "paid";
	sessions[sid].status = "complete";
	r = await req("GET", `/api/checkout/session/${sid}`, { token: T });
	check("paid session → paid true, total in lari, email", r.data.paid === true && r.data.total === 79.5 * 2 + 0.5 && r.data.email === "nika@example.com" && r.data.currency === "gel", r.data);
	r = await req("GET", "/api/cart", { token: T });
	check("cart emptied after payment", r.data.items.length === 0 && r.data.total === 0, r.data);
	r = await req("GET", "/api/cart", { token: mari.token });
	check("other carts untouched", r.data.items.length === 1, r.data);

	// removed product in cart
	await req("POST", "/api/cart/items", { token: T, body: { productId: mouse } });
	db.products.delete(mouse);
	r = await req("GET", "/api/cart", { token: T });
	check("deleted product → 'Removed item', No longer available", r.data.items[0].title === "Removed item" && r.data.items[0].problem === "No longer available" && r.data.canCheckout === false, r.data);
	r = await req("PUT", `/api/cart/items/${mouse}`, { token: T, body: { quantity: 0 } });
	check("deleted product can still be removed", r.status === 200 && r.data.items.length === 0, r.data);

	r = await req("DELETE", "/api/cart", { token: mari.token });
	check("DELETE empties the cart", r.status === 200 && r.data.items.length === 0, r.data);
	r = await req("DELETE", "/api/cart", { token: addUser("Nocart").token });
	check("DELETE with no cart → 200 empty", r.status === 200 && r.data.items.length === 0, r.data);

	delete process.env.STRIPE_SECRET_KEY;
	r = await req("POST", "/api/checkout/session", { token: T });
	check("missing STRIPE_SECRET_KEY → clear 500", r.status === 500 && /not configured/.test(r.data.message), r.data);
	process.env.STRIPE_SECRET_KEY = "sk_test_fake";

	// ---- shop list, paging, facets, item page ----
	clearPriceCache();
	r = await req("GET", "/api/shop/products?page=1&limit=2");
	const forSale = (await req("GET", "/api/shop/products")).data.length;
	check("shop paging: 2 items, total and pages", r.status === 200 && r.data.items.length === 2 && r.data.total === forSale && r.data.pages === Math.ceil(forSale / 2) && r.data.page === 1, r.data);
	r = await req("GET", "/api/shop/products?page=99&limit=2");
	check("shop paging: page past the end → last page", r.data.page === r.data.pages && r.data.items.length >= 1, r.data);
	r = await req("GET", "/api/shop/products?inStock=true");
	check("shop ?inStock=true hides stock 0", r.data.every((p) => p.stock > 0) && r.data.length < forSale, r.data.map((p) => p.stock));
	r = await req("GET", "/api/shop/products?active=false");
	check("shop ignores ?active=false (hidden stays hidden)", r.data.every((p) => p.isActive), r.data);
	r = await req("GET", "/api/shop/facets");
	check("facets: total matches the list", r.status === 200 && r.data.total === forSale && Array.isArray(r.data.categories) && Array.isArray(r.data.brands), r.data);
	r = await req("GET", `/api/shop/products/${forge}`);
	check("item page: for sale → 200", r.status === 200 && r.data.title === "Forge 75", r.data);
	r = await req("GET", `/api/shop/products/${hidden}`);
	check("item page: hidden → 404", r.status === 404, r.data);
	r = await req("GET", "/api/shop/products/not-an-id");
	check("item page: bad id → 404 not 500", r.status === 404, r.data);

	server.close();
	console.log(`\n${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
})();
