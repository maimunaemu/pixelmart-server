import "dotenv/config";
import { connectToDatabase, mongoClient } from "../config/database.js";
import { recalculateProductRating } from "../modules/marketplace.js";

const sellerKeys = ["seller-1", "seller-2", "seller-3"];

function cleanName(value: string): string {
  return value
    .replace(/\s*[\[(][^\])]*sample[^\])]*[\])]\s*/gi, " ")
    .replace(/\bsample\b/gi, " ")
    .replace(/[\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function cleanupDemoRecords() {
  const database = await connectToDatabase();
  const users = database.collection("users");
  const products = database.collection("products");
  const reviews = database.collection("reviews");

  let renamedSellers = 0;
  for (const seller of await users.find({ demoSeedKey: { $in: sellerKeys } }).toArray()) {
    if (typeof seller.name !== "string") continue;
    const name = cleanName(seller.name);
    if (name && name !== seller.name) {
      await users.updateOne({ _id: seller._id }, { $set: { name } });
      renamedSellers++;
    }
  }

  let renamedProducts = 0;
  for (const product of await products.find({ demoSeedKey: { $exists: true } }).toArray()) {
    if (typeof product.name !== "string") continue;
    const name = cleanName(product.name);
    if (name && name !== product.name) {
      await products.updateOne({ _id: product._id }, { $set: { name } });
      renamedProducts++;
    }
  }

  const fakeReviews = await reviews.find({ demoSeedKey: { $regex: /^sample-review-/ } })
    .project<{ productId?: string }>({ productId: 1 })
    .toArray();
  const removedReviews = await reviews.deleteMany({ demoSeedKey: { $regex: /^sample-review-/ } });
  const affectedProductIds = [...new Set(fakeReviews.map((review) => review.productId).filter((id): id is string => !!id))];
  await Promise.all(affectedProductIds.map(recalculateProductRating));

  console.log(`Demo cleanup complete: renamed ${renamedSellers} sellers and ${renamedProducts} products; removed ${removedReviews.deletedCount} seeded reviews.`);
}

try {
  await cleanupDemoRecords();
} finally {
  await mongoClient.close();
}
