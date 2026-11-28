require("dotenv").config();
const mongoose = require("mongoose");
const Category = require("../models/Category");
const Product = require("../models/Product");
const User = require("../models/User");
const bcrypt = require("bcryptjs");

async function seed() {
	// The demo accounts' password comes from .env, so it is never written in code or pushed
	if (!process.env.SEED_PASSWORD || process.env.SEED_PASSWORD.length < 8) {
		throw new Error("Set SEED_PASSWORD (8+ characters) in .env first");
	}
	await mongoose.connect(process.env.MONGO_URI);
	console.log("Connected. Clearing old products and categories...");

	// Careful: this deletes everything in these two collections.
	await Product.deleteMany({});
	await Category.deleteMany({});

	// The RotorLab demo shop: drone parts. Prices are in lari.
	const cats = await Category.insertMany([
		{ name: "Motors", slug: "motors" },
		{ name: "Frames", slug: "frames" },
		{ name: "ESCs", slug: "escs" },
		{ name: "Flight controllers", slug: "flight-controllers" },
		{ name: "Batteries", slug: "batteries" },
		{ name: "Props", slug: "props" },
		{ name: "Cameras", slug: "cameras" },
		{ name: "VTX", slug: "vtx" },
	]);
	const cat = Object.fromEntries(cats.map((c) => [c.slug, c._id]));
	const s = (pairs) => pairs.map(([label, value]) => ({ label, value }));

	await Product.insertMany([
		// Motors
		{ title: "2207 1950KV motor", brand: "Kestrel", price: 189, stock: 7, category: cat.motors, specs: s([["KV", "1950"], ["Size", "2207"], ["Weight", "33 g"], ["Shaft", "5 mm titanium"], ["Mount", "16 × 16 mm, M3"], ["Voltage", "6S (22.2 V)"]]), description: "Smooth, punchy motors for freestyle. Titanium shaft, curved magnets and a one-piece bell that survives crashes. Set of 4: two clockwise, two counter-clockwise." },
		{ title: "2306 2450KV motor", brand: "Kestrel", price: 54, stock: 12, category: cat.motors, specs: s([["KV", "2450"], ["Size", "2306"], ["Weight", "31 g"], ["Voltage", "4S (14.8 V)"]]), description: "A fast 4S motor for racing builds." },
		{ title: "1404 3800KV motor", brand: "Volt", price: 39, stock: 0, category: cat.motors, specs: s([["KV", "3800"], ["Size", "1404"], ["Weight", "9 g"], ["Voltage", "4S (14.8 V)"]]), description: "Tiny motor for 3-inch toothpick drones." },
		{ title: "2207.5 1860KV motor", brand: "Aerio", price: 58, stock: 4, category: cat.motors, specs: s([["KV", "1860"], ["Size", "2207"], ["Weight", "35 g"], ["Voltage", "6S (22.2 V)"]]), description: "Extra torque for heavy GoPro builds." },
		{ title: "2004 1700KV motor", brand: "Volt", price: 44, stock: 9, category: cat.motors, specs: s([["KV", "1700"], ["Size", "2004"], ["Weight", "26 g"], ["Voltage", "6S (22.2 V)"]]), description: "Light and efficient for long-range 4-inch builds." },
		{ title: "2806.5 1300KV motor", brand: "Aerio", price: 69, stock: 2, category: cat.motors, specs: s([["KV", "1300"], ["Size", "2806"], ["Weight", "52 g"], ["Voltage", "6S (22.2 V)"]]), description: "For 7-inch long-range cruisers." },
		// Frames
		{ title: "5-inch carbon frame", brand: "Kestrel", price: 145, stock: 6, category: cat.frames, specs: s([["Size", "5 inch"], ["Arms", "5 mm"], ["Weight", "112 g"], ["Layout", "True-X"]]), description: "A stiff True-X frame with 5 mm arms that you can replace one by one." },
		{ title: "3-inch toothpick frame", brand: "Volt", price: 65, stock: 10, category: cat.frames, specs: s([["Size", "3 inch"], ["Arms", "3 mm"], ["Weight", "28 g"]]), description: "Light frame for small indoor and park builds." },
		{ title: "7-inch long-range frame", brand: "Aerio", price: 210, stock: 3, category: cat.frames, specs: s([["Size", "7 inch"], ["Arms", "6 mm"], ["Weight", "165 g"]]), description: "Room for a big battery and a GPS." },
		// ESCs
		{ title: "45A 4-in-1 ESC", brand: "Volt", price: 129, stock: 5, category: cat.escs, specs: s([["Current", "45 A"], ["Mount", "30 × 30"], ["Weight", "14 g"]]), description: "BLHeli_32 ESC for 6S freestyle builds." },
		{ title: "60A 4-in-1 ESC", brand: "Kestrel", price: 169, stock: 3, category: cat.escs, specs: s([["Current", "60 A"], ["Mount", "30 × 30"], ["Weight", "17 g"]]), description: "Headroom for heavy builds and hard punch-outs." },
		// Flight controllers
		{ title: "F7 flight controller", brand: "Aerio", price: 115, stock: 1, category: cat["flight-controllers"], specs: s([["Chip", "STM32F7"], ["Mount", "30 × 30"], ["Weight", "8 g"]]), description: "Fast F7 chip with 6 UARTs and Bluetooth setup." },
		{ title: "F4 flight controller", brand: "Volt", price: 79, stock: 8, category: cat["flight-controllers"], specs: s([["Chip", "STM32F4"], ["Mount", "20 × 20"], ["Weight", "5 g"]]), description: "A good first flight controller." },
		// Batteries
		{ title: "6S 1300 mAh battery", brand: "Volt", price: 85, stock: 14, category: cat.batteries, specs: s([["Cells", "6S"], ["Capacity", "1300 mAh"], ["Weight", "205 g"]]), description: "The standard 5-inch freestyle pack." },
		{ title: "4S 850 mAh battery", brand: "Volt", price: 45, stock: 20, category: cat.batteries, specs: s([["Cells", "4S"], ["Capacity", "850 mAh"], ["Weight", "98 g"]]), description: "For 3-inch builds." },
		{ title: "3S 650 mAh battery", brand: "Aerio", price: 32, stock: 0, category: cat.batteries, specs: s([["Cells", "3S"], ["Capacity", "650 mAh"], ["Weight", "58 g"]]), description: "Small pack for whoops and trainers." },
		// Props
		{ title: "5.1-inch tri-blade props", brand: "Kestrel", price: 18, stock: 40, category: cat.props, specs: s([["Size", "5.1 inch"], ["Blades", "3"], ["Weight", "4 g"]]), description: "2 sets (8 props). Grippy and tough." },
		{ title: "7-inch bi-blade props", brand: "Aerio", price: 24, stock: 25, category: cat.props, specs: s([["Size", "7 inch"], ["Blades", "2"], ["Weight", "7 g"]]), description: "Efficient props for long range." },
		// Cameras and VTX
		{ title: "1200TVL FPV camera", brand: "Aerio", price: 75, stock: 9, category: cat.cameras, specs: s([["Lines", "1200 TVL"], ["Size", "19 mm"], ["Weight", "6 g"]]), description: "Clear picture in bright sun and in shade." },
		{ title: "5.8 GHz 800 mW VTX", brand: "Volt", price: 65, stock: 11, category: cat.vtx, specs: s([["Band", "5.8 GHz"], ["Power", "25 to 800 mW"], ["Mount", "20 × 20"]]), description: "Sends the camera picture to your goggles." },
	]);

	// Demo users. Only accounts ending in @example.com are removed, real ones stay.
	const passwordHash = await bcrypt.hash(process.env.SEED_PASSWORD, 10);
	await User.deleteMany({ email: /@example\.com$/ });
	await User.insertMany([
		{ name: "Admin Test", email: "admin@example.com", passwordHash, role: "admin" },
		{ name: "Nika Beridze", email: "nika@example.com", passwordHash },
		{ name: "Mari Kapanadze", email: "mari@example.com", passwordHash },
		{ name: "Blocked Test", email: "blocked@example.com", passwordHash, isBlocked: true },
	]);

	const categoryCount = await Category.countDocuments();
	const productCount = await Product.countDocuments();
	const userCount = await User.countDocuments();
	console.log(`Done: ${categoryCount} categories, ${productCount} products, ${userCount} users.`);
	await mongoose.disconnect();
}

seed().catch((err) => {
	console.error("Seed failed:", err.message);
	process.exit(1);
});