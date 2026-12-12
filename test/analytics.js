// Tests for the dashboard numbers and customer management (Lesson 13).
// No real database: a small in-memory copy, with aggregation pipelines run by "mingo",
// a library that understands MongoDB's pipeline language. Run: npm test
process.env.JWT_SECRET = "test-secret";
process.env.STRIPE_SECRET_KEY = "sk_test_fake";
process.env.CLIENT_URL = "http://localhost:5173";
const mongoose = require("mongoose");
mongoose.connect = async () => {}; // no real database in tests
const jwt = require("jsonwebtoken");
const { Aggregator } = require("mingo");

const User = require("../models/User");
const Order = require("../models/Order");
const Cart = require("../models/Cart");
const stores = new Map([[User, new Map()], [Order, new Map()], [Cart, new Map()]]);
const db = (Model) => stores.get(Model);
const plain = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => String(a) === String(b);
const DATE_KEYS = ["createdAt", "updatedAt", "paidAt"];

// Stored docs keep ids as text; for a pipeline, dates become real Dates again
const forPipeline = (doc) => {
	const d = { ...doc };
	for (const k of DATE_KEYS) if (d[k]) d[k] = new Date(d[k]);
	return d;
};
// ObjectIds in a pipeline become text, to match the stored docs
const idsToText = (v) => {
	if (v instanceof mongoose.Types.ObjectId) return String(v);
	if (v instanceof Date || v instanceof RegExp) return v;
	if (Array.isArray(v)) return v.map(idsToText);
	if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, idsToText(x)]));
	return v;
};
function fieldMatches(have, want) {
	if (want instanceof RegExp) return want.test(String(have ?? ""));
	if (want && typeof want === "object" && !mongoose.isValidObjectId(want) && !(want instanceof Date)) {
		const t = (x) => (x instanceof Date ? x.getTime() : x);
		const v = DATE_KEYS.length && typeof have === "string" && /^\d{4}-\d\d-\d\dT/.test(have) ? new Date(have).getTime() : have;
		if ("$gte" in want && !(v >= t(want.$gte))) return false;
		if ("$lt" in want && !(v < t(want.$lt))) return false;
		if ("$in" in want && !want.$in.some((x) => same(x, have))) return false;
		return true;
	}
	return same(have, want);
}
function matches(doc, filter = {}) {
	return Object.entries(filter).every(([key, want]) => (key === "$or" ? want.some((f) => matches(doc, f)) : fieldMatches(doc[key], want)));
}
function chain(Model, value, opts = {}) {
	const result = () => {
		if (Array.isArray(value)) {
			const [[key, dir]] = Object.entries(opts.sort || { createdAt: -1 });
			return [...value].sort((a, b) => (a[key] > b[key] ? dir : a[key] < b[key] ? -dir : 0)).map((d) => Model.hydrate(plain(d)));
		}
		return value ? Model.hydrate(plain(value)) : null;
	};
	const self = { then: (ok, bad) => Promise.resolve().then(result).then(ok, bad) };
	// .select("-passwordHash") leaves that field out, like Mongoose
	self.select = (spec) => {
		const drop = String(spec || "").split(" ").filter((f) => f.startsWith("-")).map((f) => f.slice(1));
		const strip = (d) => (d ? Object.fromEntries(Object.entries(d).filter(([k]) => !drop.includes(k))) : d);
		return chain(Model, Array.isArray(value) ? value.map(strip) : strip(value), opts);
	};
	self.populate = () => self;
	self.sort = (s) => chain(Model, value, { ...opts, sort: s });
	return self;
}
for (const [Model, store] of stores) {
	const list = (filter) => [...store.values()].filter((d) => matches(d, filter));
	Model.find = (filter) => chain(Model, list(filter));
	Model.findOne = (filter) => chain(Model, list(filter)[0]);
	Model.findById = (id) => chain(Model, store.get(String(id)));
	Model.countDocuments = async (filter) => list(filter).length;
	Model.findOneAndUpdate = async (filter, update, options) => {
		const doc = list(filter)[0];
		if (!doc) return null;
		const next = new Model({ ...doc, ...(update.$set || update) });
		if (options?.runValidators) await next.validate();
		Object.assign(doc, plain(update.$set || update));
		return { ...chain(Model, doc), select: () => chain(Model, doc) };
	};
	Model.aggregate = async (pipeline) => {
		const collections = { orders: [...db(Order).values()].map(forPipeline), users: [...db(User).values()].map(forPipeline) };
		const agg = new Aggregator(idsToText(pipeline), { collectionResolver: (name) => collections[name] });
		return agg.run([...store.values()].map(forPipeline));
	};
}
// findOneAndUpdate(...).select(...) in the routes: make the result thenable AND selectable
const origFOU = User.findOneAndUpdate;
User.findOneAndUpdate = (...args) => {
	const p = origFOU(...args);
	return { then: (ok, bad) => p.then((r) => (r ? r : null)).then(ok, bad), select: () => ({ then: (ok, bad) => p.then((r) => (r ? Promise.resolve(r) : null)).then(ok, bad) }) };
};

function addUser(name, role = "customer", createdAt = "2026-10-01T10:00:00.000Z", extra = {}) {
	const u = new User({ name, email: `${name.toLowerCase()}@example.com`, passwordHash: "secret-hash", role, ...extra });
	db(User).set(String(u._id), { ...plain(u.toObject()), createdAt, updatedAt: createdAt });
	return { id: String(u._id), token: jwt.sign({ sub: String(u._id), role }, process.env.JWT_SECRET) };
}
const productA = String(new mongoose.Types.ObjectId());
const productB = String(new mongoose.Types.ObjectId());
function addOrder(user, status, paidAt, items, createdAt = paidAt || "2026-12-01T10:00:00.000Z") {
	const total = items.reduce((s, i) => s + i.price * i.quantity, 0);
	const o = new Order({ user: user.id, items, total, status, paymentStatus: status === "pending" ? "unpaid" : status === "cancelled" ? "refunded" : "paid" });
	db(Order).set(String(o._id), { ...plain(o.toObject()), createdAt, updatedAt: createdAt, ...(paidAt ? { paidAt } : {}) });
	return String(o._id);
}
const A = (quantity) => ({ product: productA, title: "2207 motor", price: 189, quantity });
const B = (quantity) => ({ product: productB, title: "5-inch frame", price: 145, quantity });

const admin = addUser("Boss", "admin");
const nika = addUser("Nika", "customer", "2026-11-28T10:00:00.000Z");
const mari = addUser("Mari", "customer", "2026-12-02T10:00:00.000Z");
const giorgi = addUser("Giorgi", "customer", "2026-11-01T10:00:00.000Z");
const ana = addUser("Ana", "customer", "2026-12-03T10:00:00.000Z"); // never bought

// Period under test: 2026-12-01 .. 2026-12-04 (Tbilisi). Previous: 2026-11-27 .. 2026-11-30.
addOrder(nika, "paid", "2026-12-01T08:00:00.000Z", [A(1), B(1)]); // 334, Dec 1
addOrder(nika, "shipped", "2026-12-03T21:30:00.000Z", [A(2)]); // 378, 01:30 on Dec 4 in Tbilisi!
addOrder(mari, "delivered", "2026-12-02T12:00:00.000Z", [B(1)]); // 145, Dec 2
addOrder(mari, "cancelled", "2026-12-02T13:00:00.000Z", [A(5)]); // refunded: not a sale
addOrder(giorgi, "pending", null, [A(1)], "2026-12-03T09:00:00.000Z"); // never paid: not a sale
addOrder(giorgi, "paid", "2026-11-30T19:30:00.000Z", [B(2)]); // 290, 23:30 on Nov 30 in Tbilisi: previous period
addOrder(giorgi, "paid", "2026-11-28T10:00:00.000Z", [A(1)]); // 189, previous period

const app = require("../server");
let base;
let pass = 0, fail = 0;
function check(name, cond, extra) {
	if (cond) { pass++; console.log("PASS", name); }
	else { fail++; console.log("FAIL", name, extra !== undefined ? JSON.stringify(extra) : ""); }
}
async function req(method, url, { token, body } = {}) {
	const headers = {};
	if (token) headers.Authorization = `Bearer ${token}`;
	if (body !== undefined) headers["Content-Type"] = "application/json";
	const res = await fetch(base + url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
	let data = null;
	try { data = await res.json(); } catch {}
	return { status: res.status, data };
}

(async () => {
	const server = app.listen(0);
	base = `http://127.0.0.1:${server.address().port}`;
	let r;

	// ================= time.js =================
	const time = require("../utils/time");
	check("time: a Tbilisi day starts at 20:00 UTC the day before", time.startOfDay("2026-12-04").toISOString() === "2026-12-03T20:00:00.000Z");
	check("time: 21:30 UTC on Dec 3 is Dec 4 in Tbilisi", time.dayOf("2026-12-03T21:30:00Z") === "2026-12-04");
	check("time: addDays crosses months", time.addDays("2026-11-30", 1) === "2026-12-01" && time.addDays("2026-12-01", -1) === "2026-11-30");
	check("time: dateTimeText shows the shop clock", time.dateTimeText("2026-12-03T21:30:00Z") === "2026-12-04 01:30");
	check("time: not a date → null", time.startOfDay("04.12.2026") === null && time.startOfDay("2026-13-40") === null);

	// ================= analytics =================
	r = await req("GET", "/api/admin/analytics?from=2026-12-01&to=2026-12-04", { token: admin.token });
	const a = r.data;
	check("analytics: 200 with the period and the one before", r.status === 200 && a.period.days === 4 && a.previous.from === "2026-11-27" && a.previous.to === "2026-11-30", a && [a.period, a.previous]);
	check("analytics: revenue counts paid + shipped + delivered only", a.summary.revenue === 334 + 378 + 145, a.summary);
	check("analytics: orders, pieces, buyers", a.summary.orders === 3 && a.summary.pieces === 5 && a.summary.buyers === 2, a.summary);
	check("analytics: average order", a.summary.averageOrder === Math.round((857 / 3) * 100) / 100, a.summary.averageOrder);
	check("analytics: new customers who registered in the period", a.summary.newCustomers === 2, a.summary.newCustomers);
	check("analytics: change vs the previous period, in %", a.changes.revenue === Math.round(((857 - 479) / 479) * 1000) / 10 && a.changes.orders === 50, a.changes);
	check("analytics: one row per day, days without sales are 0", a.salesByDay.length === 4 && a.salesByDay.map((d) => d.day).join() === "2026-12-01,2026-12-02,2026-12-03,2026-12-04", a.salesByDay);
	check("analytics: a sale at 01:30 Tbilisi counts for that Tbilisi day", a.salesByDay[3].revenue === 378 && a.salesByDay[2].revenue === 0, a.salesByDay);
	check("analytics: per-day totals add up to the summary", a.salesByDay.reduce((s, d) => s + d.revenue, 0) === a.summary.revenue);
	check("analytics: top products by revenue", a.topProducts.length === 2 && a.topProducts[0].title === "2207 motor" && a.topProducts[0].pieces === 3 && a.topProducts[0].revenue === 567 && a.topProducts[1].revenue === 290, a.topProducts);
	check("analytics: statuses of orders created in the period", a.statuses.paid === 1 && a.statuses.shipped === 1 && a.statuses.delivered === 1 && a.statuses.cancelled === 1 && a.statuses.pending === 1, a.statuses);

	r = await req("GET", "/api/admin/analytics?from=2026-11-27&to=2026-11-30", { token: admin.token });
	check("analytics: a sale at 23:30 Tbilisi stays on its own day", r.data.salesByDay.find((d) => d.day === "2026-11-30").revenue === 290 && r.data.summary.revenue === 479, r.data.salesByDay);
	r = await req("GET", "/api/admin/analytics?from=2026-10-01&to=2026-10-03", { token: admin.token });
	check("analytics: a quiet period is zeros, and change is null (not Infinity)", r.data.summary.revenue === 0 && r.data.summary.averageOrder === 0 && r.data.changes.revenue === null && r.data.salesByDay.every((d) => d.revenue === 0), r.data);
	r = await req("GET", "/api/admin/analytics", { token: admin.token });
	check("analytics: without dates → the last 30 days, ending today in Tbilisi", r.status === 200 && r.data.period.days === 30 && r.data.period.to === time.dayOf(new Date()), r.data.period);
	r = await req("GET", "/api/admin/analytics?from=2026-12-05&to=2026-12-01", { token: admin.token });
	check("analytics: from after to → 400", r.status === 400 && /on or before/.test(r.data.message), r.data);
	r = await req("GET", "/api/admin/analytics?from=2020-01-01&to=2026-12-01", { token: admin.token });
	check("analytics: more than a year → 400", r.status === 400 && /at most 366/.test(r.data.message), r.data);
	r = await req("GET", "/api/admin/analytics?from=yesterday", { token: admin.token });
	check("analytics: not a date → 400", r.status === 400 && /2026-12-01/.test(r.data.message), r.data);
	r = await req("GET", "/api/admin/analytics", { token: nika.token });
	check("analytics as a customer → 403", r.status === 403);

	// ================= customers list =================
	r = await req("GET", "/api/admin/customers", { token: admin.token });
	check("customers: only customers, with pages", r.status === 200 && r.data.total === 4 && r.data.items.every((c) => c.role === "customer"), r.data);
	const byName = Object.fromEntries(r.data.items.map((c) => [c.name, c]));
	check("customers: orders and total spent count sales only", byName.Nika.ordersCount === 2 && byName.Nika.totalSpent === 712 && byName.Mari.ordersCount === 1 && byName.Mari.totalSpent === 145 && byName.Giorgi.totalSpent === 479, byName);
	check("customers: a customer who never bought is 0, not missing", byName.Ana.ordersCount === 0 && byName.Ana.totalSpent === 0 && byName.Ana.lastOrderAt === null, byName.Ana);
	check("customers: last order is the latest payment", new Date(byName.Nika.lastOrderAt).toISOString() === "2026-12-03T21:30:00.000Z", byName.Nika.lastOrderAt);
	check("customers: sorted by total spent by default", r.data.items.map((c) => c.name).join() === "Nika,Giorgi,Mari,Ana", r.data.items.map((c) => c.name));
	check("customers: no password hash, no raw orders", r.data.items.every((c) => !("passwordHash" in c) && !("orders" in c)), r.data.items[0]);
	r = await req("GET", "/api/admin/customers?sort=newest", { token: admin.token });
	check("customers: ?sort=newest", r.data.items[0].name === "Ana", r.data.items.map((c) => c.name));
	r = await req("GET", "/api/admin/customers?sort=recent", { token: admin.token });
	check("customers: ?sort=recent puts the latest buyer first", r.data.items[0].name === "Nika", r.data.items.map((c) => c.name));
	r = await req("GET", "/api/admin/customers?search=MAR", { token: admin.token });
	check("customers: ?search finds a name, any capitals", r.data.total === 1 && r.data.items[0].name === "Mari", r.data);
	r = await req("GET", "/api/admin/customers?search=boss", { token: admin.token });
	check("customers: admins are not customers", r.data.total === 0, r.data);
	r = await req("GET", "/api/admin/customers?page=2&limit=3", { token: admin.token });
	check("customers: page 2", r.data.items.length === 1 && r.data.page === 2 && r.data.pages === 2, r.data);
	r = await req("GET", "/api/admin/customers", { token: nika.token });
	check("customers as a customer → 403", r.status === 403);

	// ================= one customer =================
	r = await req("GET", `/api/admin/customers/${giorgi.id}`, { token: admin.token });
	check("customer: profile, stats and every order", r.status === 200 && r.data.customer.name === "Giorgi" && r.data.orders.length === 3 && r.data.stats.ordersCount === 2 && r.data.stats.totalSpent === 479 && r.data.stats.averageOrder === 239.5, r.data && r.data.stats);
	check("customer: no password hash", !("passwordHash" in r.data.customer), r.data.customer);
	r = await req("GET", `/api/admin/customers/${mari.id}`, { token: admin.token });
	check("customer: refunded orders are counted apart", r.data.stats.refunded === 1 && r.data.stats.totalSpent === 145, r.data.stats);
	r = await req("GET", `/api/admin/customers/${admin.id}`, { token: admin.token });
	check("customer: an admin id → 404", r.status === 404);
	r = await req("GET", "/api/admin/customers/nonsense", { token: admin.token });
	check("customer: not an id → 404, not 500", r.status === 404);

	// ================= block and note =================
	r = await req("PATCH", `/api/admin/customers/${giorgi.id}`, { token: admin.token, body: { isBlocked: true, adminNote: "  Asked for a refund twice  " } });
	check("block: saved, note trimmed", r.status === 200 && r.data.isBlocked === true && r.data.adminNote === "Asked for a refund twice" && db(User).get(giorgi.id).isBlocked === true, r.data);
	r = await req("POST", "/api/checkout/session", { token: giorgi.token });
	check("block: a blocked customer cannot pay, even with a valid token", r.status === 403 && /blocked/.test(r.data.message), r);
	r = await req("PATCH", `/api/admin/customers/${giorgi.id}`, { token: admin.token, body: { isBlocked: "yes" } });
	check("block: isBlocked must be true or false", r.status === 400, r.data);
	r = await req("PATCH", `/api/admin/customers/${giorgi.id}`, { token: admin.token, body: { adminNote: "x".repeat(1001) } });
	check("note: longer than 1000 → 400", r.status === 400, r.data);
	r = await req("PATCH", `/api/admin/customers/${giorgi.id}`, { token: admin.token, body: {} });
	check("patch with nothing → 400", r.status === 400, r.data);
	r = await req("PATCH", `/api/admin/customers/${admin.id}`, { token: admin.token, body: { isBlocked: true } });
	check("block: an admin cannot be blocked from here", r.status === 404 && db(User).get(admin.id).isBlocked === false, r.data);
	r = await req("PATCH", `/api/admin/customers/${giorgi.id}`, { token: admin.token, body: { isBlocked: false } });
	check("unblock", r.status === 200 && r.data.isBlocked === false && r.data.adminNote === "Asked for a refund twice", r.data);
	r = await req("PATCH", `/api/admin/customers/${giorgi.id}`, { token: nika.token, body: { isBlocked: true } });
	check("block as a customer → 403", r.status === 403);

	server.close();
	console.log(`\n${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
})();
