import "dotenv/config";
import { MongoClient } from "mongodb";

const mongoUri = process.env.MONGODB_URI;

if (!mongoUri) {
  throw new Error("MONGODB_URI must be configured");
}

declare global {
  var pixelMartMongoClient: MongoClient | undefined;
  var pixelMartMongoConnection: Promise<MongoClient> | undefined;
}

const client = globalThis.pixelMartMongoClient ?? new MongoClient(mongoUri);
globalThis.pixelMartMongoClient = client;

export const mongoClient = client;
export const mongoDb = client.db();

export async function connectToDatabase() {
  const connection =
    globalThis.pixelMartMongoConnection ??
    client.connect().catch((error: unknown) => {
      globalThis.pixelMartMongoConnection = undefined;
      throw error;
    });

  globalThis.pixelMartMongoConnection = connection;
  await connection;
  return mongoDb;
}
