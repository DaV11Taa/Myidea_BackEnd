const { searchFilter } = require("./list");

// The orders a visitor or the admin can pick. Anything else falls back to "newest".
const SORTS = {
	newest: { createdAt: -1 },
	oldest: { createdAt: 1 },
	"price-asc": { price: 1 },
	"price-desc": { price: -1 },
	title: { title: 1 },
};

// "12" → 12, "" or "abc" → undefined
function toNumber(value) {
	if (value === undefined || value === "") return undefined;
	const n = Number(value);
	return Number.isNaN(n) ? undefined : n;
}

// ?search ?category ?brand ?inStock ?active ?minPrice ?maxPrice → a MongoDB filter
function productFilter(query) {
	const { search, category, brand, inStock, active, minPrice, maxPrice } = query;
	const filter = searchFilter(search, ["title", "description", "brand"]);

	if (category) filter.category = category;
	if (brand) filter.brand = brand;
	if (inStock === "true") filter.stock = { $gt: 0 };
	if (inStock === "false") filter.stock = 0;
	if (active === "true" || active === "false") filter.isActive = active === "true";

	const min = toNumber(minPrice);
	const max = toNumber(maxPrice);
	if (min !== undefined || max !== undefined) {
		filter.price = {};
		if (min !== undefined) filter.price.$gte = min;
		if (max !== undefined) filter.price.$lte = max;
	}
	return filter;
}

function productSort(sort) {
	return SORTS[sort] || SORTS.newest;
}

module.exports = { SORTS, toNumber, productFilter, productSort };
