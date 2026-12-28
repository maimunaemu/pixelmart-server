import { Router } from "express";
import { ObjectId, type Document } from "mongodb";
import { verifyAdmin, verifyBuyer, verifySeller, verifyToken } from "../../middlewares/auth.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";
import {
  currentUserId,
  ensureMarketplaceIndexes,
  orders,
  parseObjectId,
  positiveInteger,
  products,
  reviews,
  users,
} from "../marketplace.js";

export const dashboardRouter = Router();

dashboardRouter.get(
  "/buyer",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    await ensureMarketplaceIndexes();
    const buyerId = currentUserId(req);
    const [orderStats, boughtProducts, reviewCount, recentOrders, recentDownloads] = await Promise.all([
      orders.aggregate([
        { $match: { buyerId, status: "paid" } },
        { $group: { _id: null, totalPurchases: { $sum: 1 }, totalSpent: { $sum: "$amount" } } },
      ]).toArray(),
      orders.aggregate([
        { $match: { buyerId, status: "paid" } },
        { $unwind: "$items" },
        { $group: { _id: "$items.productId" } },
        { $count: "count" },
      ]).toArray(),
      reviews.countDocuments({ buyerId, isRemoved: { $ne: true } }),
      orders.find({ buyerId }).sort({ createdAt: -1 }).limit(5).project({ paymentValidation: 0 }).toArray(),
      orders.aggregate([
        { $match: { buyerId, status: "paid" } },
        { $unwind: "$items" },
        { $match: { "items.lastDownloadedAt": { $exists: true } } },
        { $sort: { "items.lastDownloadedAt": -1 } },
        { $limit: 5 },
        { $project: {
          _id: 0,
          orderId: "$_id",
          productId: "$items.productId",
          productName: "$items.name",
          downloadedAt: "$items.lastDownloadedAt",
        } },
      ]).toArray(),
    ]);
    res.json({
      stats: {
        totalPurchases: orderStats[0]?.totalPurchases ?? 0,
        totalSpent: Math.round(Number(orderStats[0]?.totalSpent ?? 0) * 100) / 100,
        downloadableProducts: boughtProducts[0]?.count ?? 0,
        totalReviews: reviewCount,
      },
      recentOrders,
      recentDownloads,
    });
  }),
);

dashboardRouter.get(
  "/buyer/purchases",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter = { buyerId: currentUserId(req) };
    const [items, total] = await Promise.all([
      orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
        .project({ paymentValidation: 0 }).toArray(),
      orders.countDocuments(filter),
    ]);
    res.json({ orders: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

dashboardRouter.get(
  "/buyer/reviews",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter = { buyerId: currentUserId(req), isRemoved: { $ne: true } };
    const [items, total] = await Promise.all([
      reviews.aggregate([
        { $match: filter },
        { $sort: { createdAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $addFields: { product: { $convert: { input: "$productId", to: "objectId", onError: null, onNull: null } } } },
        { $lookup: { from: "products", localField: "product", foreignField: "_id", as: "productInfo" } },
        { $unwind: { path: "$productInfo", preserveNullAndEmptyArrays: true } },
        { $project: { rating: 1, comment: 1, createdAt: 1, productId: 1, productName: "$productInfo.name" } },
      ]).toArray(),
      reviews.countDocuments(filter),
    ]);
    res.json({ reviews: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

dashboardRouter.get(
  "/seller",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    await ensureMarketplaceIndexes();
    const sellerId = currentUserId(req);
    const [productStatuses, sales, monthly, bestSelling, average] = await Promise.all([
      products.aggregate([
        { $match: { sellerId } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]).toArray(),
      orders.aggregate([
        { $match: { status: "paid", "items.sellerId": sellerId } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sellerId } },
        { $group: { _id: null, grossSales: { $sum: { $multiply: ["$items.price", "$items.quantity"] } }, saleCount: { $sum: "$items.quantity" } } },
      ]).toArray(),
      orders.aggregate([
        { $match: { status: "paid", "items.sellerId": sellerId } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sellerId } },
        { $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } },
          sales: { $sum: "$items.quantity" },
          gross: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
        } },
        { $sort: { _id: 1 } },
      ]).toArray(),
      products.find({ sellerId, status: "approved" })
        .project({ fileId: 0, fileName: 0 })
        .sort({ totalSales: -1 }).limit(5).toArray(),
      products.aggregate([
        { $match: { sellerId, ratingCount: { $gt: 0 } } },
        { $group: { _id: null, average: { $avg: "$ratingAverage" } } },
      ]).toArray(),
    ]);
    const counts = { total: 0, approved: 0, pending: 0, rejected: 0, archived: 0 };
    for (const entry of productStatuses) {
      const status = String(entry._id);
      if (status in counts) {
        counts[status as keyof typeof counts] = Number(entry.count);
        counts.total += Number(entry.count);
      }
    }
    const grossSales = Number(sales[0]?.grossSales ?? 0);
    res.json({
      stats: {
        products: counts,
        totalSales: Number(sales[0]?.saleCount ?? 0),
        grossSales: Math.round(grossSales * 100) / 100,
        commission: Math.round(grossSales * 10) / 100,
        earnings: Math.round(grossSales * 90) / 100,
        averageRating: Math.round(Number(average[0]?.average ?? 0) * 100) / 100,
      },
      monthly: monthly.map((month) => ({
        month: month._id,
        sales: month.sales,
        gross: Math.round(Number(month.gross) * 100) / 100,
        commission: Math.round(Number(month.gross) * 10) / 100,
        earnings: Math.round(Number(month.gross) * 90) / 100,
      })),
      bestSellingProducts: bestSelling,
    });
  }),
);

dashboardRouter.get(
  "/seller/sales",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const sellerId = currentUserId(req);
    const match = { status: "paid", "items.sellerId": sellerId };
    const [facet] = await orders.aggregate([
      { $match: match },
      { $unwind: "$items" },
      { $match: { "items.sellerId": sellerId } },
      { $sort: { paidAt: -1 } },
      { $facet: {
        sales: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          { $project: {
            orderId: "$_id",
            productId: "$items.productId",
            product: "$items.name",
            quantity: "$items.quantity",
            purchaseDate: "$paidAt",
            grossSale: { $multiply: ["$items.price", "$items.quantity"] },
            commission: { $multiply: [{ $multiply: ["$items.price", "$items.quantity"] }, 0.1] },
            netEarnings: { $multiply: [{ $multiply: ["$items.price", "$items.quantity"] }, 0.9] },
          } },
        ],
        total: [{ $count: "count" }],
      } },
    ]).toArray();
    const count = facet?.total[0]?.count ?? 0;
    res.json({
      sales: facet?.sales ?? [],
      pagination: { total: count, page, limit, totalPages: Math.ceil(count / limit) },
    });
  }),
);

dashboardRouter.get(
  "/seller/earnings",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    const sellerId = currentUserId(req);
    const [summary, monthly] = await Promise.all([
      orders.aggregate([
        { $match: { status: "paid", "items.sellerId": sellerId } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sellerId } },
        { $group: { _id: null, gross: { $sum: { $multiply: ["$items.price", "$items.quantity"] } } } },
      ]).toArray(),
      orders.aggregate([
        { $match: { status: "paid", "items.sellerId": sellerId } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sellerId } },
        { $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } },
          gross: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
          sales: { $sum: "$items.quantity" },
        } },
        { $sort: { _id: 1 } },
      ]).toArray(),
    ]);
    const gross = Number(summary[0]?.gross ?? 0);
    res.json({
      totals: {
        gross: Math.round(gross * 100) / 100,
        commission: Math.round(gross * 10) / 100,
        net: Math.round(gross * 90) / 100,
      },
      monthly: monthly.map((row) => ({
        month: row._id,
        sales: row.sales,
        gross: Math.round(Number(row.gross) * 100) / 100,
        commission: Math.round(Number(row.gross) * 10) / 100,
        net: Math.round(Number(row.gross) * 90) / 100,
      })),
    });
  }),
);

dashboardRouter.get(
  "/seller/reviews",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    const sellerId = currentUserId(req);
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter: Document = { sellerId, isRemoved: { $ne: true } };
    if (req.query.rating !== undefined) {
      const rating = Number(req.query.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, "Rating filter must be 1-5");
      filter.rating = rating;
    }
    if (typeof req.query.productId === "string") {
      const productId = String(parseObjectId(req.query.productId, "productId"));
      if (!await products.findOne({ _id: new ObjectId(productId), sellerId }, { projection: { _id: 1 } })) {
        throw new HttpError(404, "Seller product not found");
      }
      filter.productId = productId;
    }
    const [items, total] = await Promise.all([
      reviews.aggregate([
        { $match: filter },
        { $sort: { createdAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $addFields: { reviewer: { $convert: { input: "$buyerId", to: "objectId", onError: null, onNull: null } }, product: { $convert: { input: "$productId", to: "objectId", onError: null, onNull: null } } } },
        { $lookup: { from: "users", localField: "reviewer", foreignField: "_id", as: "buyer" } },
        { $lookup: { from: "products", localField: "product", foreignField: "_id", as: "productInfo" } },
        { $unwind: "$buyer" },
        { $unwind: "$productInfo" },
        { $project: { rating: 1, comment: 1, createdAt: 1, reviewerName: "$buyer.name", productName: "$productInfo.name" } },
      ]).toArray(),
      reviews.countDocuments(filter),
    ]);
    res.json({ reviews: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

dashboardRouter.get(
  "/admin",
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    await ensureMarketplaceIndexes();
    const [totalUsers, totalSellers, totalBuyers, totalProducts, pendingProducts, totalOrders, revenue, monthlySales, registrations, categories] =
      await Promise.all([
        users.countDocuments({}),
        users.countDocuments({ role: "seller" }),
        users.countDocuments({ role: "buyer" }),
        products.countDocuments({}),
        products.countDocuments({ status: "pending" }),
        orders.countDocuments({}),
        orders.aggregate([
          { $match: { status: "paid" } },
          { $group: { _id: null, amount: { $sum: "$amount" } } },
        ]).toArray(),
        orders.aggregate([
          { $match: { status: "paid" } },
          { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } }, sales: { $sum: 1 }, revenue: { $sum: "$amount" } } },
          { $sort: { _id: 1 } },
        ]).toArray(),
        users.aggregate([
          { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, users: { $sum: 1 } } },
          { $sort: { _id: 1 } },
        ]).toArray(),
        products.aggregate([
          { $group: { _id: "$categoryName", products: { $sum: 1 } } },
          { $sort: { products: -1 } },
        ]).toArray(),
      ]);
    res.json({
      stats: {
        totalUsers,
        totalSellers,
        totalBuyers,
        totalProducts,
        pendingApprovals: pendingProducts,
        totalOrders,
        verifiedGrossRevenue: Math.round(Number(revenue[0]?.amount ?? 0) * 100) / 100,
      },
      monthlySales: monthlySales.map((row) => ({ month: row._id, orders: row.sales, revenue: row.revenue })),
      registrations: registrations.map((row) => ({ month: row._id, users: row.users })),
      categoryDistribution: categories.map((row) => ({ category: row._id ?? "Uncategorized", products: row.products })),
    });
  }),
);

dashboardRouter.get(
  "/admin/orders",
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter: Document = {};
    if (typeof req.query.status === "string") filter.status = req.query.status;
    const [items, total] = await Promise.all([
      orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).project({ paymentValidation: 0 }).toArray(),
      orders.countDocuments(filter),
    ]);
    res.json({ orders: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);
