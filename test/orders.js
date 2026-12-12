// Tests for orders, the Stripe webhook (Lesson 11) and the admin orders page (Lesson 12).
// No real database or Stripe: both are faked, but webhook signatures are real
// (made with Stripe's own test helper) and the Excel file is really built and read back.
// Run: npm test
process.env.JWT_SECRET = "test-secret";
process.env.STRIPE_SECRET_KEY = "sk_test_fake";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";
process.env.CLIENT_URL = "http://localhost:5173";
const path = require("path");
const mongoose = require("mongoose");
mongoose.connect = async () => {}; // no real database in tests
const jwt = require("jsonwebtoken");
const Stripe = require("stripe");
const ExcelJS = require("exceljs");

// ---- fake Stripe: Checkout, payments and refunds are fake; webhooks.constructEvent is the real one ----
const realStripe = new Stripe("sk_test_fake");
const stripePrices = {};
const sessions = {};
const refunds = [];
let refundFails = false;
let sessionN = 0;
const fakeStripe = {
	webhooks: realStripe.webhooks,
	prices: {
		async retrieve(id) {
			if (!stripePrices[id]) throw new Stripe.errors.StripeInvalidRequestError({ message: "No such price", statusCode: 404 });
			return stripePrices[id];
		},
	},
	checkout: {
		sessions: {
			async create(params) {
				const id = `cs_test_${++sessionN}`;
				const amount = params.line_items.reduce((s, l) => s + stripePrices[l.price].unit_amount * l.quantity, 0);
				sessions[id] = {
					id, object: "checkout.session", client_reference_id: params.client_reference_id, metadata: params.metadata,
					expires_at: params.expires_at, payment_status: "unpaid", status: "open", amount_total: amount,
					currency: "gel", customer_details: { email: params.customer_email }, payment_intent: null,
				};
				return { id, url: `https://checkout.stripe.com/c/pay/${id}` };
			},
			async retrieve(id) {
				if (!sessions[id]) throw new Stripe.errors.StripeInvalidRequestError({ message: "No such session", statusCode: 404 });
				return sessions[id];
			},
		},
	},
	paymentIntents: {
		async retrieve(id, options) {
			if (!String(id).startsWith("pi_")) throw new Stripe.errors.StripeInvalidRequestError({ message: "No such payment_intent", statusCode: 404 });
			const charge = { receipt_url: `https://pay.stripe.com/receipts/${id}`, amount_refunded: 0, payment_method_details: { card: { brand: "visa", last4: "4242" } } };
			return { id, latest_charge: options?.expand?.includes("latest_charge") ? charge : "ch_1" };
		},
	},
	refunds: {
		async create(params, options) {
			if (refundFails) throw new Stripe.errors.StripeInvalidRequestError({ message: "Charge has already been refunded", statusCode: 400 });
			refunds.push({ params, options });
			return { id: `re_${refunds.length}`, status: "succeeded" };
		},
	},
};
const stripePath = require.resolve(path.join(__dirname, "../utils/stripe.js"));
require.cache[stripePath] = { id: stripePath, filename: stripePath, loaded: true, exports: { getStripe: () => fakeStripe } };

// ---- fake database: a tiny in-memory copy of the Mongoose calls the routes use ----
const Cart = require("../models/Cart");
const Product = require("../models/Product");
const User = require("../models/User");
const Order = require("../models/Order");
const stores = new Map([[Cart, new Map()], [Product, new Map()], [User, new Map()], [Order, new Map()]]);
const db = (Model) => stores.get(Model);
const same = (a, b) => String(a) === String(b);
const plain = (v) => JSON.parse(JSON.stringify(v));

function fieldMatches(have, want) {
	if (want instanceof RegExp) return want.test(String(have ?? ""));
	if (want && typeof want === "object" && !mongoose.isValidObjectId(want) && !(want instanceof Date)) {
		const v = have instanceof Date || /^\d{4}-\d\d-\d\dT/.test(String(have)) ? new Date(have).getTime() : have;
		const t = (x) => (x instanceof Date ? x.getTime() : x);
		if ("$ne" in want && same(have, want.$ne)) return false;
		if ("$gte" in want && !(v >= t(want.$gte))) return false;
		if ("$gt" in want && !(v > t(want.$gt))) return false;
		if ("$lt" in want && !(v < t(want.$lt))) return false;
		if ("$in" in want && !want.$in.some((x) => same(x, have))) return false;
		if ("$regex" in want && !new RegExp(want.$regex, want.$options || "").test(String(have ?? ""))) return false;
		return true;
	}
	return same(have, want);
}
function matches(doc, filter = {}) {
	return Object.entries(filter).every(([key, want]) => {
		if (key === "$or") return want.some((f) => matches(doc, f));
		if (key === "$expr") {
			const m = want.$regexMatch; // only the shape orderFilter uses: the id as text, ends with ...
			return new RegExp(m.regex).test(String(doc._id));
		}
		return fieldMatches(doc[key], want);
	});
}
function sortBy(list, spec) {
	const [[key, dir]] = Object.entries(spec || { createdAt: -1 });
	const val = (d) => (key === "createdAt" ? new Date(d[key]).getTime() : d[key]);
	return [...list].sort((a, b) => (val(a) > val(b) ? dir : val(a) < val(b) ? -dir : 0));
}
function populateUser(raw) {
	const u = db(User).get(String(raw.user));
	return u ? { ...raw, user: { _id: u._id, name: u.name, email: u.email } } : raw;
}
function chain(Model, value, opts = {}) {
	const result = () => {
		let v = value;
		if (Array.isArray(v)) {
			v = sortBy(v, opts.sort);
			v = v.slice(opts.skip || 0, (opts.skip || 0) + (opts.limit ?? Infinity));
			if (opts.populate) v = v.map(populateUser);
			return v.map((d) => Model.hydrate(plain(d)));
		}
		if (!v) return null;
		return Model.hydrate(plain(opts.populate ? populateUser(v) : v));
	};
	const self = { then: (ok, bad) => Promise.resolve().then(result).then(ok, bad), catch: (bad) => Promise.resolve().then(result).catch(bad) };
	self.select = () => self;
	self.sort = (spec) => chain(Model, value, { ...opts, sort: spec });
	self.populate = (p) => chain(Model, value, { ...opts, populate: p === "user" });
	self.skip = (n) => chain(Model, value, { ...opts, skip: n });
	self.limit = (n) => chain(Model, value, { ...opts, limit: n });
	return self;
}
function applyUpdate(doc, update) {
	Object.assign(doc, plain(update.$set || {}));
	for (const [k, v] of Object.entries(update.$inc || {})) doc[k] += v;
	for (const [k, v] of Object.entries(update.$push || {})) (doc[k] = doc[k] || []).push(plain(v));
	for (const [k, v] of Object.entries(update.$pop || {})) v === 1 ? doc[k].pop() : doc[k].shift();
}
for (const [Model, store] of stores) {
	const list = (filter) => [...store.values()].filter((d) => matches(d, filter));
	Model.find = (filter) => chain(Model, list(filter));
	Model.findOne = (filter) => chain(Model, list(filter)[0]);
	Model.findById = (id) => {
		if (!mongoose.isValidObjectId(id)) {
			const err = new mongoose.Error.CastError("ObjectId", id, "_id");
			return { then: (ok, bad) => Promise.reject(err).then(ok, bad), populate() { return this; }, select() { return this; } };
		}
		return chain(Model, store.get(String(id)));
	};
	Model.countDocuments = async (filter) => list(filter).length;
	Model.exists = async (filter) => list(filter).length > 0;
	Model.create = async (fields) => {
		const d = new Model(fields);
		await d.validate();
		const now = new Date();
		store.set(String(d._id), { ...plain(d.toObject()), createdAt: now.toISOString(), updatedAt: now.toISOString() });
		return Model.hydrate(plain(store.get(String(d._id))));
	};
	Model.prototype.save = async function () {
		await this.validate();
		const old = store.get(String(this._id)) || {};
		store.set(String(this._id), { ...plain(this.toObject({ depopulate: true })), createdAt: old.createdAt || new Date().toISOString() });
		return this;
	};
	// Like MongoDB: find and change in one step, nothing can happen in between
	Model.findOneAndUpdate = async (filter, update) => {
		const doc = list(filter)[0];
		if (!doc) return null;
		applyUpdate(doc, update);
		return Model.hydrate(plain(doc));
	};
	Model.updateOne = async (filter, update) => {
		const doc = list(filter)[0];
		if (!doc) return { matchedCount: 0, modifiedCount: 0 };
		applyUpdate(doc, update);
		return { matchedCount: 1, modifiedCount: 1 };
	};
}

const catId = new mongoose.Types.ObjectId();
let priceN = 0;
function addProduct(fields) {
	const p = new Product({ category: catId, stripePriceId: `price_${++priceN}`, ...fields });
	stripePrices[p.stripePriceId] = { id: p.stripePriceId, active: true, type: "one_time", currency: "gel", unit_amount: Math.round(fields.price * 100) };
	db(Product).set(String(p._id), plain(p.toObject()));
	return String(p._id);
}
function addUser(name, role = "customer") {
	const u = new User({ name, email: `${name.toLowerCase()}@example.com`, passwordHash: "x", role });
	db(User).set(String(u._id), plain(u.toObject()));
	return { id: String(u._id), token: jwt.sign({ sub: String(u._id), role }, process.env.JWT_SECRET) };
}
const motor = addProduct({ title: "2207 motor", price: 189, stock: 7 });
const frame = addProduct({ title: "5-inch frame, carbon", price: 145, stock: 2 });
const nika = addUser("Nika");
const mari = addUser("Mari");
const admin = addUser("Boss", "admin");
const stock = (id) => db(Product).get(id).stock;
const orderOf = (sid) => [...db(Order).values()].find((o) => o.stripeSessionId === sid);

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
	if (body !== undefined) headers["Content-Type"] = "application/json";
	const res = await fetch(base + url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
	if (raw) return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
	let data = null;
	try { data = await res.json(); } catch {}
	return { status: res.status, data };
}
let eventN = 0;
async function sendEvent(type, object, { secret = process.env.STRIPE_WEBHOOK_SECRET, signature, rawBody } = {}) {
	const payload = rawBody ?? JSON.stringify({ id: `evt_${++eventN}`, object: "event", type, data: { object } });
	const headers = { "Content-Type": "application/json" };
	const sig = signature !== undefined ? signature : realStripe.webhooks.generateTestHeaderString({ payload, secret });
	if (sig !== null) headers["Stripe-Signature"] = sig;
	const res = await fetch(`${base}/api/webhooks/stripe`, { method: "POST", headers, body: payload });
	let data = null;
	try { data = await res.json(); } catch {}
	return { status: res.status, data };
}
async function checkoutWith(user, items) {
	for (const [productId, quantity] of items) await req("POST", "/api/cart/items", { token: user.token, body: { productId, quantity } });
	const r = await req("POST", "/api/checkout/session", { token: user.token });
	return r.data.url.split("/").pop();
}
let piN = 0;
const pay = (sid) => Object.assign(sessions[sid], { payment_status: "paid", status: "complete", payment_intent: `pi_${++piN}` });
const setDay = (sid, iso) => { orderOf(sid).createdAt = iso; };

(async () => {
	const server = app.listen(0);
	base = `http://127.0.0.1:${server.address().port}`;
	let r;

	// ================= Lesson 11: orders and the webhook =================
	const s1 = await checkoutWith(nika, [[motor, 2], [frame, 1]]);
	let o = orderOf(s1);
	check("L11 checkout creates a pending, unpaid order", o && o.status === "pending" && o.paymentStatus === "unpaid", o);
	check("L11 order copies the cart: items and total", o.items.length === 2 && o.items[0].price === 189 && o.total === 523, o);
	check("L12 a new order starts its history with 'pending'", o.history.length === 1 && o.history[0].status === "pending" && o.history[0].at, o.history);
	check("L11 orderId goes to Stripe in metadata", sessions[s1].metadata.orderId === String(o._id));
	r = await sendEvent("checkout.session.completed", pay(s1), { signature: null });
	check("L11 webhook without a signature → 400", r.status === 400, r.data);
	r = await sendEvent("checkout.session.completed", sessions[s1], { secret: "whsec_other" });
	check("L11 webhook signed with another secret → 400", r.status === 400, r.data);
	check("L11 nothing changed after rejected webhooks", orderOf(s1).paymentStatus === "unpaid" && stock(motor) === 7);
	r = await sendEvent("checkout.session.completed", sessions[s1]);
	o = orderOf(s1);
	check("L11 real webhook → paid, stock down, 200", r.status === 200 && o.status === "paid" && stock(motor) === 5 && stock(frame) === 1, [o.status, stock(motor), stock(frame)]);
	check("L12 paid order keeps Stripe's payment id", o.stripePaymentIntentId === sessions[s1].payment_intent, o.stripePaymentIntentId);
	check("L12 history: pending, then paid", o.history.map((h) => h.status).join(",") === "pending,paid", o.history);
	r = await sendEvent("checkout.session.completed", sessions[s1]);
	await req("GET", `/api/checkout/session/${s1}`, { token: nika.token });
	o = orderOf(s1);
	check("L11 the same event again + the result page: nothing doubled", stock(motor) === 5 && o.history.length === 2, [stock(motor), o.history.length]);
	r = await req("GET", "/api/cart", { token: nika.token });
	check("L11 cart is empty after payment", r.data.items.length === 0, r.data);

	const s2 = await checkoutWith(mari, [[motor, 1]]);
	pay(s2);
	await Promise.all([sendEvent("checkout.session.completed", sessions[s2]), sendEvent("checkout.session.completed", sessions[s2]), req("GET", `/api/checkout/session/${s2}`, { token: mari.token })]);
	check("L11 three calls at once → stock taken once", stock(motor) === 4, stock(motor));

	const s3 = await checkoutWith(mari, [[frame, 1]]);
	await sendEvent("checkout.session.expired", { ...sessions[s3], status: "expired" });
	o = orderOf(s3);
	check("L11 expired → cancelled; L12 history says why", o.status === "cancelled" && o.history.at(-1).note === "Stripe page expired", o);

	// ================= Lesson 12: the list =================
	// Make a few more orders on known days
	const s4 = await checkoutWith(nika, [[frame, 1]]);
	await sendEvent("checkout.session.completed", pay(s4));
	const s5 = await checkoutWith(admin, [[motor, 1]]); // the admin can shop too
	setDay(s1, "2026-11-20T10:00:00.000Z");
	setDay(s2, "2026-11-25T10:00:00.000Z");
	setDay(s3, "2026-11-30T10:00:00.000Z");
	setDay(s4, "2026-12-02T10:00:00.000Z");
	setDay(s5, "2026-12-04T10:00:00.000Z");

	r = await req("GET", "/api/admin/orders", { token: admin.token });
	check("list: all 5 orders, newest first", r.status === 200 && r.data.length === 5 && same(r.data[0]._id, orderOf(s5)._id) && same(r.data[4]._id, orderOf(s1)._id), r.data.map((x) => x.createdAt));
	check("list: customer name comes with each order", r.data.find((x) => same(x._id, orderOf(s1)._id)).user.name === "Nika", r.data[0].user);
	r = await req("GET", "/api/admin/orders?sort=oldest", { token: admin.token });
	check("list: ?sort=oldest", same(r.data[0]._id, orderOf(s1)._id), r.data.map((x) => x.createdAt));
	r = await req("GET", "/api/admin/orders?sort=total-desc", { token: admin.token });
	check("list: ?sort=total-desc puts the biggest first", r.data[0].total === 523 && r.data.every((x, i, a) => i === 0 || a[i - 1].total >= x.total), r.data.map((x) => x.total));
	r = await req("GET", "/api/admin/orders?status=paid", { token: admin.token });
	check("list: ?status=paid", r.data.length === 3 && r.data.every((x) => x.status === "paid"), r.data.map((x) => x.status));
	r = await req("GET", "/api/admin/orders?search=MARI", { token: admin.token });
	check("list: ?search finds an email, any capitals", r.data.length === 2 && r.data.every((x) => x.email === "mari@example.com"), r.data.map((x) => x.email));
	const num = String(orderOf(s4)._id).slice(-6).toUpperCase();
	r = await req("GET", `/api/admin/orders?search=%23${num}`, { token: admin.token });
	check("list: ?search=#0A1B2C finds the order by its number", r.data.length === 1 && same(r.data[0]._id, orderOf(s4)._id), r.data);
	r = await req("GET", `/api/admin/orders?search=${encodeURIComponent(".*(")}`, { token: admin.token });
	check("list: a search with regex characters is plain text, no 500", r.status === 200 && r.data.length === 0, r);
	r = await req("GET", "/api/admin/orders?from=2026-11-25&to=2026-11-30", { token: admin.token });
	check("list: ?from&to, both days included", r.data.length === 2 && r.data.some((x) => same(x._id, orderOf(s3)._id)), r.data.map((x) => x.createdAt));
	r = await req("GET", "/api/admin/orders?from=2026-12-01", { token: admin.token });
	check("list: ?from alone", r.data.length === 2, r.data.map((x) => x.createdAt));
	r = await req("GET", "/api/admin/orders?to=2026-11-24", { token: admin.token });
	check("list: ?to alone", r.data.length === 1 && same(r.data[0]._id, orderOf(s1)._id), r.data.map((x) => x.createdAt));
	r = await req("GET", "/api/admin/orders?from=yesterday", { token: admin.token });
	check("list: a wrong date → 400 with an example", r.status === 400 && /2026-12-01/.test(r.data.message), r.data);
	r = await req("GET", "/api/admin/orders?status=paid&search=nika&page=1&limit=1", { token: admin.token });
	check("list: filters + pages together", r.data.items.length === 1 && r.data.total === 2 && r.data.pages === 2, r.data);
	r = await req("GET", "/api/admin/orders", { token: nika.token });
	check("list as a customer → 403", r.status === 403, r.data);

	// ================= details =================
	r = await req("GET", `/api/admin/orders/${orderOf(s1)._id}`, { token: admin.token });
	check("details: the order, its number and the customer", r.status === 200 && r.data.number === String(orderOf(s1)._id).slice(-6).toUpperCase() && r.data.user.email === "nika@example.com", r.data);
	check("details: card and receipt from Stripe", r.data.payment && r.data.payment.card.last4 === "4242" && /receipts/.test(r.data.payment.receiptUrl), r.data.payment);
	r = await req("GET", `/api/admin/orders/${orderOf(s5)._id}`, { token: admin.token });
	check("details: an unpaid order has no payment, no Stripe call", r.status === 200 && r.data.payment === null, r.data.payment);
	const broken = orderOf(s4);
	const keepPi = broken.stripePaymentIntentId;
	broken.stripePaymentIntentId = "not_a_pi";
	r = await req("GET", `/api/admin/orders/${broken._id}`, { token: admin.token });
	check("details: Stripe failing still shows the order", r.status === 200 && r.data.payment === null && r.data.total === 145, r.data);
	broken.stripePaymentIntentId = keepPi;
	r = await req("GET", `/api/admin/orders/${new mongoose.Types.ObjectId()}`, { token: admin.token });
	check("details: unknown id → 404", r.status === 404, r.data);
	r = await req("GET", "/api/admin/orders/nonsense", { token: admin.token });
	check("details: not an id → 400, not 500", r.status === 400, r.data);

	// ================= status and history =================
	r = await req("PATCH", `/api/admin/orders/${orderOf(s2)._id}/status`, { token: admin.token, body: { status: "shipped" } });
	check("status: paid → shipped, history grows", r.status === 200 && orderOf(s2).history.at(-1).status === "shipped" && orderOf(s2).history.at(-1).note === "Changed by an admin", orderOf(s2).history);
	r = await req("PATCH", `/api/admin/orders/${orderOf(s2)._id}/status`, { token: admin.token, body: { status: "paid" } });
	check("status: shipped → paid refused", r.status === 400 && /can only become delivered/.test(r.data.message), r.data);

	// ================= export =================
	r = await req("GET", "/api/admin/orders/export?format=csv", { token: admin.token, raw: true });
	const csv = r.buffer.toString("utf8");
	check("csv: 200, text/csv, saved as a file", r.status === 200 && /text\/csv/.test(r.headers.get("content-type")) && /attachment; filename="orders-\d{4}-\d\d-\d\d\.csv"/.test(r.headers.get("content-disposition")), [r.status, r.headers.get("content-type"), r.headers.get("content-disposition")]);
	check("csv: the browser may read the file name (CORS expose header)", /content-disposition/i.test(r.headers.get("access-control-expose-headers") || ""), r.headers.get("access-control-expose-headers"));
	check("csv: starts with the UTF-8 mark for Excel", csv.charCodeAt(0) === 0xfeff, csv.slice(0, 5));
	const lines = csv.replace(/^\uFEFF/, "").trim().split("\r\n");
	check("csv: a header and one line per order", lines.length === 6 && lines[0] === "Order,Date,Customer,Email,Items,Pieces,Total,Currency,Status,Payment,Paid at", lines[0]);
	check("csv: an item with a comma is quoted", lines.some((l) => l.includes('"1 × 5-inch frame, carbon"')), lines);
	check("csv: totals with two decimals, the # order number", lines.some((l) => l.startsWith(`#${num},`) && l.includes(",145.00,GEL,paid,paid,")), lines);
	r = await req("GET", "/api/admin/orders/export?format=csv&status=paid&from=2026-12-01", { token: admin.token, raw: true });
	check("csv: same filters as the list", r.buffer.toString("utf8").trim().split("\r\n").length === 2, r.buffer.toString("utf8"));
	r = await req("GET", "/api/admin/orders/export", { token: admin.token, raw: true });
	check("export without ?format → csv", /text\/csv/.test(r.headers.get("content-type")));

	r = await req("GET", "/api/admin/orders/export?format=xlsx", { token: admin.token, raw: true });
	check("xlsx: 200, Excel type, .xlsx name", r.status === 200 && /spreadsheetml/.test(r.headers.get("content-type")) && /\.xlsx"/.test(r.headers.get("content-disposition")), [r.status, r.headers.get("content-type")]);
	const wb = new ExcelJS.Workbook();
	await wb.xlsx.load(r.buffer);
	const sheet = wb.getWorksheet("Orders");
	const itemsSheet = wb.getWorksheet("Items");
	check("xlsx: sheets Orders and Items", !!sheet && !!itemsSheet, wb.worksheets.map((w) => w.name));
	check("xlsx: header + 5 orders", sheet.rowCount === 6 && sheet.getRow(1).getCell(1).value === "Order", sheet.rowCount);
	const nikaRow = sheet.getRows(2, 5).find((row) => row.getCell(1).value === `#${String(orderOf(s1)._id).slice(-6).toUpperCase()}`);
	check("xlsx: the total is a number and the date a real date", nikaRow && nikaRow.getCell(7).value === 523 && nikaRow.getCell(2).value instanceof Date, nikaRow && nikaRow.values);
	check("xlsx: Items has one row per product line", itemsSheet.rowCount === 1 + 2 + 1 + 1 + 1 + 1, itemsSheet.rowCount);
	r = await req("GET", "/api/admin/orders/export?format=csv", { token: nika.token, raw: true });
	check("export as a customer → 403", r.status === 403);

	// csvCell on its own
	const { csvCell } = require("../utils/orderExport");
	check("csvCell: quotes inside are doubled", csvCell('Say "hi"') === '"Say ""hi"""', csvCell('Say "hi"'));
	check("csvCell: a formula is made harmless", csvCell("=HYPERLINK(1)") === "'=HYPERLINK(1)" && csvCell("+1") === "'+1", csvCell("=HYPERLINK(1)"));

	// ================= refund =================
	const before = [stock(motor), stock(frame)];
	r = await req("POST", `/api/admin/orders/${orderOf(s1)._id}/refund`, { token: admin.token });
	o = orderOf(s1);
	check("refund: 200, order cancelled + refunded", r.status === 200 && o.status === "cancelled" && o.paymentStatus === "refunded", o);
	check("refund: Stripe asked once, for this payment, with an idempotency key", refunds.length === 1 && refunds[0].params.payment_intent === o.stripePaymentIntentId && refunds[0].options.idempotencyKey === `refund-${o._id}`, refunds);
	check("refund: stock goes back", stock(motor) === before[0] + 2 && stock(frame) === before[1] + 1, [stock(motor), stock(frame)]);
	check("refund: history says it", o.history.at(-1).note === "Refunded by an admin", o.history);
	r = await req("POST", `/api/admin/orders/${orderOf(s1)._id}/refund`, { token: admin.token });
	check("refund twice → 400, Stripe not asked again, stock not added again", r.status === 400 && refunds.length === 1 && stock(motor) === before[0] + 2, [r.data, refunds.length]);
	await Promise.all([1, 2, 3].map(() => req("POST", `/api/admin/orders/${orderOf(s4)._id}/refund`, { token: admin.token })));
	check("three refund clicks at once → one refund", refunds.length === 2 && stock(frame) === before[1] + 2, [refunds.length, stock(frame)]);
	r = await req("POST", `/api/admin/orders/${orderOf(s2)._id}/refund`, { token: admin.token });
	check("refund a shipped order → 400 saying why", r.status === 400 && /shipped/.test(r.data.message), r.data);
	r = await req("POST", `/api/admin/orders/${orderOf(s5)._id}/refund`, { token: admin.token });
	check("refund an unpaid order → 400", r.status === 400 && /pending/.test(r.data.message), r.data);

	// Stripe refuses: the order is put back
	const s6 = await checkoutWith(mari, [[motor, 1]]);
	await sendEvent("checkout.session.completed", pay(s6));
	const motorBefore = stock(motor);
	refundFails = true;
	r = await req("POST", `/api/admin/orders/${orderOf(s6)._id}/refund`, { token: admin.token });
	refundFails = false;
	o = orderOf(s6);
	check("Stripe refuses → 502 with Stripe's words, order paid again, history as before", r.status === 502 && /already been refunded/.test(r.data.message) && o.status === "paid" && o.paymentStatus === "paid" && o.history.at(-1).status === "paid", [r.status, r.data, o.status, o.history]);
	check("Stripe refuses → stock untouched", stock(motor) === motorBefore, stock(motor));

	// An order paid before Lesson 12: no payment id saved, the session knows it
	const s7 = await checkoutWith(mari, [[motor, 1]]);
	await sendEvent("checkout.session.completed", pay(s7));
	orderOf(s7).stripePaymentIntentId = "";
	r = await req("POST", `/api/admin/orders/${orderOf(s7)._id}/refund`, { token: admin.token });
	check("old order without a payment id: refund asks the session", r.status === 200 && refunds.at(-1).params.payment_intent === sessions[s7].payment_intent, refunds.at(-1));

	// A stock problem: stock was never taken, so it is not given back
	const s8 = await checkoutWith(mari, [[frame, 1]]);
	db(Product).get(frame).stock = 0;
	await sendEvent("checkout.session.completed", pay(s8));
	r = await req("POST", `/api/admin/orders/${orderOf(s8)._id}/refund`, { token: admin.token });
	check("refund with a stock problem: stock not raised", r.status === 200 && stock(frame) === 0, stock(frame));

	r = await req("POST", `/api/admin/orders/${orderOf(s4)._id}/refund`, { token: nika.token });
	check("refund as a customer → 403", r.status === 403);

	// ================= still fine =================
	r = await req("GET", "/api/orders/mine", { token: nika.token });
	check("my orders: unpaid cancelled ones hidden", r.status === 200 && r.data.every((x) => x.status !== "cancelled" || x.paymentStatus === "refunded"), r.data.map((x) => [x.status, x.paymentStatus]));
	check("my orders: a refunded one is shown", r.data.some((x) => x.paymentStatus === "refunded"), r.data.map((x) => [x.status, x.paymentStatus]));
	check("my orders: only my own", r.data.length > 0 && r.data.every((x) => same(x.user, nika.id)), r.data.map((x) => x.user));

	server.close();
	console.log(`\n${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
})();
