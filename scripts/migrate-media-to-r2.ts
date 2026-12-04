import fs from "node:fs";
import Module from "node:module";
import path from "node:path";

// Load .env.local BEFORE dynamically importing ../src/firebase/admin
const envPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  }
}

const OLD_BASE_URLS = [
  "https://redmediaassets.s3.ap-south-1.amazonaws.com",
  "https://redmediaassets.s3.amazonaws.com",
];
const NEW_BASE_URL = (process.env.R2_PUBLIC_BASE_URL || "https://assets.redmediasolutions.in").replace(/\/+$/, "");
const DRY_RUN = process.argv.includes("--dry-run");
const INCLUDE_POSTS = !process.argv.includes("--media-only");

function replaceS3Urls(value: unknown): { updated: unknown; changed: boolean } {
  if (typeof value === "string") {
    let next = value;
    for (const oldBase of OLD_BASE_URLS) {
      if (next.includes(oldBase)) {
        next = next.split(oldBase).join(NEW_BASE_URL);
      }
    }
    return { updated: next, changed: next !== value };
  }

  if (Array.isArray(value)) {
    let anyChanged = false;
    const nextArr = value.map((item) => {
      const res = replaceS3Urls(item);
      if (res.changed) anyChanged = true;
      return res.updated;
    });
    return { updated: nextArr, changed: anyChanged };
  }

  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    let anyChanged = false;
    const nextObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const res = replaceS3Urls(v);
      if (res.changed) anyChanged = true;
      nextObj[k] = res.updated;
    }
    return { updated: nextObj, changed: anyChanged };
  }

  return { updated: value, changed: false };
}

async function migrateMediaCollection(db: FirebaseFirestore.Firestore) {
  const snapshot = await db.collection("media").get();
  let batch = db.batch();
  let batchCount = 0;
  let updatedCount = 0;

  for (const doc of snapshot.docs) {
    const data = doc.data();
    const updates: Record<string, unknown> = {};

    // Rebuild URL from `path` if present, otherwise replace S3 domain in `url`
    if (typeof data.path === "string" && data.path.trim()) {
      const cleanPath = data.path.replace(/^\/+/, "");
      const expectedUrl = `${NEW_BASE_URL}/${cleanPath.split("/").map(encodeURIComponent).join("/")}`;
      if (data.url !== expectedUrl) {
        updates.url = expectedUrl;
      }
    } else if (typeof data.url === "string") {
      const { updated, changed } = replaceS3Urls(data.url);
      if (changed) updates.url = updated;
    }

    if (data.storage === "s3") {
      updates.storage = "r2";
    }

    if (Object.keys(updates).length > 0) {
      updatedCount++;
      if (DRY_RUN) {
        console.log(`[DRY RUN] media/${doc.id}:`, updates);
      } else {
        batch.update(doc.ref, updates);
        batchCount++;
        if (batchCount === 450) {
          await batch.commit();
          batch = db.batch();
          batchCount = 0;
        }
      }
    }
  }

  if (!DRY_RUN && batchCount > 0) {
    await batch.commit();
  }

  console.log(`Media collection: ${updatedCount} / ${snapshot.size} documents ${DRY_RUN ? "would be" : ""} updated.`);
}

async function migratePostsCollection(db: FirebaseFirestore.Firestore) {
  const snapshot = await db.collection("posts").get();
  let batch = db.batch();
  let batchCount = 0;
  let updatedCount = 0;

  for (const doc of snapshot.docs) {
    const data = doc.data();
    const docUpdates: Record<string, unknown> = {};

    for (const [key, val] of Object.entries(data)) {
      const { updated, changed } = replaceS3Urls(val);
      if (changed) {
        docUpdates[key] = updated;
      }
    }

    if (Object.keys(docUpdates).length > 0) {
      updatedCount++;
      if (DRY_RUN) {
        console.log(`[DRY RUN] posts/${doc.id}: updated fields -> ${Object.keys(docUpdates).join(", ")}`);
      } else {
        batch.update(doc.ref, docUpdates);
        batchCount++;
        if (batchCount === 450) {
          await batch.commit();
          batch = db.batch();
          batchCount = 0;
        }
      }
    }
  }

  if (!DRY_RUN && batchCount > 0) {
    await batch.commit();
  }

  console.log(`Posts collection: ${updatedCount} / ${snapshot.size} documents ${DRY_RUN ? "would be" : ""} updated.`);
}

async function main() {
  console.log(`Starting R2 URL migration (${DRY_RUN ? "DRY RUN" : "LIVE WRITE"}) -> ${NEW_BASE_URL}`);

    // Stub Next.js `server-only` marker so ../src/firebase/admin can run in standalone Node
  const mod = Module as unknown as { _load: (request: unknown, ...rest: unknown[]) => unknown };
  const origLoad = mod._load;
  mod._load = function (request: unknown, ...rest: unknown[]) {
    if (request === "server-only") return {};
    return origLoad.call(this, request, ...rest);
  };


  const { adminDb } = await import("../src/firebase/admin");
  const db = adminDb();

  await migrateMediaCollection(db);
  if (INCLUDE_POSTS) {
    await migratePostsCollection(db);
  }

  console.log("Done.");
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
