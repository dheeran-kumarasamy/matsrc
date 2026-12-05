import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

(globalThis as any).React = React;

vi.mock("next/image", () => ({
  default: (props: any) => React.createElement("img", props),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: any) => React.createElement("a", props, children),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
}));
vi.mock("next-auth/react", () => ({
  signOut: vi.fn(),
}));
vi.mock("@/components/supplier/NotificationBell", () => ({
  NotificationBell: () => React.createElement("div", null, "bell"),
}));
vi.mock("@/components/supplier/SupplierNav", () => ({
  SupplierNavMobileTrigger: () => React.createElement("button", null, "menu"),
}));

import { SupplierHeader } from "@/components/supplier/SupplierHeader";

describe("SupplierHeader profile button", () => {
  it("renders a mobile hover tooltip and title attribute with the supplier name", () => {
    const html = renderToStaticMarkup(
      React.createElement(SupplierHeader, {
        kycStatus: "APPROVED",
        displayName: "Pioneer Steel Traders",
      })
    );

    expect(html).toContain('title="Pioneer Steel Traders"');
    expect(html).toContain('role="tooltip"');
    expect(html).toContain("group-hover:opacity-100");
    expect(html).toContain("sm:hidden");
    expect(html).toContain("Pioneer Steel Traders");
  });
});
