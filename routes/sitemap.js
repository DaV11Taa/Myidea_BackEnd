const express = require("express");
const Product = require("../models/Product");

const router = express.Router();

// Text inside XML: these five characters would break the file, so they are written as codes
function xmlText(value) {
	return String(value)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

// The list of pages we want Google to know about: the home page and every product on sale
function sitemapXml(site, products) {
	const pages = [{ loc: `${site}/` }];
	for (const p of products) {
		pages.push({ loc: `${site}/part/${p._id}`, lastmod: p.updatedAt });
	}
	const urls = pages.map((page) => {
		const lastmod = page.lastmod ? `<lastmod>${new Date(page.lastmod).toISOString().slice(0, 10)}</lastmod>` : "";
		return `  <url><loc>${xmlText(page.loc)}</loc>${lastmod}</url>`;
	});
	return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>
`;
}

// GET /sitemap.xml → the shop's pages, for search engines.
// The addresses use CLIENT_URL (the shop's domain), because that is where people open them.
router.get("/", async (req, res) => {
	const site = String(process.env.CLIENT_URL || "").replace(/\/+$/, "");
	// Hidden products are not for sale, so Google should not show them
	const products = await Product.find({ isActive: true }).select("_id updatedAt").sort({ updatedAt: -1 });
	res.type("application/xml");
	res.set("Cache-Control", "public, max-age=3600"); // Google may keep it for an hour
	res.send(sitemapXml(site, products));
});

module.exports = router;
module.exports.sitemapXml = sitemapXml;
