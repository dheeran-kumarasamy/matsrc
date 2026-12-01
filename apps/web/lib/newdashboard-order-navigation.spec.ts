import { readFileSync } from "fs";
import path from "path";
import { describe, it, expect } from "vitest";

const newDashboardSource = readFileSync(
  path.resolve(__dirname, "../app/(newdash)/newdashboard/page.tsx"),
  "utf-8"
);

const notificationBellSource = readFileSync(
  path.resolve(__dirname, "../components/builder/NotificationBell.tsx"),
  "utf-8"
);

describe("/newdashboard -> /orders/[id] cross-route-group navigation (regression guard)", () => {
  it("uses native anchor navigation for order detail links in /newdashboard instead of Next.js <Link>", () => {
    // Both Recent Orders and Active/Delivered Orders must use <a href={`/orders/${o.id}`}>
    // so navigating from (newdash) does not trigger (builder)/@modal/(.)orders/[id]
    // without an active (builder) children slot (which renders 404).
    const linkToOrderRegex = /<Link\b[^>]*href=\{`\/orders\/\$\{o\.id\}`\}/g;
    expect(newDashboardSource.match(linkToOrderRegex) ?? []).toHaveLength(0);

    const anchorToOrderRegex = /<a\b[^>]*href=\{`\/orders\/\$\{o\.id\}`\}/gs;
    expect(newDashboardSource.match(anchorToOrderRegex) ?? []).toHaveLength(2);
  });

  it("uses full navigation in NotificationBell when triggered on /newdashboard while preserving router.push inside (builder)", () => {
    expect(notificationBellSource).toMatch(/window\.location\?\.pathname\?\.startsWith\(["']\/newdashboard["']\)/);
    expect(notificationBellSource).toMatch(/window\.location\.assign\(target\)/);
    expect(notificationBellSource).toMatch(/router\.push\(target\)/);
  });
});

