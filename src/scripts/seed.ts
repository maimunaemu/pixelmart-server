import "dotenv/config";
import { randomBytes } from "node:crypto";
import { ObjectId, GridFSBucket, type Document, type WithId } from "mongodb";
import { auth } from "../config/auth.js";
import { connectToDatabase, mongoClient } from "../config/database.js";
import { ensureMarketplaceIndexes } from "../modules/marketplace.js";

const categories = [
  {
    name: "Website Templates",
    slug: "website-templates",
    description: "Ready-to-use website and landing page templates.",
  },
  {
    name: "UI Kits",
    slug: "ui-kits",
    description: "Interface kits and design systems for digital products.",
  },
  {
    name: "Graphics & Illustrations",
    slug: "graphics-illustrations",
    description: "Illustrations, icons, and other visual assets.",
  },
  {
    name: "Source Code",
    slug: "source-code",
    description: "Reusable source code and software packages.",
  },
  {
    name: "E-books",
    slug: "ebooks",
    description: "Digital books and written learning resources.",
  },
  {
    name: "Presentation Templates",
    slug: "presentation-templates",
    description: "Templates for presentations and slide decks.",
  },
];

interface DemoUser {
  key: string;
  email: string;
  name: string;
  role: "seller" | "buyer";
  image: string;
  bio: string;
}

interface DemoProduct {
  key: string;
  sellerKey: string;
  name: string;
  shortDescription: string;
  description: string;
  categorySlug: string;
  thumbnail: string;
  price: number;
  discountPrice: number | null;
  tags: string[];
  status: "approved" | "pending" | "rejected";
  rejectionReason?: string;
  fileContents: string;
}

const demoUsers: DemoUser[] = [
  {
    key: "seller-1",
    email: "demo-creator@pixelmart.local",
    name: "Avery Quinn (Sample Seller)",
    role: "seller",
    image: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=256&q=80",
    bio: "Sample creator profile for testing marketplace and seller features.",
  },
  {
    key: "seller-2",
    email: "creator-two@pixelmart.local",
    name: "Jordan Lee (Sample Seller)",
    role: "seller",
    image: "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=256&q=80",
    bio: "Sample creator profile; all seeded products and sales are test data.",
  },
  {
    key: "seller-3",
    email: "creator-three@pixelmart.local",
    name: "Riley Morgan (Sample Seller)",
    role: "seller",
    image: "https://images.unsplash.com/photo-1531123897727-8f129e1688ce?auto=format&fit=crop&w=256&q=80",
    bio: "Sample creator profile; all seeded products and sales are test data.",
  },
  {
    key: "buyer-1",
    email: "buyer-one@pixelmart.local",
    name: "Alex Carter (Sample Buyer)",
    role: "buyer",
    image: "https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=256&q=80",
    bio: "Sample buyer account for testing purchase and review history.",
  },
  {
    key: "buyer-2",
    email: "buyer-two@pixelmart.local",
    name: "Sam Rivera (Sample Buyer)",
    role: "buyer",
    image: "https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=256&q=80",
    bio: "Sample buyer account for testing purchase and review history.",
  },
  {
    key: "buyer-3",
    email: "buyer-three@pixelmart.local",
    name: "Taylor Kim (Sample Buyer)",
    role: "buyer",
    image: "https://images.unsplash.com/photo-1508214751196-bcfd4ca60f91?auto=format&fit=crop&w=256&q=80",
    bio: "Sample buyer account for testing purchase and review history.",
  },
];

const demoProducts: DemoProduct[] = [
  { key: "starter-brand-guide", sellerKey: "seller-1", name: "Minimal Brand Starter Guide", shortDescription: "A sample guide for planning a consistent visual identity.", description: "Sample digital guide covering color, typography, and asset handoff. This product is seeded for testing only.", categorySlug: "ebooks", thumbnail: "https://images.unsplash.com/photo-1558655146-d09347e92766?auto=format&fit=crop&w=1200&q=85", price: 12, discountPrice: 8, tags: ["branding", "guide", "identity"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nMinimal Brand Starter Guide\nThis small file is sample data for download-flow testing.\n" },
  { key: "landing-page-planning-kit", sellerKey: "seller-1", name: "Landing Page Planning Kit", shortDescription: "A sample planning resource for product landing pages.", description: "Sample planning notes for an audience, message, feature hierarchy, and conversion path. This product is seeded for testing only.", categorySlug: "website-templates", thumbnail: "https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=85", price: 18, discountPrice: null, tags: ["landing page", "planning", "web"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nLanding Page Planning Kit\nThis small file is sample data for download-flow testing.\n" },
  { key: "interface-design-notes", sellerKey: "seller-1", name: "Interface Design Notes", shortDescription: "Sample notes for accessible interface decisions.", description: "Sample reference covering layout, contrast, reusable components, and accessibility checks. This product is seeded for testing only.", categorySlug: "ebooks", thumbnail: "https://images.unsplash.com/photo-1516321318423-f06f85e504b3?auto=format&fit=crop&w=1200&q=85", price: 9, discountPrice: 6, tags: ["interface", "accessibility", "design"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nInterface Design Notes\nThis small file is sample data for download-flow testing.\n" },
  { key: "motion-ui-kit", sellerKey: "seller-1", name: "Motion UI Starter Kit", shortDescription: "Sample interface patterns for motion-ready UI.", description: "Sample UI kit notes for transitions, component states, and reduced-motion fallbacks. This product is seeded for testing only.", categorySlug: "ui-kits", thumbnail: "https://images.unsplash.com/photo-1559028012-481c04fa702d?auto=format&fit=crop&w=1200&q=85", price: 15, discountPrice: 11, tags: ["ui", "motion", "components"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nMotion UI Starter Kit\nThis small file is sample data for download-flow testing.\n" },
  { key: "vector-illustration-pack", sellerKey: "seller-2", name: "Vector Illustration Pack", shortDescription: "Sample illustration prompts and asset notes.", description: "A clearly labeled sample pack description for testing category discovery and digital downloads.", categorySlug: "graphics-illustrations", thumbnail: "https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=1200&q=85", price: 14, discountPrice: 10, tags: ["illustration", "vector", "graphics"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nVector Illustration Pack\nThis small file is sample data for download-flow testing.\n" },
  { key: "creator-icon-set", sellerKey: "seller-2", name: "Creator Icon Set", shortDescription: "Sample icon-system documentation for creators.", description: "Sample icon set notes showing file type, tags, category and price metadata in the catalog.", categorySlug: "graphics-illustrations", thumbnail: "https://images.unsplash.com/photo-1550859492-d5da9d8e45f3?auto=format&fit=crop&w=1200&q=85", price: 7, discountPrice: null, tags: ["icons", "graphics", "creator"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nCreator Icon Set\nThis small file is sample data for download-flow testing.\n" },
  { key: "react-dashboard-starter", sellerKey: "seller-2", name: "React Dashboard Starter Notes", shortDescription: "Sample source-code package documentation.", description: "A small text fixture describing a reusable dashboard starter; intended only to verify product purchase and access flows.", categorySlug: "source-code", thumbnail: "https://images.unsplash.com/photo-1555066931-4365d14bab8c?auto=format&fit=crop&w=1200&q=85", price: 22, discountPrice: 18, tags: ["react", "dashboard", "source code"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nReact Dashboard Starter Notes\nThis small file is sample data for download-flow testing.\n" },
  { key: "pitch-deck-layouts", sellerKey: "seller-2", name: "Pitch Deck Layout Notes", shortDescription: "Sample layout guidance for presentation decks.", description: "A sample presentation resource with a concise layout outline for testing presentation-category filters.", categorySlug: "presentation-templates", thumbnail: "https://images.unsplash.com/photo-1454165804606-c3d57bc86b40?auto=format&fit=crop&w=1200&q=85", price: 11, discountPrice: 9, tags: ["presentation", "slides", "pitch"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nPitch Deck Layout Notes\nThis small file is sample data for download-flow testing.\n" },
  { key: "portfolio-template", sellerKey: "seller-3", name: "Creator Portfolio Template Guide", shortDescription: "Sample guide to structuring a creator portfolio.", description: "Sample template guidance for organizing project stories, services, and contact details.", categorySlug: "website-templates", thumbnail: "https://images.unsplash.com/photo-1467232004584-a241de8bcf5d?auto=format&fit=crop&w=1200&q=85", price: 16, discountPrice: null, tags: ["portfolio", "website", "creator"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nCreator Portfolio Template Guide\nThis small file is sample data for download-flow testing.\n" },
  { key: "design-system-checklist", sellerKey: "seller-3", name: "Design System Checklist", shortDescription: "Sample checklist for reviewing design-system basics.", description: "Sample checklist covering tokens, component ownership, accessibility and documentation.", categorySlug: "ebooks", thumbnail: "https://images.unsplash.com/photo-1507842217343-583bb7270b66?auto=format&fit=crop&w=1200&q=85", price: 8, discountPrice: 5, tags: ["design system", "checklist", "ui"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nDesign System Checklist\nThis small file is sample data for download-flow testing.\n" },
  { key: "abstract-backgrounds", sellerKey: "seller-3", name: "Abstract Background Notes", shortDescription: "Sample visual asset notes for graphic backgrounds.", description: "Sample asset description for testing graphic products with private downloads.", categorySlug: "graphics-illustrations", thumbnail: "https://images.unsplash.com/photo-1557683316-973673baf926?auto=format&fit=crop&w=1200&q=85", price: 10, discountPrice: 7, tags: ["background", "abstract", "graphics"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nAbstract Background Notes\nThis small file is sample data for download-flow testing.\n" },
  { key: "presentation-theme", sellerKey: "seller-3", name: "Presentation Theme Starter", shortDescription: "Sample slide-theme planning notes.", description: "A sample presentation theme with notes for type scale, spacing and visual consistency.", categorySlug: "presentation-templates", thumbnail: "https://images.unsplash.com/photo-1517842645767-c639042777db?auto=format&fit=crop&w=1200&q=85", price: 13, discountPrice: 10, tags: ["presentation", "theme", "slides"], status: "approved", fileContents: "PIXELMART SAMPLE DOWNLOAD\nPresentation Theme Starter\nThis small file is sample data for download-flow testing.\n" },
  { key: "pending-ui-prototype", sellerKey: "seller-1", name: "Pending UI Prototype Notes", shortDescription: "Sample product awaiting moderation.", description: "Clearly labeled pending fixture used to exercise seller approval flows.", categorySlug: "ui-kits", thumbnail: "https://images.unsplash.com/photo-1559028012-481c04fa702d?auto=format&fit=crop&w=1200&q=85", price: 5, discountPrice: null, tags: ["pending", "ui"], status: "pending", fileContents: "PIXELMART SAMPLE PENDING DOWNLOAD\n" },
  { key: "pending-code-snippets", sellerKey: "seller-2", name: "Pending Code Snippets", shortDescription: "Sample source-code product awaiting moderation.", description: "Clearly labeled pending fixture used to exercise seller approval flows.", categorySlug: "source-code", thumbnail: "https://images.unsplash.com/photo-1555066931-4365d14bab8c?auto=format&fit=crop&w=1200&q=85", price: 6, discountPrice: null, tags: ["pending", "code"], status: "pending", fileContents: "PIXELMART SAMPLE PENDING DOWNLOAD\n" },
  { key: "pending-slide-layouts", sellerKey: "seller-3", name: "Pending Slide Layouts", shortDescription: "Sample presentation product awaiting moderation.", description: "Clearly labeled pending fixture used to exercise seller approval flows.", categorySlug: "presentation-templates", thumbnail: "https://images.unsplash.com/photo-1454165804606-c3d57bc86b40?auto=format&fit=crop&w=1200&q=85", price: 4, discountPrice: null, tags: ["pending", "slides"], status: "pending", fileContents: "PIXELMART SAMPLE PENDING DOWNLOAD\n" },
  { key: "rejected-logo-variants", sellerKey: "seller-1", name: "Rejected Logo Variant Sample", shortDescription: "Sample rejected product with a moderation reason.", description: "Clearly labeled rejected fixture used to verify rejection-reason visibility.", categorySlug: "graphics-illustrations", thumbnail: "https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=1200&q=85", price: 4, discountPrice: null, tags: ["rejected", "logo"], status: "rejected", rejectionReason: "Sample moderation reason: provide original assets and a complete usage license.", fileContents: "PIXELMART SAMPLE REJECTED DOWNLOAD\n" },
  { key: "rejected-web-theme", sellerKey: "seller-2", name: "Rejected Web Theme Sample", shortDescription: "Sample rejected product with a moderation reason.", description: "Clearly labeled rejected fixture used to verify rejection-reason visibility.", categorySlug: "website-templates", thumbnail: "https://images.unsplash.com/photo-1467232004584-a241de8bcf5d?auto=format&fit=crop&w=1200&q=85", price: 5, discountPrice: null, tags: ["rejected", "web"], status: "rejected", rejectionReason: "Sample moderation reason: required preview images are incomplete.", fileContents: "PIXELMART SAMPLE REJECTED DOWNLOAD\n" },
  { key: "rejected-ebook-layout", sellerKey: "seller-3", name: "Rejected Ebook Layout Sample", shortDescription: "Sample rejected product with a moderation reason.", description: "Clearly labeled rejected fixture used to verify rejection-reason visibility.", categorySlug: "ebooks", thumbnail: "https://images.unsplash.com/photo-1507842217343-583bb7270b66?auto=format&fit=crop&w=1200&q=85", price: 3, discountPrice: null, tags: ["rejected", "ebook"], status: "rejected", rejectionReason: "Sample moderation reason: product description needs to accurately match the downloadable file.", fileContents: "PIXELMART SAMPLE REJECTED DOWNLOAD\n" },
];

const demoReviewComments = [
  "Sample data only: this review record is included to test verified-purchase review displays.",
  "Sample data only: this purchased-product entry demonstrates the review moderation workflow.",
  "Sample data only: this fixture is linked to a seeded paid order for dashboard testing.",
  "Sample data only: use this record to verify ratings are recalculated from purchased items.",
  "Sample data only: this entry exercises the public review feed without representing a real customer.",
  "Sample data only: this record is synthetic test content, not a customer testimonial.",
];

async function ensureDemoUser(database: Awaited<ReturnType<typeof connectToDatabase>>, demoUser: DemoUser, now: Date) {
  const collection = database.collection("users");
  let user = await collection.findOne({ email: demoUser.email });
  if (!user) {
    const userId = new ObjectId();
    await collection.insertOne({
      _id: userId,
      name: demoUser.name,
      email: demoUser.email,
      emailVerified: false,
      image: demoUser.image,
      bio: demoUser.bio,
      role: demoUser.role,
      status: "active",
      demoSeedKey: demoUser.key,
      createdAt: now,
      updatedAt: now,
    });
    user = await collection.findOne({ _id: userId });
  } else {
    if (user.role === "admin") throw new Error(`Demo account email conflicts with an administrator: ${demoUser.email}`);
    await collection.updateOne(
      { _id: user._id },
      { $set: {
        name: demoUser.name,
        image: demoUser.image,
        bio: demoUser.bio,
        role: demoUser.role,
        status: "active",
        demoSeedKey: demoUser.key,
        updatedAt: now,
      } },
    );
    user = await collection.findOne({ _id: user._id });
  }
  if (!user) throw new Error(`Could not create demo account: ${demoUser.email}`);

  const authContext = await auth.$context;
  const userId = String(user._id);
  if (!await authContext.internalAdapter.findCredentialAccount(userId)) {
    const randomPassword = `${randomBytes(32).toString("base64url")}Aa1`;
    const password = await authContext.password.hash(randomPassword);
    await authContext.internalAdapter.createAccount({
      userId,
      providerId: "credential",
      accountId: userId,
      password,
    });
  }
  return user;
}

async function seed() {
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminEmail || !adminPassword) {
    throw new Error("ADMIN_EMAIL and ADMIN_PASSWORD must be configured");
  }

  if (
    adminPassword.length < 6 ||
    adminPassword.length > 128 ||
    !/[A-Z]/.test(adminPassword) ||
    !/[a-z]/.test(adminPassword)
  ) {
    throw new Error(
      "ADMIN_PASSWORD must be 6-128 characters and contain uppercase and lowercase letters",
    );
  }

  const database = await connectToDatabase();
  const users = database.collection("users");
  const existingAdmin = await users.findOne({ email: adminEmail });

  if (!existingAdmin) {
    await auth.api.signUpEmail({
      body: {
        email: adminEmail,
        password: adminPassword,
        name: "PixelMart Admin",
      },
      headers: new Headers({
        origin: process.env.CLIENT_URL ?? "http://localhost:3000",
      }),
    });
  } else {
    const userId = String(existingAdmin._id);
    const authContext = await auth.$context;
    const passwordHash = await authContext.password.hash(adminPassword);
    const credentialAccount =
      await authContext.internalAdapter.findCredentialAccount(userId);

    await authContext.internalAdapter.deleteUserSessions(userId);

    if (credentialAccount) {
      await authContext.internalAdapter.updatePassword(userId, passwordHash);
    } else {
      await authContext.internalAdapter.createAccount({
        userId,
        providerId: "credential",
        accountId: userId,
        password: passwordHash,
      });
    }
  }

  const adminResult = await users.updateOne(
    { email: adminEmail },
    { $set: { role: "admin", status: "active" } },
  );

  if (adminResult.matchedCount !== 1) {
    throw new Error("Admin account could not be created");
  }

  const categoryCollection = database.collection("categories");
  const now = new Date();

  for (const category of categories) {
    await categoryCollection.updateOne(
      { slug: category.slug },
      {
        $setOnInsert: {
          ...category,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        },
      },
      { upsert: true },
    );
  }

  await ensureMarketplaceIndexes();
  const bucket = new GridFSBucket(database, { bucketName: "digitalProducts" });
  const demoUserByKey = new Map<string, WithId<Document>>();
  for (const person of demoUsers) {
    demoUserByKey.set(person.key, await ensureDemoUser(database, person, now));
  }
  const productCollection = database.collection("products");
  const orderCollection = database.collection("orders");
  const reviewCollection = database.collection("reviews");
  const sellerApplications = database.collection("sellerApplications");
  const productByKey = new Map<string, WithId<Document>>();

  for (const [index, item] of demoProducts.entries()) {
    const seller = demoUserByKey.get(item.sellerKey);
    if (!seller) throw new Error(`Missing sample seller: ${item.sellerKey}`);
    const category = await categoryCollection.findOne({ slug: item.categorySlug, isActive: true });
    if (!category) throw new Error(`Active demo product category not found: ${item.categorySlug}`);
    const existing = await productCollection.findOne({ demoSeedKey: item.key });
    const fileName = `${item.key}.txt`;
    let fileId = existing?.fileId as ObjectId | undefined;
    if (fileId && !await database.collection("digitalProducts.files").findOne({ _id: fileId }, { projection: { _id: 1 } })) {
      fileId = undefined;
    }
    if (!fileId) {
      const upload = bucket.openUploadStream(fileName, {
        metadata: { productId: String(existing?._id ?? "seed"), sellerId: String(seller._id), contentType: "text/plain" },
      });
      upload.end(Buffer.from(item.fileContents, "utf8"));
      await new Promise<void>((resolve, reject) => {
        upload.once("finish", resolve);
        upload.once("error", reject);
      });
      fileId = upload.id;
    }
    const productId = existing?._id ?? new ObjectId();
    const createdAt = existing?.createdAt ?? new Date(now.getTime() - (index + 1) * 86400000);
    await productCollection.updateOne(
      { demoSeedKey: item.key },
      {
        $set: {
          demoSeedKey: item.key,
          sellerId: String(seller._id),
          name: item.name,
          shortDescription: item.shortDescription,
          description: item.description,
          categoryId: String(category._id),
          categoryName: category.name,
          thumbnail: item.thumbnail,
          previewImages: [item.thumbnail],
          price: item.price,
          discountPrice: item.discountPrice,
          tags: item.tags,
          fileType: "txt",
          fileSize: Buffer.byteLength(item.fileContents, "utf8"),
          fileId,
          fileName,
          status: item.status,
          ...(item.rejectionReason ? { rejectionReason: item.rejectionReason } : {}),
          updatedAt: now,
        },
        $setOnInsert: {
          _id: productId,
          ratingAverage: 0,
          ratingCount: 0,
          totalSales: 0,
          createdAt,
        },
        ...(item.rejectionReason ? {} : { $unset: { rejectionReason: "" } }),
      },
      { upsert: true },
    );
    const seededProduct = await productCollection.findOne({ demoSeedKey: item.key });
    if (!seededProduct) throw new Error(`Could not persist sample product: ${item.key}`);
    productByKey.set(item.key, seededProduct);
  }

  const approvedProducts = demoProducts.filter((product) => product.status === "approved");
  const buyerKeys = ["buyer-1", "buyer-2", "buyer-3"];
  const orderKeys: string[] = [];
  let orderIndex = 0;
  for (let monthOffset = 5; monthOffset >= 0; monthOffset -= 1) {
    for (let orderInMonth = 0; orderInMonth < 2; orderInMonth += 1) {
      const orderKey = `sample-paid-${monthOffset}-${orderInMonth}`;
      const itemDefinition = approvedProducts[orderIndex];
      const product = itemDefinition && productByKey.get(itemDefinition.key);
      const buyer = demoUserByKey.get(buyerKeys[orderIndex % buyerKeys.length]);
      if (!itemDefinition || !product || !buyer) throw new Error("Sample order references a missing buyer or product");
      const quantity = orderIndex % 3 === 0 ? 2 : 1;
      const unitPrice = Number(product.discountPrice ?? product.price);
      const amount = Math.round(unitPrice * quantity * 100) / 100;
      const paidAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthOffset, orderInMonth === 0 ? 6 : 20, 12));
      const transactionId = `DEMO-${orderKey.toUpperCase()}`;
      await orderCollection.updateOne(
        { demoSeedKey: orderKey },
        {
          $set: {
            demoSeedKey: orderKey,
            isDemoData: true,
            buyerId: String(buyer._id),
            buyerEmail: buyer.email,
            items: [{
              productId: String(product._id),
              sellerId: String(product.sellerId),
              name: String(product.name),
              price: unitPrice,
              quantity,
            }],
            subtotal: amount,
            amount,
            status: "paid",
            transactionId,
            gateway: "demo",
            createdAt: new Date(paidAt.getTime() - 60000),
            paidAt,
            paymentValidation: {
              valId: `SAMPLE-${orderKey}`,
              validatedAt: paidAt,
              gatewayStatus: "DEMO_SEED",
            },
          },
        },
        { upsert: true },
      );
      orderKeys.push(orderKey);
      orderIndex += 1;
    }
  }

  for (const [index, orderKey] of orderKeys.slice(0, demoReviewComments.length).entries()) {
    const order = await orderCollection.findOne({ demoSeedKey: orderKey, status: "paid" });
    const item = order?.items?.[0];
    if (!order || !item) throw new Error(`Sample review requires a seeded paid order: ${orderKey}`);
    const createdAt = new Date((order.paidAt ?? order.createdAt).getTime() + 86400000);
    await reviewCollection.updateOne(
      { demoSeedKey: `sample-review-${orderKey}` },
      {
        $set: {
          demoSeedKey: `sample-review-${orderKey}`,
          isDemoData: true,
          productId: item.productId,
          buyerId: order.buyerId,
          sellerId: item.sellerId,
          rating: index % 2 === 0 ? 5 : 4,
          comment: demoReviewComments[index],
          isRemoved: false,
          createdAt,
          updatedAt: createdAt,
        },
        $setOnInsert: { _id: new ObjectId() },
      },
      { upsert: true },
    );
  }

  const seededProductIds = approvedProducts
    .map((item) => productByKey.get(item.key)?._id)
    .filter((id): id is ObjectId => id instanceof ObjectId);
  const [salesByProduct, ratingsByProduct] = await Promise.all([
    orderCollection.aggregate([
      { $match: { status: "paid" } },
      { $unwind: "$items" },
      { $match: { "items.productId": { $in: seededProductIds.map(String) } } },
      { $group: { _id: "$items.productId", totalSales: { $sum: "$items.quantity" } } },
    ]).toArray(),
    reviewCollection.aggregate([
      { $match: { productId: { $in: seededProductIds.map(String) }, isRemoved: { $ne: true } } },
      { $group: { _id: "$productId", average: { $avg: "$rating" }, count: { $sum: 1 } } },
    ]).toArray(),
  ]);
  const salesMap = new Map(salesByProduct.map((entry) => [String(entry._id), Number(entry.totalSales)]));
  const ratingsMap = new Map(ratingsByProduct.map((entry) => [String(entry._id), entry]));
  await Promise.all(seededProductIds.map((id) => {
    const rating = ratingsMap.get(String(id));
    return productCollection.updateOne(
      { _id: id },
      { $set: {
        totalSales: salesMap.get(String(id)) ?? 0,
        ratingAverage: rating ? Math.round(Number(rating.average) * 100) / 100 : 0,
        ratingCount: rating ? Number(rating.count) : 0,
      } },
    );
  }));

  const pendingBuyer = demoUserByKey.get("buyer-3");
  if (!pendingBuyer) throw new Error("Sample application buyer is missing");
  await sellerApplications.updateOne(
    { userId: String(pendingBuyer._id) },
    {
      $set: {
        userId: String(pendingBuyer._id),
        storeName: "Taylor's Sample Digital Studio",
        storeDescription: "A clearly labeled sample seller application for validating the admin approval workflow.",
        status: "pending",
        createdAt: new Date(now.getTime() - 2 * 86400000),
        updatedAt: now,
      },
      $setOnInsert: { _id: new ObjectId() },
      $unset: { rejectionReason: "" },
    },
    { upsert: true },
  );

  const sellerKeys = demoUsers.filter((person) => person.role === "seller").map((person) => person.key);
  const buyerKeysForVerification = demoUsers.filter((person) => person.role === "buyer").map((person) => person.key);
  const [sellerCount, buyerCount, productStatuses, monthlyOrderCount, seededReviews, pendingApplication, seededProductFiles] = await Promise.all([
    users.countDocuments({ demoSeedKey: { $in: sellerKeys }, role: "seller", status: "active" }),
    users.countDocuments({ demoSeedKey: { $in: buyerKeysForVerification }, role: "buyer", status: "active" }),
    productCollection.aggregate([
      { $match: { demoSeedKey: { $in: demoProducts.map((product) => product.key) } } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]).toArray(),
    orderCollection.aggregate([
      { $match: { demoSeedKey: { $in: orderKeys }, status: "paid", isDemoData: true } },
      { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } }, count: { $sum: 1 } } },
    ]).toArray(),
    reviewCollection.find({ demoSeedKey: { $in: orderKeys.slice(0, demoReviewComments.length).map((key) => `sample-review-${key}`) } }).toArray(),
    sellerApplications.findOne({ userId: String(pendingBuyer._id), status: "pending" }),
    productCollection.find({ demoSeedKey: { $in: demoProducts.map((product) => product.key) } })
      .project({ fileId: 1, fileSize: 1 })
      .toArray(),
  ]);
  const productCounts = new Map(productStatuses.map((entry) => [String(entry._id), Number(entry.count)]));
  const monthOrderCount = monthlyOrderCount.reduce((sum, month) => sum + Number(month.count), 0);
  if (
    sellerCount !== 3 ||
    buyerCount !== 3 ||
    productCounts.get("approved") !== 12 ||
    productCounts.get("pending") !== 3 ||
    productCounts.get("rejected") !== 3 ||
    monthOrderCount !== 12 ||
    monthlyOrderCount.length !== 6 ||
    seededReviews.length !== demoReviewComments.length ||
    !pendingApplication ||
    seededProductFiles.length !== demoProducts.length ||
    seededProductFiles.some((product) => !product.fileId || product.fileSize > 4 * 1024 * 1024)
  ) {
    throw new Error("Sample seed verification failed; expected marketplace fixture counts were not persisted");
  }
  const foundFiles = await database.collection("digitalProducts.files").countDocuments({
    _id: { $in: seededProductFiles.map((product) => product.fileId) },
  });
  if (foundFiles !== demoProducts.length) throw new Error("One or more sample downloads are missing from private GridFS storage");
  for (const review of seededReviews) {
    const paidPurchase = await orderCollection.findOne({
      buyerId: review.buyerId,
      status: "paid",
      "items.productId": review.productId,
    }, { projection: { _id: 1 } });
    if (!paidPurchase) throw new Error("A sample review is not linked to a paid product purchase");
  }

  console.log("Seed verified: 3 sample sellers, 3 sample buyers, 12 approved products, 3 pending products, 3 rejected products, 12 sample paid orders across 6 months, 6 clearly labeled purchase-linked sample reviews, and 1 pending seller application.");
}

try {
  await seed();
} finally {
  await mongoClient.close();
}
