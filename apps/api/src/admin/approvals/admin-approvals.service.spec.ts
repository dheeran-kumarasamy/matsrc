import { BadRequestException, ConflictException } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminApprovalsService } from "./admin-approvals.service";
import { SupplierInvoicesService } from "src/admin/supplier-invoices/supplier-invoices.service";

describe("AdminApprovalsService (Four-Eyes Approval)", () => {
  let prisma: any;
  let auditService: { recordAudit: ReturnType<typeof vi.fn> };
  let service: AdminApprovalsService;

  beforeEach(() => {
    prisma = {
      pendingAdminApproval: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
    };
    auditService = { recordAudit: vi.fn().mockResolvedValue(undefined) };
    service = new AdminApprovalsService(prisma, auditService as any);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("creates a pending approval request and emits FOUR_EYES_APPROVAL_REQUESTED", async () => {
    prisma.pendingAdminApproval.create.mockResolvedValue({
      id: "apr-1",
      action: "SUPPLIER_PAYOUT",
      entityType: "SupplierInvoice",
      entityId: "sinv-1",
      amountInr: 1_500_000,
      requestedById: "admin-1",
      status: "PENDING",
    });

    const res = await service.createRequest({
      action: "SUPPLIER_PAYOUT",
      entityType: "SupplierInvoice",
      entityId: "sinv-1",
      amountInr: 1_500_000,
      payload: { amount: 1_500_000 },
      requestedById: "admin-1",
    });

    expect(res.id).toBe("apr-1");
    expect(auditService.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "admin-1",
        action: "FOUR_EYES_APPROVAL_REQUESTED",
        entityId: "sinv-1",
      })
    );
  });

  it("forbids self-approval with 409 Conflict (FOUR_EYES_SELF_APPROVAL_FORBIDDEN)", async () => {
    prisma.pendingAdminApproval.findUnique.mockResolvedValue({
      id: "apr-1",
      requestedById: "admin-1",
      status: "PENDING",
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(service.approve("apr-1", "admin-1")).rejects.toThrow(ConflictException);
    expect(prisma.pendingAdminApproval.updateMany).not.toHaveBeenCalled();
  });

  it("allows a distinct second admin to approve and logs FOUR_EYES_APPROVAL_APPROVED", async () => {
    prisma.pendingAdminApproval.findUnique
      .mockResolvedValueOnce({
        id: "apr-1",
        action: "SUPPLIER_PAYOUT",
        entityType: "SupplierInvoice",
        entityId: "sinv-1",
        requestedById: "admin-1",
        status: "PENDING",
        expiresAt: new Date(Date.now() + 60_000),
      })
      .mockResolvedValueOnce({
        id: "apr-1",
        status: "APPROVED",
        requestedById: "admin-1",
        approvedById: "admin-2",
      });
    prisma.pendingAdminApproval.updateMany.mockResolvedValue({ count: 1 });

    const approved = await service.approve("apr-1", "admin-2", { ip: "198.51.100.1" });

    expect(approved?.status).toBe("APPROVED");
    expect(prisma.pendingAdminApproval.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "apr-1",
          status: "PENDING",
          requestedById: { not: "admin-2" },
        }),
      })
    );
    expect(auditService.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "admin-2",
        action: "FOUR_EYES_APPROVAL_APPROVED",
        ip: "198.51.100.1",
      })
    );
  });

  it("marks expired approvals as EXPIRED and rejects cleanly", async () => {
    prisma.pendingAdminApproval.findUnique.mockResolvedValue({
      id: "apr-exp",
      requestedById: "admin-1",
      status: "PENDING",
      expiresAt: new Date(Date.now() - 10_000),
    });
    prisma.pendingAdminApproval.update.mockResolvedValue({});

    await expect(service.approve("apr-exp", "admin-2")).rejects.toThrow(BadRequestException);
    expect(prisma.pendingAdminApproval.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "apr-exp" },
        data: expect.objectContaining({ status: "EXPIRED" }),
      })
    );
  });

  it("rejects pending approval and records FOUR_EYES_APPROVAL_REJECTED", async () => {
    prisma.pendingAdminApproval.findUnique.mockResolvedValue({
      id: "apr-2",
      entityType: "SupplierInvoice",
      entityId: "sinv-2",
      requestedById: "admin-1",
      status: "PENDING",
      reason: null,
    });
    prisma.pendingAdminApproval.update.mockResolvedValue({});

    const res = await service.reject("apr-2", "admin-2", "Mismatch invoice ref");
    expect(res).toEqual({ ok: true, id: "apr-2", status: "REJECTED" });
    expect(auditService.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "admin-2",
        action: "FOUR_EYES_APPROVAL_REJECTED",
      })
    );
  });
});

describe("SupplierInvoicesService FOUR_EYES_PAYOUT_THRESHOLD_INR gate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("blocks payouts >= 1000000 INR without approvalId and creates PendingAdminApproval", async () => {
    vi.stubEnv("FOUR_EYES_PAYOUT_THRESHOLD_INR", "1000000");

    const prisma: any = {
      user: { findUnique: vi.fn().mockResolvedValue({ id: "admin-1", role: "ADMIN" }) },
      pendingAdminApproval: {
        create: vi.fn().mockResolvedValue({ id: "apr-high-1" }),
        findUnique: vi.fn(),
      },
      $transaction: vi.fn(),
    };
    const svc = new SupplierInvoicesService(prisma);

    await expect(
      svc.recordPayment("sinv-1", "admin-1", {
        amount: 1_000_000,
        paymentDate: new Date().toISOString(),
      })
    ).rejects.toThrow(ConflictException);

    expect(prisma.pendingAdminApproval.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "SUPPLIER_PAYOUT",
          entityId: "sinv-1",
          amountInr: 1_000_000,
          requestedById: "admin-1",
        }),
      })
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects self-approved approvalId on payouts >= 1000000 INR", async () => {
    vi.stubEnv("FOUR_EYES_PAYOUT_THRESHOLD_INR", "1000000");

    const prisma: any = {
      user: { findUnique: vi.fn().mockResolvedValue({ id: "admin-1", role: "ADMIN" }) },
      pendingAdminApproval: {
        findUnique: vi.fn().mockResolvedValue({
          id: "apr-self",
          action: "SUPPLIER_PAYOUT",
          entityId: "sinv-1",
          status: "APPROVED",
          requestedById: "admin-1",
          approvedById: "admin-1",
        }),
      },
      $transaction: vi.fn(),
    };
    const svc = new SupplierInvoicesService(prisma);

    await expect(
      svc.recordPayment("sinv-1", "admin-1", {
        amount: 1_250_000,
        paymentDate: new Date().toISOString(),
        approvalId: "apr-self",
      })
    ).rejects.toThrow(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

