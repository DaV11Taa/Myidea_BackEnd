const express = require("express");
const Product = require("../models/Product");
const { findList } = require("../utils/list");
const { productFilter, productSort } = require("../utils/productFilter");

const router = express.Router();

// GET /api/products → list all
// Optional: ?search=text ?category=<id> ?brand=name ?inStock=true|false ?active=true|false
//           ?minPrice=10 ?maxPrice=50 ?sort=newest|oldest|price-asc|price-desc|title
//           ?page=1&limit=10
router.get("/", async (req, res) => {
	res.json(
		await findList(req, Product, productFilter(req.query), {
			sort: productSort(req.query.sort),
			populate: ["category", "name slug"],
		})
	);
});

// GET /api/products/:id → one product
router.get("/:id", async (req, res) => {
	const product = await Product.findById(req.params.id).populate("category", "name slug");
	if (!product) return res.status(404).json({ message: "Product not found" });
	res.json(product);
});

// POST /api/products → create
router.post("/", async (req, res) => {
	const product = await Product.create(req.body);
	res.status(201).json(product);
});

// PUT /api/products/:id → update
router.put("/:id", async (req, res) => {
	const product = await Product.findByIdAndUpdate(req.params.id, req.body, {
		returnDocument: "after",
		runValidators: true,
	});
	if (!product) return res.status(404).json({ message: "Product not found" });
	res.json(product);
});

// DELETE /api/products/:id → delete
router.delete("/:id", async (req, res) => {
	const product = await Product.findByIdAndDelete(req.params.id);
	if (!product) return res.status(404).json({ message: "Product not found" });
	res.json({ message: "Product deleted" });
});

module.exports = router;