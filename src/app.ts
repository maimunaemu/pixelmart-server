import cors from "cors";
import express from "express";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./config/auth.js";
import { errorHandler } from "./middlewares/error-handler.js";
import { healthRouter } from "./modules/health/health.routes.js";
import { profileRouter } from "./modules/profile/profile.routes.js";
import { categoriesRouter } from "./modules/categories/categories.routes.js";
import { productsRouter } from "./modules/products/products.routes.js";
import { sellerApplicationsRouter } from "./modules/seller-applications/seller-applications.routes.js";
import { reviewsRouter } from "./modules/reviews/reviews.routes.js";
import { ordersRouter, paymentsRouter } from "./modules/orders/orders.routes.js";
import { adminRouter } from "./modules/admin/admin.routes.js";
import { dashboardRouter } from "./modules/dashboard/dashboard.routes.js";
import { recommendationsRouter } from "./modules/recommendations/recommendations.routes.js";
import { sellersRouter } from "./modules/sellers/sellers.routes.js";
import { HttpError } from "./utils/http-error.js";

const app = express();
const authHandler = toNodeHandler(auth);

app.disable("x-powered-by");
const clientCors = cors({
  origin: process.env.CLIENT_URL ?? "http://localhost:3000",
  credentials: true,
});
app.use((req, res, next) => {
  if (req.path === "/api/payments" || req.path.startsWith("/api/payments/")) {
    next();
    return;
  }
  clientCors(req, res, next);
});

app.all("/api/auth", authHandler);
app.all("/api/auth/*", authHandler);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false, limit: "32kb" }));
app.use("/api/payments", paymentsRouter);
app.use("/api/health", healthRouter);
app.use("/api/categories", categoriesRouter);
app.use("/api/products", productsRouter);
app.use("/api/seller-applications", sellerApplicationsRouter);
app.use("/api/reviews", reviewsRouter);
app.use("/api/sellers", sellersRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/admin", adminRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/recommendations", recommendationsRouter);
app.use("/api/profile", profileRouter);

app.use((_req, _res, next) => {
  next(new HttpError(404, "Route not found"));
});
app.use(errorHandler);

export default app;
