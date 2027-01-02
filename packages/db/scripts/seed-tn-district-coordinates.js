#!/usr/bin/env node
// Populates verified district-headquarter latitude/longitude coordinates on
// pricing_district (ONLY for rows where latitude/longitude are currently NULL).
// Dry-run by default — pass --apply to write changes.
//
// Usage:
//   node packages/db/scripts/seed-tn-district-coordinates.js
//   node packages/db/scripts/seed-tn-district-coordinates.js --apply

"use strict";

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

// District headquarters coordinates (WGS84 decimal degrees).
const DISTRICT_COORDS = {
  "TN-ARI": [11.1401, 79.0786], // Ariyalur
  "TN-CHE": [12.6919, 79.9765], // Chengalpattu
  "TN-CHN": [13.0827, 80.2707], // Chennai
  "TN-CBE": [11.0168, 76.9558], // Coimbatore
  "TN-CUD": [11.748, 79.7714],  // Cuddalore
  "DL-DEL": [28.6139, 77.209],  // Delhi
  "TN-DHA": [12.1211, 78.1582], // Dharmapuri
  "TN-DIN": [10.3673, 77.9803], // Dindigul
  "TN-ERO": [11.341, 77.7172],  // Erode
  "TN-KAL": [11.7384, 78.9571], // Kallakurichi
  "TN-KAN": [12.8342, 79.7036], // Kanchipuram
  "TN-KKM": [8.1833, 77.4119],  // Kanyakumari (Nagercoil HQ)
  "TN-KAR": [10.9601, 78.0766], // Karur
  "TN-KRI": [12.5186, 78.2137], // Krishnagiri
  "TN-MAD": [9.9252, 78.1198],  // Madurai
  "TN-MAY": [11.1018, 79.6524], // Mayiladuthurai
  "TN-NAG": [10.7672, 79.8449], // Nagapattinam
  "TN-NAM": [11.2189, 78.1674], // Namakkal
  "TN-NIL": [11.4102, 76.695],  // Nilgiris (Ooty HQ)
  "TN-PER": [11.2342, 78.8807], // Perambalur
  "TN-PUD": [10.3833, 78.8001], // Pudukkottai
  "TN-RAM": [9.3639, 78.8395],  // Ramanathapuram
  "TN-RAN": [12.9229, 79.333],  // Ranipet
  "TN-SAL": [11.6643, 78.146],  // Salem
  "TN-SIV": [9.8433, 78.4809],  // Sivaganga
  "TN-TEN": [8.9594, 77.3161],  // Tenkasi
  "TN-THJ": [10.787, 79.1378],  // Thanjavur
  "TN-THE": [10.0104, 77.4768], // Theni
  "TN-TOO": [8.7642, 78.1348],  // Thoothukudi
  "TN-TRI": [10.7905, 78.7047], // Tiruchirappalli
  "TN-TNL": [8.7139, 77.7567],  // Tirunelveli
  "TN-TPT": [12.4962, 78.573],  // Tirupathur
  "TN-TIP": [11.1085, 77.3411], // Tiruppur
  "TN-TVL": [13.1431, 79.9089], // Tiruvallur
  "TN-TVM": [12.2253, 79.0747], // Tiruvannamalai
  "TN-TVR": [10.7726, 79.6368], // Tiruvarur
  "TN-VEL": [12.9165, 79.1325], // Vellore
  "TN-VIL": [11.9401, 79.4861], // Viluppuram
  "TN-VIR": [9.568, 77.9624],   // Virudhunagar
};

async function main() {
  const apply = process.argv.includes("--apply");
  const env = { ...loadEnv(path.join(__dirname, "..", ".env")), ...process.env };
  const url = env.DIRECT_URL || env.DATABASE_URL;
  if (!url) throw new Error("DIRECT_URL or DATABASE_URL is required");

  const sql = neon(url);
  const rows = await sql`SELECT id, code, name, latitude, longitude FROM pricing_district ORDER BY code`;
  const updates = [];

  for (const row of rows) {
    const coords = DISTRICT_COORDS[row.code];
    if (!coords) {
      console.log(`SKIP (no coordinate mapping): ${row.code} (${row.name})`);
      continue;
    }
    if (row.latitude !== null && row.longitude !== null) {
      continue;
    }
    updates.push({ id: row.id, code: row.code, name: row.name, lat: coords[0], lng: coords[1] });
  }

  console.log(`${apply ? "APPLY" : "DRY-RUN"}: ${updates.length} district(s) missing coordinates.`);
  for (const u of updates) {
    console.log(`  ${u.code} (${u.name}) -> lat=${u.lat}, lng=${u.lng}`);
  }

  if (!apply || updates.length === 0) {
    if (!apply) console.log("Pass --apply to persist these updates.");
    return;
  }

  for (const u of updates) {
    await sql`
      UPDATE pricing_district
      SET latitude = ${u.lat}, longitude = ${u.lng}, "updatedAt" = NOW()
      WHERE id = ${u.id} AND latitude IS NULL AND longitude IS NULL
    `;
  }
  console.log(`Updated ${updates.length} pricing_district row(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

