import express, { Router } from "express";
import { GridFSBucket, ObjectId, type Document } from "mongodb";
import { mongoDb } from "../../config/database.js";
import { verifyBuyer, verifySeller, verifyToken } from "../../middlewares/auth.js";
import {
  categories,
  currentUserId,
  ensureMarketplaceIndexes,
  orders,
  parseObjectId,
  positiveInteger,
  products,
  reviews,
  type Product,
  type ProductStatus,
} from "../marketplace.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";

export const productsRouter = Router();
const privateFiles = new GridFSBucket(mongoDb, { bucketName: "digitalProducts" });
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const allowedFileTypes: Record<string, string[]> = {
  zip: ["application/zip", "application/x-zip-compressed", "application/octet-stream"],
  pdf: ["application/pdf"],
  png: ["image/png"],
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  svg: ["image/svg+xml"],
  mp4: ["video/mp4"],
  txt: ["text/plain"],
};

function escapedRegex(input: string): RegExp {
  return new RegExp(input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

function publicProduct(product: Product) {
  const { fileId: _fileId, fileName: _fileName, demoSeedKey: _demoSeedKey, ...safeProduct } = product;
  return safeProduct;
}

function asString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw new HttpError(400, `${label} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value.trim();
}

function asImageUrl(value: unknown, label: string): string {
  const imageUrl = asString(value, label, 2048);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(imageUrl);
  } catch {
    throw new HttpError(400, `${label} must be a secure image URL`);
  }
  if (parsedUrl.protocol !== "https:") throw new HttpError(400, `${label} must be a secure image URL`);
  return imageUrl;
}

function asPrice(value: unknown, label: string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1000000) {
    throw new HttpError(400, `${label} must be a valid non-negative price`);
  }
  return Math.round(amount * 100) / 100;
}

function validFileSignature(extension: string, file: Buffer): boolean {
  switch (extension) {
    case "zip":
      return file.length >= 4 &&
        file[0] === 0x50 && file[1] === 0x4b &&
        [0x03, 0x05, 0x07].includes(file[2]) &&
        [0x04, 0x06, 0x08].includes(file[3]);
    case "pdf":
      return file.subarray(0, 5).toString("ascii") === "%PDF-";
    case "png":
      return file.length >= 8 && file.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "jpg":
    case "jpeg":
      return file.length >= 3 && file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff;
    case "svg":
      return /^(?:<\?xml[\s\S]*?\?>\s*)?<svg\b/i.test(file.toString("utf8").replace(/^\uFEFF/, "").trimStart());
    case "mp4":
      return file.length >= 12 && file.toString("ascii", 4, 8) === "ftyp";
    case "txt":
      if (file.includes(0)) return false;
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(file);
        return true;
      } catch {
        return false;
      }
    default:
      return false;
  }
}

async function productInput(body: unknown) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "A product object is required");
  }
  const input = body as Record<string, unknown>;
  const categoryId = asString(input.categoryId, "categoryId", 100);
  const category = await categories.findOne({ _id: parseObjectId(categoryId, "categoryId"), isActive: true });
  if (!category) throw new HttpError(400, "Choose an active category");

  const fileType = asString(input.fileType, "fileType", 16).toLowerCase().replace(/^\./, "");
  if (!allowedFileTypes[fileType]) throw new HttpError(400, "Unsupported digital file type");
  const rawTags = input.tags ?? [];
  const rawPreviews = input.previewImages ?? [];
  if (!Array.isArray(rawTags) || rawTags.length < 1 || rawTags.length > 20 || rawTags.some((tag) => typeof tag !== "string" || !tag.trim())) {
    throw new HttpError(400, "tags must contain 1-20 non-empty strings");
  }
  if (!Array.isArray(rawPreviews) || rawPreviews.length < 1 || rawPreviews.length > 10 || rawPreviews.some((url) => typeof url !== "string")) {
    throw new HttpError(400, "previewImages must contain 1-10 secure image URLs");
  }
  const price = asPrice(input.price, "price");
  const discountPrice = input.discountPrice == null || input.discountPrice === ""
    ? null
    : asPrice(input.discountPrice, "discountPrice");
  if (discountPrice !== null && (discountPrice >= price || price === 0)) {
    throw new HttpError(400, "discountPrice must be less than the regular price");
  }
  return {
    name: asString(input.name, "name", 120),
    shortDescription: asString(input.shortDescription, "shortDescription", 300),
    description: asString(input.description, "description", 10000),
    categoryId,
    categoryName: String(category.name),
    thumbnail: asImageUrl(input.thumbnail, "thumbnail"),
    previewImages: rawPreviews.map((url) => asImageUrl(url, "preview image")),
    price,
    discountPrice,
    tags: rawTags.map((tag) => (tag as string).trim().slice(0, 40)).filter(Boolean),
    fileType,
  };
}

async function productPipeline(
  match: Document,
  page: number,
  limit: number,
  sort: Document,
  finalPriceRange: Document,
) {
  const finalPrice = {
    $cond: [
      { $and: [{ $gt: ["$discountPrice", 0] }, { $lt: ["$discountPrice", "$price"] }] },
      "$discountPrice",
      "$price",
    ],
  };
  const result = await products.aggregate([
    { $match: match },
    { $addFields: { finalPrice } },
    ...(Object.keys(finalPriceRange).length ? [{ $match: { finalPrice: finalPriceRange } }] : []),
    { $sort: sort },
    {
      $facet: {
        items: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          { $lookup: {
            from: "users",
            let: { seller: { $convert: { input: "$sellerId", to: "objectId", onError: null, onNull: null } } },
            pipeline: [{ $match: { $expr: { $eq: ["$_id", "$$seller"] } } }, { $project: { name: 1, image: 1 } }],
            as: "creator",
          } },
          { $addFields: { creator: { $first: "$creator" } } },
          { $project: { finalPrice: 1, name: 1, shortDescription: 1, description: 1, categoryId: 1, categoryName: 1, thumbnail: 1, previewImages: 1, price: 1, discountPrice: 1, tags: 1, fileType: 1, fileSize: 1, status: 1, ratingAverage: 1, ratingCount: 1, totalSales: 1, createdAt: 1, sellerId: 1, creator: 1 } },
        ],
        total: [{ $count: "count" }],
      },
    },
  ]).toArray();
  const facet = result[0] as { items: Document[]; total: Array<{ count: number }> } | undefined;
  return { items: facet?.items ?? [], total: facet?.total[0]?.count ?? 0 };
}

function homeProductPipeline(sort: Document, limit: number) {
  return products.aggregate([
    { $match: { status: "approved" } },
    { $sort: sort },
    { $limit: limit },
    { $addFields: { creatorId: { $convert: { input: "$sellerId", to: "objectId", onError: null, onNull: null } } } },
    { $lookup: { from: "users", localField: "creatorId", foreignField: "_id", pipeline: [{ $project: { name: 1, image: 1 } }], as: "creator" } },
    { $addFields: { creator: { $first: "$creator" } } },
    { $project: { creatorId: 0, fileId: 0, fileName: 0, demoSeedKey: 0 } },
  ]);
}

productsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    await ensureMarketplaceIndexes();
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 12, 100);
    const match: Document = { status: "approved" };
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    if (search) {
      if (search.length > 100) throw new HttpError(400, "Search must be at most 100 characters");
      const regex = escapedRegex(search);
      const matchedUsers = await mongoDb.collection("users")
        .find({ name: regex }, { projection: { _id: 1 } }).limit(200).toArray();
      match.$or = [
        { name: regex },
        { description: regex },
        { shortDescription: regex },
        { tags: regex },
        { categoryName: regex },
        ...matchedUsers.map((user) => ({ sellerId: String(user._id) })),
      ];
    }

    const category = typeof req.query.category === "string" ? req.query.category : undefined;
    const categoryId = typeof req.query.categoryId === "string" ? req.query.categoryId : undefined;
    if (categoryId) {
      match.categoryId = String(parseObjectId(categoryId, "categoryId"));
    } else if (category) {
      const foundCategory = await categories.findOne({ slug: category, isActive: true });
      if (!foundCategory) {
        res.json({ products: [], pagination: { total: 0, page, limit, totalPages: 0 } });
        return;
      }
      match.categoryId = String(foundCategory._id);
    }
    if (typeof req.query.fileType === "string") match.fileType = req.query.fileType.toLowerCase().replace(/^\./, "");
    if (req.query.minRating !== undefined) {
      const minRating = Number(req.query.minRating);
      if (!Number.isFinite(minRating) || minRating < 0 || minRating > 5) throw new HttpError(400, "minRating must be between 0 and 5");
      match.ratingAverage = { $gte: minRating };
    }
    const finalPriceRange: Document = {};
    for (const [param, operator] of [["minPrice", "$gte"], ["maxPrice", "$lte"]] as const) {
      if (req.query[param] !== undefined) {
        const amount = Number(req.query[param]);
        if (!Number.isFinite(amount) || amount < 0) throw new HttpError(400, `${param} must be a non-negative number`);
        finalPriceRange[operator] = amount;
      }
    }
    const sortKey = typeof req.query.sort === "string" ? req.query.sort : "recent";
    const sortOptions: Record<string, Document> = {
      recent: { createdAt: -1 },
      price_asc: { finalPrice: 1, createdAt: -1 },
      price_desc: { finalPrice: -1, createdAt: -1 },
      popular: { totalSales: -1, createdAt: -1 },
      rating: { ratingAverage: -1, createdAt: -1 },
    };
    if (!sortOptions[sortKey]) throw new HttpError(400, "Unsupported product sort");
    const { items, total } = await productPipeline(match, page, limit, sortOptions[sortKey], finalPriceRange);
    res.json({
      products: items,
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
    });
  }),
);

productsRouter.get(
  "/featured",
  asyncHandler(async (_req, res) => {
    await ensureMarketplaceIndexes();
    const results = await homeProductPipeline({ createdAt: -1 }, 6).toArray();
    res.json({ products: results });
  }),
);

productsRouter.get(
  "/trending",
  asyncHandler(async (_req, res) => {
    await ensureMarketplaceIndexes();
    const results = await homeProductPipeline({ totalSales: -1, createdAt: -1 }, 8).toArray();
    res.json({ products: results });
  }),
);

productsRouter.get(
  "/recent",
  asyncHandler(async (_req, res) => {
    await ensureMarketplaceIndexes();
    const results = await homeProductPipeline({ createdAt: -1 }, 8).toArray();
    res.json({ products: results });
  }),
);

productsRouter.get(
  "/featured-creators",
  asyncHandler(async (_req, res) => {
    await ensureMarketplaceIndexes();
    const creators = await products.aggregate([
      { $match: { status: "approved" } },
      { $group: { _id: "$sellerId", publishedProducts: { $sum: 1 }, sales: { $sum: "$totalSales" } } },
      { $sort: { sales: -1, publishedProducts: -1 } },
      { $limit: 6 },
      { $addFields: { creatorId: { $convert: { input: "$_id", to: "objectId", onError: null, onNull: null } } } },
      { $lookup: { from: "users", localField: "creatorId", foreignField: "_id", as: "user" } },
      { $unwind: "$user" },
      { $project: { _id: 0, id: "$user._id", name: "$user.name", image: "$user.image", publishedProducts: 1 } },
    ]).toArray();
    res.json({ creators });
  }),
);

productsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const product = await products.findOne({
      _id: parseObjectId(req.params.id),
      status: "approved",
    });
    if (!product) throw new HttpError(404, "Product not found");
    const creator = await mongoDb.collection("users").findOne(
      { _id: parseObjectId(product.sellerId, "sellerId") },
      { projection: { name: 1, image: 1, bio: 1 } },
    );
    const productReviews = await mongoDb.collection("reviews").aggregate([
      { $match: { productId: String(product._id), isRemoved: { $ne: true }, isDemoData: { $ne: true } } },
      { $sort: { createdAt: -1 } },
      { $limit: 100 },
      { $addFields: { reviewer: { $convert: { input: "$buyerId", to: "objectId", onError: null, onNull: null } } } },
      { $lookup: { from: "users", localField: "reviewer", foreignField: "_id", as: "buyer" } },
      { $unwind: "$buyer" },
      { $project: { rating: 1, comment: 1, createdAt: 1, reviewerName: "$buyer.name" } },
    ]).toArray();
    res.json({ product: publicProduct(product), creator, reviews: productReviews });
  }),
);

productsRouter.get(
  "/:id/download",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    const buyerId = currentUserId(req);
    const product = await products.findOne({
      _id: parseObjectId(req.params.id),
      fileId: { $exists: true },
    });
    if (!product?.fileId) throw new HttpError(404, "Digital file not found");
    const paidOrder = await orders.findOne({
      buyerId,
      status: "paid",
      "items.productId": String(product._id),
    }, { sort: { paidAt: -1 }, projection: { _id: 1 } });
    if (!paidOrder) throw new HttpError(403, "A paid purchase is required to download this product");
    await orders.updateOne(
      { _id: paidOrder._id, buyerId, status: "paid" },
      { $set: { "items.$[purchasedProduct].lastDownloadedAt": new Date() } },
      { arrayFilters: [{ "purchasedProduct.productId": String(product._id) }] },
    );
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${(product.fileName ?? "download").replace(/["\\\r\n]/g, "_")}"`);
    const stream = privateFiles.openDownloadStream(product.fileId);
    stream.on("error", (error: Error) => {
      if (!res.headersSent) res.status(404).json({ message: "Digital file is unavailable" });
      else res.destroy(error);
    });
    stream.pipe(res);
  }),
);

productsRouter.post(
  "/",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    await ensureMarketplaceIndexes();
    const now = new Date();
    const fields = await productInput(req.body);
    const product = {
      ...fields,
      _id: new ObjectId(),
      sellerId: currentUserId(req),
      fileSize: 0,
      status: "pending" as const,
      ratingAverage: 0,
      ratingCount: 0,
      totalSales: 0,
      createdAt: now,
      updatedAt: now,
    };
    await products.insertOne(product);
    res.status(201).json({ product: publicProduct(product) });
  }),
);

productsRouter.get(
  "/seller/mine",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    await ensureMarketplaceIndexes();
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const statuses: ProductStatus[] = ["pending", "approved", "rejected", "archived"];
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    if (status && !statuses.includes(status as ProductStatus)) throw new HttpError(400, "Unsupported product status");
    const filter = { sellerId: currentUserId(req), ...(status ? { status: status as ProductStatus } : {}) };
    const [items, total] = await Promise.all([
      products.find(filter).project({ fileId: 0, fileName: 0 }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      products.countDocuments(filter),
    ]);
    res.json({ products: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

productsRouter.get(
  "/seller/:id",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    const product = await products.findOne({
      _id: parseObjectId(req.params.id),
      sellerId: currentUserId(req),
    });
    if (!product) throw new HttpError(404, "Product not found");
    res.json({ product: publicProduct(product) });
  }),
);

productsRouter.patch(
  "/:id",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    const id = parseObjectId(req.params.id);
    const product = await products.findOne({ _id: id, sellerId: currentUserId(req) });
    if (!product) throw new HttpError(404, "Product not found");
    if (product.status === "archived") throw new HttpError(409, "Archived products cannot be edited");
    const fields = await productInput(req.body);
    await products.updateOne(
      { _id: id, sellerId: currentUserId(req) },
      { $set: { ...fields, status: "pending", updatedAt: new Date() }, $unset: { rejectionReason: "" } },
    );
    res.json({ message: "Product updated and submitted for approval" });
  }),
);

productsRouter.delete(
  "/:id",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    const id = parseObjectId(req.params.id);
    const product = await products.findOne({ _id: id, sellerId: currentUserId(req) });
    if (!product) throw new HttpError(404, "Product not found");
    const activeOrders = await orders.countDocuments({
      status: { $in: ["pending", "paid"] },
      "items.productId": String(id),
    });
    if (product.totalSales > 0 || activeOrders > 0) {
      throw new HttpError(409, "Products with purchases or pending payments must be archived, not deleted");
    }
    if (product.fileId) await privateFiles.delete(product.fileId);
    await reviews.deleteMany({ productId: String(id) });
    await products.deleteOne({ _id: id, sellerId: currentUserId(req) });
    res.json({ message: "Product deleted" });
  }),
);

productsRouter.post(
  "/:id/archive",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    const result = await products.updateOne(
      { _id: parseObjectId(req.params.id), sellerId: currentUserId(req), status: { $ne: "archived" } },
      { $set: { status: "archived", updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new HttpError(404, "Product not found");
    res.json({ message: "Product archived" });
  }),
);

productsRouter.post(
  "/:id/unarchive",
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    const result = await products.updateOne(
      { _id: parseObjectId(req.params.id), sellerId: currentUserId(req), status: "archived" },
      { $set: { status: "pending", updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new HttpError(404, "Archived product not found");
    res.json({ message: "Product returned to pending approval" });
  }),
);

productsRouter.put(
  "/:id/file",
  verifyToken,
  verifySeller,
  express.raw({ type: "*/*", limit: "4mb" }),
  asyncHandler(async (req, res) => {
    const productId = parseObjectId(req.params.id);
    const product = await products.findOne({ _id: productId, sellerId: currentUserId(req) });
    if (!product) throw new HttpError(404, "Product not found");
    if (product.status === "archived") throw new HttpError(409, "Archived products cannot be changed");
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, "A digital file body is required");
    if (req.body.length > MAX_FILE_BYTES) throw new HttpError(413, "Digital files must be 4 MB or smaller");
    const fileName = req.header("x-file-name")?.trim() ?? "";
    if (!fileName || fileName.length > 255) throw new HttpError(400, "Provide a valid x-file-name header");
    const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
    const mimeType = (req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!allowedFileTypes[extension] || !allowedFileTypes[extension].includes(mimeType)) {
      throw new HttpError(415, "The file extension and content type are not supported");
    }
    if (extension !== product.fileType) throw new HttpError(400, "Uploaded file type must match the product's declared file type");
    if (!validFileSignature(extension, req.body)) throw new HttpError(415, "Uploaded file contents do not match the declared file type");
    const upload = privateFiles.openUploadStream(`${productId}-${Date.now()}-${fileName}`, {
      metadata: { productId: String(productId), sellerId: currentUserId(req), contentType: mimeType },
    });
    upload.end(req.body);
    await new Promise<void>((resolve, reject) => {
      upload.once("finish", resolve);
      upload.once("error", reject);
    });
    const priorFileId = product.fileId;
    await products.updateOne(
      { _id: productId, sellerId: currentUserId(req) },
      { $set: { fileId: upload.id, fileName, fileSize: req.body.length, status: "pending", updatedAt: new Date() }, $unset: { rejectionReason: "" } },
    );
    if (priorFileId) await privateFiles.delete(priorFileId);
    res.json({ message: "Private digital file uploaded", fileSize: req.body.length, status: "pending" });
  }),
);
