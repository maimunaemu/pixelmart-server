import "dotenv/config";
import { auth } from "../config/auth.js";
import { connectToDatabase, mongoClient } from "../config/database.js";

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
    !/[A-Z]/.test(adminPassword) ||
    !/[a-z]/.test(adminPassword)
  ) {
    throw new Error(
      "ADMIN_PASSWORD must be at least 6 characters and contain uppercase and lowercase letters",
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
    });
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

  console.log(`Seeded admin account ${adminEmail} and ${categories.length} categories`);
}

try {
  await seed();
} finally {
  await mongoClient.close();
}
