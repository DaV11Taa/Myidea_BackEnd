// Tests for the sitemap (Lesson 13, SEO). No real database. Run: npm test
process.env.JWT_SECRET = "test-secret";
process.env.STRIPE_SECRET_KEY = "sk_test_fake";
process.env.CLIENT_URL = "https://rotorlab.example.com/"; // a trailing slash on purpose
const mongoose = require("mongoose");
mongoose.connect = async () => {};
const Product = require("../models/Product");

const id = () => String(new mongoose.Types.ObjectId());
const products = [
	{ _id: id(), title: "2207 motor", isActive: true, updatedAt: "2026-12-03T21:30:00.000Z" },
	{ _id: id(), title: "Frame <5\"> & arms", isActive: true, updatedAt: "2026-12-01T10:00:00.000Z" },
	{ _id: id(), title: "Old battery", isActive: false, updatedAt: "2026-11-01T10:00:00.000Z" },
];
let asked = null;
Product.find = (filter) => {
	asked = { filter };
	const result = products.filter((p) => Object.entries(filter).every(([k, v]) => p[k] === v));
	const chain = {
		select: (s) => ((asked.select = s), chain),
		sort: (s) => ((asked.sort = s), chain),
		then: (ok, bad) => Promise.resolve(result).then(ok, bad),
	};
	return chain;
};

const app = require("../server");
const { sitemapXml } = require("../routes/sitemap");
let pass = 0, fail = 0;
function check(name, cond, extra) {
	if (cond) { pass++; console.log("PASS", name); }
	else { fail++; console.log("FAIL", name, extra !== undefined ? JSON.stringify(extra) : ""); }
}

(async () => {
	const server = app.listen(0);
	const base = `http://localhost:${server.address().port}`;
	try {
		const res = await fetch(`${base}/sitemap.xml`);
		const xml = await res.text();
		check("200", res.status === 200, res.status);
		check("served as XML", /xml/.test(res.headers.get("content-type")), res.headers.get("content-type"));
		check("cached for an hour", res.headers.get("cache-control") === "public, max-age=3600");
		check("starts with the XML line", xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
		check("the sitemap namespace", xml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
		check("home page, no double slash", xml.includes("<loc>https://rotorlab.example.com/</loc>"), xml);
		check("active product with its address and day", xml.includes(`<loc>https://rotorlab.example.com/part/${products[0]._id}</loc><lastmod>2026-12-03</lastmod>`), xml);
		check("second active product", xml.includes(`/part/${products[1]._id}</loc>`));
		check("hidden product left out", !xml.includes(products[2]._id));
		check("3 addresses in all", (xml.match(/<url>/g) || []).length === 3);
		check("only active products asked for", asked.filter.isActive === true);
		check("only id and date read", asked.select === "_id updatedAt");
		check("no login needed", res.status !== 401);

		// Characters that would break XML are escaped
		const odd = sitemapXml("https://a.example.com", [{ _id: "x&y<z>", updatedAt: null }]);
		check("& < > escaped", odd.includes("<loc>https://a.example.com/part/x&amp;y&lt;z&gt;</loc>"), odd);
		check("no lastmod without a date", !odd.includes("lastmod>https://"));

		// The rest of the API is unchanged
		const health = await fetch(`${base}/health`);
		check("/health still answers", health.status !== 404, health.status);
	} finally {
		server.close();
	}
	console.log(`\n${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
})();
