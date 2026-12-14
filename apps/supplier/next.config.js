/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@matsrc/ui", "@matsrc/db"],
  experimental: {
    // Ensure Prisma query engine binaries are included in Vercel serverless output.
    outputFileTracingIncludes: {
      "/*": [
        "../../node_modules/.prisma/client/**/*",
        "../../node_modules/@prisma/client/**/*",
        "../../node_modules/.pnpm/@prisma+client@*/node_modules/.prisma/client/**/*",
        "../../node_modules/.pnpm/@prisma+client@*/node_modules/@prisma/client/**/*",
        // pdfkit (used by the supplier PO PDF export route) resolves its
        // standard font (.cjs) and font-metric/ICC profile (data/*.afm,
        // data/*.icc) assets dynamically at runtime via its own package.json
        // #imports map + module.createRequire() — the exact same mechanism
        // that required apps/api's Vercel `includeFiles` fix (see
        // apps/api/vercel.json). Next.js's own output-file-tracer never
        // discovers these dynamically-required files either, so without
        // this they're silently dropped from the deployed serverless
        // function bundle and the PO PDF export route 500s in production
        // with "Cannot find module '.../pdfkit/js/standard-fonts/Helvetica.cjs'"
        // — identical root cause to the apps/api incident, just surfacing
        // via Next's tracer instead of Vercel's generic Node function one.
        "../../node_modules/.pnpm/pdfkit@*/node_modules/pdfkit/js/standard-fonts/**/*",
        "../../node_modules/.pnpm/pdfkit@*/node_modules/pdfkit/js/data/**/*",
        // Custom embedded font (DejaVu Sans, subsetted) used by the PO PDF
        // export route so the ₹ (U+20B9) rupee glyph actually renders —
        // pdfkit's built-in Standard 14 fonts (Helvetica etc.) only cover
        // WinAnsi/Latin-1 and silently drop non-ASCII glyphs like ₹. Read at
        // runtime via fs.readFileSync(path.join(process.cwd(), ...)) in
        // lib/pdf-fonts.ts, which Next's output-file-tracer does not
        // reliably follow (same class of gap as the pdfkit asset issue
        // above), so it must be explicitly included here too.
        "lib/assets/fonts/**/*",
        // (lib/assets/fonts/**/* above already covers the bold variant,
        // DejaVuSans-Bold.ttf, added for the Purchase Order PDF's section
        // headings/labels.)
      ],
    },
    // pdfkit (used by the supplier PO PDF export route) resolves its
    // standard font data at runtime via Node's `module.createRequire()` +
    // its own package.json `imports` map (`#standard-fonts/*`), keyed off
    // `__filename` of pdfkit's own module file. When webpack bundles the
    // route handler into a single server chunk, `__filename` no longer
    // points at pdfkit's real location inside node_modules, so that
    // self-require fails at request time and the route throws — surfacing
    // as a generic 500 on GET .../export?format=pdf. Excluding pdfkit from
    // server bundling keeps it as a plain native `require()` from its real
    // on-disk location instead. Mirrors apps/web/next.config.js.
    // NOTE: this alone is NOT sufficient in production — see the
    // outputFileTracingIncludes entries above for the second half of this
    // fix (the font/data assets must also be traced into the function
    // bundle, which webpack-externalizing pdfkit does not achieve on its
    // own).
    serverComponentsExternalPackages: ["pdfkit"],
  },
  images: {
    domains: ["matsrc-docs.s3.ap-south-1.amazonaws.com"],
  },
  async headers() {
    const isDev = process.env.NODE_ENV === "development";
    const isPreview = process.env.VERCEL_ENV === "preview";
    const csp = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      `script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com${isDev ? " 'unsafe-eval'" : ""}${isPreview ? " https://vercel.live" : ""}`,
      `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com${isPreview ? " https://vercel.live" : ""}`,
      `font-src 'self' data: https://fonts.gstatic.com${isPreview ? " https://vercel.live https://assets.vercel.com" : ""}`,
      `img-src 'self' data: blob: https://matsrc-docs.s3.ap-south-1.amazonaws.com https://*.googleusercontent.com${isPreview ? " https://vercel.live https://vercel.com" : ""}`,
      `connect-src 'self' https://matsrc-docs.s3.ap-south-1.amazonaws.com https://accounts.google.com https://challenges.cloudflare.com${isPreview ? " https://vercel.live wss://ws-us3.pusher.com" : ""}`,
      `frame-src https://challenges.cloudflare.com${isPreview ? " https://vercel.live" : ""}`,
      "form-action 'self' https://accounts.google.com",
      ...(isDev ? [] : ["upgrade-insecure-requests"]),
    ].join("; ");

    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
          { key: "Content-Security-Policy", value: csp },
        ],
      },
    ];
  },
};

module.exports = nextConfig;