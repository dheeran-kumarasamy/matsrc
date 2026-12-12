import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const authMock = vi.fn();
const userFindUniqueOrThrow = vi.fn();
const userFindFirst = vi.fn();
const userUpdate = vi.fn();
const supplierProfileUpdate = vi.fn();
const authIdentityFindUnique = vi.fn();
const authIdentityDeleteMany = vi.fn();
const authIdentityCreate = vi.fn();
const kycDocumentFindMany = vi.fn();

const txClient = {
  user: { update: (args: unknown) => userUpdate(args) },
  supplierProfile: { update: (args: unknown) => supplierProfileUpdate(args) },
  authIdentity: {
    deleteMany: (args: unknown) => authIdentityDeleteMany(args),
    findUnique: (args: unknown) => authIdentityFindUnique(args),
    create: (args: unknown) => authIdentityCreate(args),
  },
};

vi.mock("@/auth", () => ({
  auth: () => authMock(),
}));

vi.mock("@matsrc/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@matsrc/db")>();
  return {
    ...actual,
    prisma: {
      $executeRawUnsafe: vi.fn(async () => 0),
      $transaction: vi.fn(async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient)),
      user: {
        findUniqueOrThrow: (args: unknown) => userFindUniqueOrThrow(args),
        findFirst: (args: unknown) => userFindFirst(args),
        update: (args: unknown) => userUpdate(args),
      },
      supplierProfile: {
        update: (args: unknown) => supplierProfileUpdate(args),
      },
      authIdentity: {
        findUnique: (args: unknown) => authIdentityFindUnique(args),
        deleteMany: (args: unknown) => authIdentityDeleteMany(args),
        create: (args: unknown) => authIdentityCreate(args),
      },
      kycDocument: {
        findMany: (args: unknown) => kycDocumentFindMany(args),
      },
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  authMock.mockResolvedValue({ user: { email: "old@example.com" } });
  kycDocumentFindMany.mockResolvedValue([]);
});

describe("updateSupplierProfile — email/phone & AuthIdentity sync", () => {
  it("updates User, syncs EMAIL + WHATSAPP AuthIdentity rows, and reloads profile using the NEW email", async () => {
    const oldUser = {
      id: "sup-user-1",
      name: "Durga",
      email: "old@example.com",
      phone: "+919443319173",
      whatsappNumber: "+919443319173",
      kycStatus: "APPROVED",
      supplierProfile: {
        id: "sup-prof-1",
        companyName: "Ramesh Iron and Steel",
        bisLicenceNo: null,
        region: "Coimbatore",
      },
    };
    const updatedUser = {
      ...oldUser,
      email: "durgadevig@biscosteels.com",
      phone: "+919442519181",
      whatsappNumber: "+919442519181",
    };

    userFindUniqueOrThrow
      .mockResolvedValueOnce(oldUser)
      .mockResolvedValueOnce(updatedUser);
    userFindFirst.mockResolvedValue(null);
    authIdentityFindUnique.mockResolvedValue(null);

    const { updateSupplierProfile } = await import("./supplier-data");

    const result = await updateSupplierProfile(
      {
        companyName: "Ramesh Iron and Steel",
        contactName: "Durga",
        email: " DurGaDevig@biscosteels.com ",
        phone: "9442519181",
        whatsappNumber: "9442519181",
        bisLicenceNo: "",
        region: "Coimbatore",
      },
      "old@example.com"
    );

    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: "sup-user-1" },
      data: {
        name: "Durga",
        email: "durgadevig@biscosteels.com",
        phone: "+919442519181",
        whatsappNumber: "+919442519181",
      },
    });

    // Removes old EMAIL/WHATSAPP identities for this user without touching GOOGLE
    expect(authIdentityDeleteMany).toHaveBeenCalledWith({
      where: {
        userId: "sup-user-1",
        provider: "EMAIL",
        role: "SUPPLIER",
        providerIdentifier: { not: "durgadevig@biscosteels.com" },
      },
    });
    expect(authIdentityDeleteMany).toHaveBeenCalledWith({
      where: {
        userId: "sup-user-1",
        provider: "WHATSAPP",
        role: "SUPPLIER",
        providerIdentifier: { not: "+919442519181" },
      },
    });

    expect(authIdentityCreate).toHaveBeenCalledWith({
      data: {
        userId: "sup-user-1",
        provider: "EMAIL",
        providerIdentifier: "durgadevig@biscosteels.com",
        role: "SUPPLIER",
      },
    });
    expect(authIdentityCreate).toHaveBeenCalledWith({
      data: {
        userId: "sup-user-1",
        provider: "WHATSAPP",
        providerIdentifier: "+919442519181",
        role: "SUPPLIER",
      },
    });

    // Reloaded using the NEW email, never the stale callerEmail
    expect(userFindUniqueOrThrow).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { email: "durgadevig@biscosteels.com" } })
    );
    expect(result.profile.email).toBe("durgadevig@biscosteels.com");
    expect(result.profile.whatsappNumber).toBe("+919442519181");
  });

  it("rejects empty or invalid emails with 400 and does not modify User or AuthIdentity", async () => {
    userFindUniqueOrThrow.mockResolvedValueOnce({
      id: "sup-user-1",
      name: "Durga",
      email: "old@example.com",
      phone: "+919443319173",
      whatsappNumber: "+919443319173",
      kycStatus: "APPROVED",
      supplierProfile: {
        id: "sup-prof-1",
        companyName: "Ramesh Iron and Steel",
        bisLicenceNo: null,
        region: "Coimbatore",
      },
    });

    const { PATCH } = await import("@/app/api/supplier/[...slug]/route");
    const req = new NextRequest("https://supplier.buildohub.in/api/supplier/profile", {
      method: "PATCH",
      body: JSON.stringify({
        companyName: "Ramesh Iron and Steel",
        contactName: "Durga",
        email: "not-an-email",
        phone: "9442519181",
        whatsappNumber: "9442519181",
        bisLicenceNo: "",
        region: "Coimbatore",
      }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(400);
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("rejects email already owned by another account with 409", async () => {
    userFindUniqueOrThrow.mockResolvedValueOnce({
      id: "sup-user-1",
      name: "Durga",
      email: "old@example.com",
      phone: "+919443319173",
      whatsappNumber: "+919443319173",
      kycStatus: "APPROVED",
      supplierProfile: {
        id: "sup-prof-1",
        companyName: "Ramesh Iron and Steel",
        bisLicenceNo: null,
        region: "Coimbatore",
      },
    });
    userFindFirst.mockResolvedValueOnce({ id: "other-user-2" });

    const { PATCH } = await import("@/app/api/supplier/[...slug]/route");
    const req = new NextRequest("https://supplier.buildohub.in/api/supplier/profile", {
      method: "PATCH",
      body: JSON.stringify({
        companyName: "Ramesh Iron and Steel",
        contactName: "Durga",
        email: "taken@example.com",
        phone: "9442519181",
        whatsappNumber: "9442519181",
        bisLicenceNo: "",
        region: "Coimbatore",
      }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(409);
    expect(userUpdate).not.toHaveBeenCalled();
  });
});

