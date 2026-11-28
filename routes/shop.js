const express = require("express");
const mongoose = require("mongoose");
const Product = require("../models/Product");
const { priceProblem } = require("../utils/stripePrice");
const { productFilter, productSort } = require("../utils/productFilter");
const { requireAuth, requireAdmin } = require("../middleware/auth");

const router = express.Router();

// Every product a customer may buy right now: active, and its price matches Stripe.
// The filters work like /api/products (?search ?category ?brand ?inStock ?minPrice ?maxPrice ?sort)
async function productsForSale(query = {}) {
	const filter = { ...productFilter({ ...query, active: undefined }), isActive: true };
	const products = await Product.find(filter).sort(productSort(query.sort)).populate("category", "name slug");
	const problems = await Promise.all(products.map((p) => priceProblem(p)));
	return products.filter((p, i) => problems[i] === null);
}

// GET /api/shop/products → what customers may buy
// Without ?page: a plain list. With ?page=1&limit=6: { items, total, page, pages }
router.get("/products", async (req, res) => {
	const products = await productsForSale(req.query);
	if (req.query.page === undefined) return res.json(products);

	const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
	const pages = Math.max(1, Math.ceil(products.length / limit));
	const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
	res.json({ items: products.slice((page - 1) * limit, page * limit), total: products.length, page, pages });
});

// GET /api/shop/facets → the numbers for the filter sidebar and the category tiles
router.get("/facets", async (req, res) => {
	const products = await productsForSale();
	const categories = new Map();
	const brands = new Map();
	for (const p of products) {
		if (p.category) {
			const key = String(p.category._id);
			const row = categories.get(key) || { _id: p.category._id, name: p.category.name, slug: p.category.slug, count: 0 };
			row.count++;
			categories.set(key, row);
		}
		if (p.brand) brands.set(p.brand, (brands.get(p.brand) || 0) + 1);
	}
	res.json({
		total: products.length,
		categories: [...categories.values()].sort((a, b) => a.name.localeCompare(b.name)),
		brands: [...brands.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)),
	});
});

// GET /api/shop/products/:id → one product for the item page (404 if it is not for sale)
router.get("/products/:id", async (req, res) => {
	if (!mongoose.isObjectIdOrHexString(req.params.id)) {
		return res.status(404).json({ message: "Product not found" });
	}
	const product = await Product.findById(req.params.id).populate("category", "name slug");
	if (!product || !product.isActive || (await priceProblem(product))) {
		return res.status(404).json({ message: "Product not found" });
	}
	res.json(product);
});

// GET /api/shop/price-check → for the admin: every product, and why it is hidden
router.get("/price-check", requireAuth, requireAdmin, async (req, res) => {
	const products = await Product.find({}).select("title price stripePriceId isActive");
	const rows = await Promise.all(
		products.map(async (p) => ({
			id: p._id,
			title: p.title,
			price: p.price,
			stripePriceId: p.stripePriceId || null,
			isActive: p.isActive,
			// fresh: always ask Stripe, so the admin sees a fix at once
			problem: await priceProblem(p, { fresh: true }),
		}))
	);
	res.json(rows);
});

module.exports = router;
