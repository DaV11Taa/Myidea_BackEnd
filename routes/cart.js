const express = require("express");
const mongoose = require("mongoose");
const Cart = require("../models/Cart");
const Product = require("../models/Product");
const { PRODUCT_FIELDS, cartView } = require("../utils/cart");
const { priceProblem } = require("../utils/stripePrice");

const router = express.Router();

// Nobody needs 500 keyboards in one order
const MAX_QUANTITY = 10;

function stockMessage(product) {
	return product.stock === 0 ? "Out of stock" : `Only ${product.stock} left`;
}

// GET /api/cart → my cart, with today's prices
router.get("/", async (req, res) => {
	res.json(await cartView(req.user.id));
});

// POST /api/cart/items → add a product to my cart
// Body: { "productId": "...", "quantity": 1 }
router.post("/items", async (req, res) => {
	const { productId, quantity = 1 } = req.body || {};
	const qty = Number(quantity);
	if (!mongoose.isObjectIdOrHexString(productId)) {
		return res.status(400).json({ message: "productId is not a valid id" });
	}
	if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QUANTITY) {
		return res.status(400).json({ message: `quantity must be a whole number from 1 to ${MAX_QUANTITY}` });
	}

	const product = await Product.findById(productId).select(PRODUCT_FIELDS);
	if (!product || !product.isActive) return res.status(404).json({ message: "Product not found" });
	// Our price and Stripe's price must match, or the product is not for sale
	if (await priceProblem(product)) {
		return res.status(409).json({ message: "This product is not for sale right now" });
	}

	// My cart, or a new empty one
	const cart = (await Cart.findOne({ user: req.user.id })) || new Cart({ user: req.user.id, items: [] });
	const item = cart.items.find((i) => i.product.equals(productId));
	const newQty = (item ? item.quantity : 0) + qty;

	if (newQty > MAX_QUANTITY) {
		return res.status(400).json({ message: `At most ${MAX_QUANTITY} of one item` });
	}
	if (newQty > product.stock) return res.status(400).json({ message: stockMessage(product) });

	if (item) {
		item.quantity = newQty;
		item.priceSnapshot = product.price;
	} else {
		cart.items.push({ product: product._id, quantity: newQty, priceSnapshot: product.price });
	}
	await cart.save();
	res.json(await cartView(req.user.id));
});

// PUT /api/cart/items/:productId → change the quantity (0 removes the item)
// Body: { "quantity": 3 }
router.put("/items/:productId", async (req, res) => {
	const qty = Number((req.body || {}).quantity);
	if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QUANTITY) {
		return res.status(400).json({ message: `quantity must be a whole number from 0 to ${MAX_QUANTITY}` });
	}

	const cart = await Cart.findOne({ user: req.user.id });
	const item = cart?.items.find((i) => i.product.equals(req.params.productId));
	if (!item) return res.status(404).json({ message: "This product is not in your cart" });

	if (qty === 0) {
		cart.items.pull(item._id);
	} else {
		const product = await Product.findById(req.params.productId).select(PRODUCT_FIELDS);
		if (!product || !product.isActive) return res.status(404).json({ message: "Product not found" });
		if (qty > product.stock) return res.status(400).json({ message: stockMessage(product) });
		item.quantity = qty;
		item.priceSnapshot = product.price;
	}
	await cart.save();
	res.json(await cartView(req.user.id));
});

// DELETE /api/cart → empty my cart
router.delete("/", async (req, res) => {
	await Cart.updateOne({ user: req.user.id }, { $set: { items: [] } });
	res.json(await cartView(req.user.id));
});

module.exports = router;
