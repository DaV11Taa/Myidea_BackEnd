# Myidea_BackEnd

Express 5 + MongoDB (Mongoose) API for the RotorLab demo shop: products, categories, users, admin, cart, Stripe Checkout, orders with Stripe webhooks, admin orders (export, refunds), sales analytics, customers and a sitemap.

## .env (never pushed to GitHub)

```
MONGO_URI=mongodb+srv://...
JWT_SECRET=a-long-random-string
CLIENT_URL=http://localhost:5173
SEED_PASSWORD=at-least-8-characters
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
CURRENCY=gel
CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...
```

The same values go into Vercel → Project → Settings → Environment Variables. `CLIENT_URL` there is the shop's address (its Vercel address, or its own domain): CORS, Stripe's return pages and the sitemap use it. `STRIPE_WEBHOOK_SECRET` locally comes from `stripe listen`; on Vercel it is the signing secret of the Stripe event destination that points to `/api/webhooks/stripe`.

All dates are counted in Tbilisi time (`utils/time.js`, UTC+4), also on Vercel, whose clock runs on UTC.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the API on http://localhost:3000 and restart on every save |
| `npm run seed` | Delete all products and categories, then add the drone-part demo data and the @example.com users |
| `npm run stripe:prices` | Give every product a Stripe Price with the same amount (test key only). Run it after `seed` |
| `npm test` | Cart, checkout, orders, webhook, admin orders, analytics, customers and sitemap tests. No database or Stripe needed |

## Routes

| Route | Who |
| --- | --- |
| `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me` | everyone / logged in |
| `GET /api/products`, `GET /api/categories` (+ `/:id`) | everyone; changes need an admin |
| `/api/users`, `/api/uploads`, `/api/admin/stats` | admin |
| `GET /api/shop/products` | everyone: only active products whose price matches Stripe. Filters: `?search ?category ?brand ?inStock ?minPrice ?maxPrice ?sort ?page ?limit` |
| `GET /api/shop/products/:id`, `GET /api/shop/facets` | everyone: item page, sidebar counts |
| `GET /api/shop/price-check` | admin: every product and why it is hidden |
| `GET /api/cart`, `POST /api/cart/items`, `PUT /api/cart/items/:productId`, `DELETE /api/cart` | logged in: my cart |
| `POST /api/checkout/session`, `GET /api/checkout/session/:id` | logged in (not blocked): pay for my cart on Stripe, then check the result |
| `POST /api/webhooks/stripe` | Stripe only (signed): finishes or cancels orders |
| `GET /api/orders/mine` | logged in: my orders |
| `GET /api/admin/orders` (+ `/export?format=csv\|xlsx`, `/:id`, `PATCH /:id/status`, `POST /:id/refund`) | admin: filters `?status ?search ?from ?to ?sort ?page ?limit` |
| `GET /api/admin/analytics?from&to` | admin: revenue, orders, average order, new customers, sales per day, best sellers, statuses |
| `GET /api/admin/customers` (+ `/:id`, `PATCH /:id`) | admin: customers with orders and money spent; note; block |
| `GET /sitemap.xml` | everyone: the shop's pages for search engines (the frontend passes its own /sitemap.xml on to here) |

A product is for sale only when its `stripePriceId` points to an active, one-time Stripe Price with the same amount and currency as `price`.
