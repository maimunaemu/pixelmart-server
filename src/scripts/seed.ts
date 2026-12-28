import "dotenv/config";
import { ObjectId, GridFSBucket } from "mongodb";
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

  const demoSellerEmail = "demo-creator@pixelmart.local";
  let demoSeller = await users.findOne({ email: demoSellerEmail });
  if (!demoSeller) {
    const sellerId = new ObjectId();
    await users.insertOne({
      _id: sellerId,
      name: "PixelMart Demo Creator",
      email: demoSellerEmail,
      emailVerified: false,
      image: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=256&q=80",
      role: "seller",
      status: "active",
      bio: "A sample creator account showcasing downloadable resources.",
      createdAt: now,
      updatedAt: now,
    });
    demoSeller = await users.findOne({ _id: sellerId });
  } else if (demoSeller.role !== "admin") {
    await users.updateOne({ _id: demoSeller._id }, { $set: { role: "seller", status: "active" } });
    demoSeller.role = "seller";
    demoSeller.status = "active";
  }
  if (!demoSeller) throw new Error("Demo creator account could not be created");

  await ensureMarketplaceIndexes();
  const bucket = new GridFSBucket(database, { bucketName: "digitalProducts" });
  const demoProducts = [
    {
      seedKey: "starter-brand-guide",
      name: "Minimal Brand Starter Guide",
      shortDescription: "A practical checklist for building a clear visual identity.",
      description: "A concise, downloadable guide for planning a consistent brand identity, with a checklist for color, typography, and asset handoff.",
      categorySlug: "ebooks",
      thumbnail: "https://images.unsplash.com/photo-1558655146-d09347e92766?auto=format&fit=crop&w=1200&q=85",
      price: 12,
      discountPrice: 8,
      tags: ["branding", "guide", "identity"],
      fileContents: "PixelMart demo resource: Minimal Brand Starter Guide\nUse this sample file to verify paid digital downloads.",
    },
    {
      seedKey: "landing-page-planning-kit",
      name: "Landing Page Planning Kit",
      shortDescription: "A lightweight planning resource for product landing pages.",
      description: "Organize a landing page with a clear audience, message, feature hierarchy, and conversion path using this starter planning kit.",
      categorySlug: "website-templates",
      thumbnail: "https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=85",
      price: 18,
      discountPrice: null,
      tags: ["landing page", "planning", "web"],
      fileContents: "PixelMart demo resource: Landing Page Planning Kit\nUse this sample file to verify paid digital downloads.",
    },
    {
      seedKey: "interface-design-notes",
      name: "Interface Design Notes",
      shortDescription: "A compact reference for accessible interface decisions.",
      description: "A short reference document covering layout, contrast, reusable components, and practical accessibility checks for interface work.",
      categorySlug: "ebooks",
      thumbnail: "https://images.unsplash.com/photo-1516321318423-f06f85e504b3?auto=format&fit=crop&w=1200&q=85",
      price: 9,
      discountPrice: 6,
      tags: ["interface", "accessibility", "design"],
      fileContents: "PixelMart demo resource: Interface Design Notes\nUse this sample file to verify paid digital downloads.",
    },
  ];

  for (const item of demoProducts) {
    const existing = await database.collection("products").findOne({
      demoSeedKey: item.seedKey,
      sellerId: String(demoSeller._id),
    });
    if (existing) continue;
    const category = await categoryCollection.findOne({ slug: item.categorySlug, isActive: true });
    if (!category) throw new Error(`Active demo product category not found: ${item.categorySlug}`);
    const productId = new ObjectId();
    const fileName = `${item.seedKey}.txt`;
    const upload = bucket.openUploadStream(fileName, {
      metadata: { productId: String(productId), sellerId: String(demoSeller._id), contentType: "text/plain" },
    });
    upload.end(Buffer.from(item.fileContents, "utf8"));
    await new Promise<void>((resolve, reject) => {
      upload.once("finish", resolve);
      upload.once("error", reject);
    });
    await database.collection("products").insertOne({
      _id: productId,
      demoSeedKey: item.seedKey,
      sellerId: String(demoSeller._id),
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
      fileId: upload.id,
      fileName,
      status: "approved",
      ratingAverage: 0,
      ratingCount: 0,
      totalSales: 0,
      createdAt: now,
      updatedAt: now,
    });
  }

  console.log(`Admin account, ${categories.length} categories, and ${demoProducts.length} demo products are ready`);
}

try {
  await seed();
} finally {
  await mongoClient.close();
}
