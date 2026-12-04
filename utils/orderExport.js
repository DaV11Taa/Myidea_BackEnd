const ExcelJS = require("exceljs");
const { orderNumber } = require("./orderFilter");

// The columns of the export, in order. CSV and Excel both use this list.
const COLUMNS = [
	{ key: "number", header: "Order", width: 10 },
	{ key: "date", header: "Date", width: 18 },
	{ key: "customer", header: "Customer", width: 22 },
	{ key: "email", header: "Email", width: 28 },
	{ key: "items", header: "Items", width: 48 },
	{ key: "quantity", header: "Pieces", width: 8 },
	{ key: "total", header: "Total", width: 10 },
	{ key: "currency", header: "Currency", width: 9 },
	{ key: "status", header: "Status", width: 11 },
	{ key: "payment", header: "Payment", width: 10 },
	{ key: "paidAt", header: "Paid at", width: 18 },
];

// One order → one row: plain values a person can read
function orderRow(order) {
	return {
		number: `#${orderNumber(order)}`, // the # keeps Excel from reading 12E345 as a number
		date: order.createdAt,
		customer: order.user?.name || "",
		email: order.email || order.user?.email || "",
		items: order.items.map((item) => `${item.quantity} × ${item.title}`).join("; "),
		quantity: order.items.reduce((sum, item) => sum + item.quantity, 0),
		total: order.total,
		currency: String(order.currency || "").toUpperCase(),
		status: order.status,
		payment: order.paymentStatus,
		paidAt: order.paidAt || null,
	};
}

// 2026-12-04T16:05:00Z → "2026-12-04 20:05" (the server's time zone)
function dateText(date) {
	if (!date) return "";
	const d = new Date(date);
	const two = (n) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

// One CSV cell. Quotes around a value with a comma, quote or line break, and its quotes doubled.
// A value starting with = + - @ would run as a formula in Excel, so it gets a ' in front.
function csvCell(value) {
	let text = value instanceof Date ? dateText(value) : String(value ?? "");
	if (/^[=+\-@]/.test(text)) text = `'${text}`;
	if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
	return text;
}

// Orders → the text of a .csv file
function ordersToCsv(orders) {
	const lines = [COLUMNS.map((c) => csvCell(c.header)).join(",")];
	for (const order of orders) {
		const row = orderRow(order);
		lines.push(COLUMNS.map((c) => csvCell(c.key === "total" ? row.total.toFixed(2) : row[c.key])).join(","));
	}
	// \uFEFF at the start tells Excel the file is UTF-8, so ქართული names stay readable
	return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

// Orders → the bytes of an .xlsx file with two sheets: Orders, and Items (one row per product bought)
async function ordersToXlsx(orders) {
	const workbook = new ExcelJS.Workbook();

	const sheet = workbook.addWorksheet("Orders", { views: [{ state: "frozen", ySplit: 1 }] });
	sheet.columns = COLUMNS;
	for (const order of orders) sheet.addRow(orderRow(order));
	sheet.getRow(1).font = { bold: true };
	sheet.getColumn("date").numFmt = "yyyy-mm-dd hh:mm";
	sheet.getColumn("paidAt").numFmt = "yyyy-mm-dd hh:mm";
	sheet.getColumn("total").numFmt = "0.00";
	sheet.autoFilter = { from: "A1", to: { row: 1, column: COLUMNS.length } };

	const items = workbook.addWorksheet("Items", { views: [{ state: "frozen", ySplit: 1 }] });
	items.columns = [
		{ key: "number", header: "Order", width: 10 },
		{ key: "date", header: "Date", width: 18 },
		{ key: "title", header: "Product", width: 34 },
		{ key: "price", header: "Price", width: 10 },
		{ key: "quantity", header: "Pieces", width: 8 },
		{ key: "lineTotal", header: "Line total", width: 12 },
		{ key: "status", header: "Status", width: 11 },
	];
	for (const order of orders) {
		for (const item of order.items) {
			items.addRow({
				number: `#${orderNumber(order)}`,
				date: order.createdAt,
				title: item.title,
				price: item.price,
				quantity: item.quantity,
				lineTotal: Math.round(item.price * item.quantity * 100) / 100,
				status: order.status,
			});
		}
	}
	items.getRow(1).font = { bold: true };
	items.getColumn("date").numFmt = "yyyy-mm-dd hh:mm";
	items.getColumn("price").numFmt = "0.00";
	items.getColumn("lineTotal").numFmt = "0.00";

	return workbook.xlsx.writeBuffer();
}

module.exports = { COLUMNS, orderRow, csvCell, ordersToCsv, ordersToXlsx, dateText };
