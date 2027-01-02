#!/usr/bin/env node
// Backfills structured SupplierServiceArea rows and dispatchDistrictId from
// legacy comma-separated SupplierProfile.region values (e.g. "Coimbatore, Tiruppur, Erode").
//
// Deliberately leaves `serviceAreaMode` NULL so every existing supplier is
// prompted to confirm whether they strictly serve only the listed districts
// or deliver within a km radius around their dispatch location.
//
// Dry-run by default — pass --apply to write changes.

"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { neon } = require("@neondatabase/serverless");

function loadEnv(p) {
  const out = {};
  if (!fs.existsSync(p)) return out;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

function tight(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, "");
}

function parseTokens(region) {
  if (!region) return [];
  return Array.from(
    new Set(
      String(region)
        .split(/[,;/|]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

async function main() {
  const apply = process.argv.includes("--apply");
  const env = { ...loadEnv(path.join(__dirname, "..", ".env")), ...process.env };
  const url = env.DIRECT_URL || env.DATABASE_URL;
  if (!url) throw new Error("DIRECT_URL or DATABASE_URL is required");

  const sql = neon(url);
  const districts = await sql`SELECT id, code, name FROM pricing_district`;
  const byName = new Map();
  for (const d of districts) {
    byName.set(tight(d.name), d);
  }

  const suppliers = await sql`
    SELECT id, "companyName", region, "dispatchDistrictId", "serviceAreaMode"
    FROM "SupplierProfile"
    WHERE region IS NOT NULL AND TRIM(region) <> ''
    ORDER BY "companyName"
  `;

  console.log(`${apply ? "APPLY" : "DRY-RUN"}: inspecting ${suppliers.length} supplier(s) with legacy region text.`);

  let plannedLinks = 0;
  for (const s of suppliers) {
    const tokens = parseTokens(s.region);
    const matched = [];
    const unmatched = [];
    for (const tok of tokens) {
      const hit = byName.get(tight(tok));
      if (hit) matched.push(hit);
      else unmatched.push(tok);
    }

    console.log(
      `  ${s.companyName}: region="${s.region}" -> matched=[${matched.map((m) => m.name).join(", ")}]` +
        (unmatched.length ? ` unmatched=[${unmatched.join(", ")}]` : "")
    );

    if (matched.length === 0) continue;
    plannedLinks += matched.length;

    if (!apply) continue;

    if (!s.dispatchDistrictId) {
      await sql`
        UPDATE "SupplierProfile"
        SET "dispatchDistrictId" = ${matched[0].id},
            "dispatchCity" = COALESCE("dispatchCity", ${matched[0].name}),
            "updatedAt" = NOW()
        WHERE id = ${s.id} AND "dispatchDistrictId" IS NULL
      `;
    }

    for (const district of matched) {
      const newId = "c" + crypto.randomBytes(12).toString("hex");
      await sql`
        INSERT INTO "SupplierServiceArea" ("id", "supplierId", "districtId", "isActive", "createdAt", "updatedAt")
        VALUES (${newId}, ${s.id}, ${district.id}, true, NOW(), NOW())
        ON CONFLICT ("supplierId", "districtId") DO NOTHING
      `;
    }
  }

  console.log(`${apply ? "Applied" : "Would apply"} ${plannedLinks} SupplierServiceArea link(s).`);
  if (!apply) console.log("Pass --apply after running the SQL migration to persist changes.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

