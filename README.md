# PixelMart Server

PixelMart is a digital-goods marketplace where buyers discover and purchase creator-made products and sellers publish and manage their work. This repository contains the Express API, Better Auth integration, and MongoDB-backed marketplace services. It is deployed on Vercel.

## Live services

- Client: [pixelmart-client-red.vercel.app](https://pixelmart-client-red.vercel.app)
- API server: [pixelmart-server-seven.vercel.app](https://pixelmart-server-seven.vercel.app)

## Key features

- Marketplace APIs for users, categories, products, seller applications, reviews, orders, payments, and recommendations.
- Better Auth email/password authentication with optional Google sign-in.
- Buyer checkout with SSLCommerz, payment validation, and access to paid product downloads.
- Seller product management, sales and earnings summaries, and review statistics.
- Admin tools for user and product moderation, marketplace orders, and dashboard analytics.
- MongoDB-backed product metadata, reviews, orders, and private product files stored in GridFS.

The app's marketplace data uses the `users`, `categories`, `products`, `orders`, `reviews`, and `sellerApplications` collections. Better Auth uses the MongoDB adapter for authentication data.

## API routes

All application APIs are mounted under `/api`:

| Path | Area |
| --- | --- |
| `/api/auth/*` | Better Auth |
| `/api/health` | Health check |
| `/api/categories` | Categories |
| `/api/products` | Product discovery, seller product management, and downloads |
| `/api/seller-applications` | Seller applications |
| `/api/reviews` | Product reviews |
| `/api/sellers` | Seller and creator information |
| `/api/orders` | Buyer orders and checkout |
| `/api/payments` | Payment callbacks and validation |
| `/api/admin` | Admin operations |
| `/api/dashboard` | Buyer, seller, and admin dashboards |
| `/api/recommendations` | Product recommendations |
| `/api/profile` | Current user's profile |

## Authentication and authorization

The client sends requests to its own `/api/*` origin. Its Next.js rewrite forwards the request, including the browser's Better Auth cookie, to this server. Express sends `/api/auth` and `/api/auth/*` requests to Better Auth's Node handler.

Protected API routes use `verifyToken`. It converts the incoming Express headers for Better Auth and calls `auth.api.getSession`. For a valid session, the middleware validates the Better Auth user ID, looks up that user in MongoDB, and reads the user's role and status from the `users` collection before attaching the trusted account details to the Express request. A missing role defaults to `buyer`; a missing status defaults to `active`.

Role middleware is applied after session verification:

- `verifyAdmin` allows only the `admin` role.
- `verifySeller` allows only the `seller` role.
- `verifyBuyer` allows only the `buyer` role.

Authentication and authorization responses:

- **401 Unauthorized**: no Better Auth session, an invalid authenticated user ID, or a role middleware reached without an authenticated request user.
- **403 Forbidden**: the MongoDB account is missing or has `status: "blocked"`, or the authenticated role does not match the route's required role.

Role checks do not replace resource ownership checks. Seller product reads, edits, deletes, file changes, archive, and unarchive operations scope database queries to both the product ID and the current seller ID. Buyer order lists and details filter by the current buyer ID; review edits and deletes do the same. Review creation derives the buyer ID from the authenticated request and requires that buyer to have a paid purchase of the product. Queries for another user's resource return not-found responses rather than exposing the record.

## Aggregation pipelines

MongoDB aggregation pipelines provide database-side filtering, joins, grouping, and pagination for the marketplace:

- Product discovery matches approved products and requested filters, computes the effective price, sorts results, and uses `$facet` to return a page of products with its total count. Product cards and home sections use `$lookup` to attach creator information.
- Featured creators are grouped by seller and ranked by sales and published product counts. Product detail and review feeds filter removed/demo reviews, join reviewer or product details, and paginate the results.
- Buyer dashboards aggregate paid order totals, spending, distinct purchased products, and recent downloads.
- Seller dashboards unwind paid order items, group quantities and revenue by seller and month, and summarize product status and ratings.
- Admin dashboards group paid orders by month for order counts and revenue, registrations by month, and products by category.

## MongoDB indexes

`ensureMarketplaceIndexes` creates these indexes when marketplace routes initialize them (and when the seed script runs):

- **Users**: `(role, status)`; unique sparse `demoSeedKey`.
- **Categories**: unique `slug`; `(isActive, name)`.
- **Products**: `(status, createdAt)`; `(sellerId, status, createdAt)`; `(categoryId, status)`; `(status, totalSales)`; `(status, ratingAverage)`; unique sparse `demoSeedKey`; text index on `name`, `description`, `shortDescription`, and `tags`.
- **Orders**: `(buyerId, createdAt)`; `(status, createdAt)`; unique `transactionId`; unique sparse `demoSeedKey`; `items.sellerId`, `status`, and `paidAt`.
- **Reviews**: unique `(productId, buyerId)`; `(productId, createdAt)`; `(sellerId, createdAt)`; unique sparse `demoSeedKey`.
- **Seller applications**: unique `userId`; `(status, createdAt)`.

## Environment variables

Set environment variables in the server's local `.env` file or deployment environment. Do not commit secrets or `.env` files.

| Name | Purpose |
| --- | --- |
| `MONGODB_URI` | Required MongoDB connection string. |
| `BETTER_AUTH_SECRET` | Required Better Auth signing secret; must contain at least 32 characters. |
| `BETTER_AUTH_URL` | Better Auth server base URL; defaults to `CLIENT_URL` if omitted. |
| `CLIENT_URL` | Client origin used for CORS, Better Auth trusted origins, and payment redirects. |
| `PORT` | Optional Express listening port. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional pair for Google sign-in. |
| `SERVER_PUBLIC_URL` | Public server URL used to construct payment callback URLs. |
| `SSL_STORE_ID`, `SSL_STORE_PASSWORD`, `SSL_IS_LIVE` | SSLCommerz credentials and live/sandbox selection. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional Gemini recommendation service credentials and model selection. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Required by the seed command to create or promote the admin account. |

## Local setup

Use a Node.js version supported by the project and npm. A MongoDB database must be reachable by the server.

1. Install dependencies with `npm install`.
2. Configure `MONGODB_URI`, `BETTER_AUTH_SECRET`, `CLIENT_URL`, and `BETTER_AUTH_URL`. For local development, set `CLIENT_URL` to the client origin and `BETTER_AUTH_URL` to this server's origin.
3. Start the API with `npm run dev`.
4. In the client repository, configure `API_URL` to this server and start the client with `npm run dev`.
5. To load sample categories, users, products, private download files, and a seed admin account, configure `ADMIN_EMAIL` and `ADMIN_PASSWORD`, then run `npm run seed`. The seed does not create sample orders or reviews.

Available scripts:

```text
npm run dev
npm run build
npm start
npm run seed
npm run cleanup:demo-records
```

Run `npm run build` before `npm start`. The legacy `cleanup:demo-records` script modifies demo seller/product names, removes reviews carrying its seed marker, and recalculates affected product ratings; inspect the script and database target before running it.

## npm packages

Direct runtime dependencies: `better-auth`, `cors`, `dotenv`, `express`, and `mongodb`.

Development dependencies: `@types/cors`, `@types/express`, `@types/node`, `tsx`, and `typescript`.
