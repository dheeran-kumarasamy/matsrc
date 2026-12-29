import {
  numberToIndianWords,
  getStateCode,
  getStateName,
  sortLineItemsByCartOrder,
} from "@matsrc/db";
import { BUILDOHUB_COMPANY } from "./company-info";

// Shared Invoice serialization for the Contractor/Client-facing builder
// portal (apps/web). Mirrors apps/api/src/admin/invoices/invoices.service.ts's
// own serialize() shape exactly, so both the Admin app and this app render
// identical invoice data from the same stored Invoice/InvoiceLineItem
// snapshot — never recomputed from live order/product pricing.

export function toNumber(value: unknown): number {
  return value === null || value === undefined ? 0 : Number(value);
}

// NOTE: deliberately does NOT select `supplier` — the generated BuildOhub
// buyer invoice must never disclose the supplier's identity (name/GSTIN/
// contact) to the Contractor/Client. Ship-from/ship-to are the invoice's
// own frozen address-only snapshot columns (see schema.prisma), selected
// directly below instead.
export const invoiceInclude = {
  order: { select: { id: true, enquiryId: true } },
  builder: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      legalName: true,
      tradeName: true,
      gstin: true,
      billingAddress: true,
      billingCity: true,
      billingState: true,
      billingPincode: true,
      paymentDueDays: true,
    },
  },
  site: { select: { id: true, name: true, addressLine: true, city: true, state: true, pincode: true, gstin: true } },
  generatedBy: { select: { id: true, name: true, email: true } },
  lineItems: true,
} as const;

export function serializeInvoice(invoice: any) {
  const sellerStateCode = invoice.sellerStateCode ?? "33";
  const placeOfSupplyStateCode =
    invoice.placeOfSupplyStateCode ??
    invoice.buyerStateCode ??
    getStateCode(invoice.site?.state, invoice.site?.gstin) ??
    "33";
  const placeOfSupplyStateName =
    invoice.placeOfSupplyStateName ??
    invoice.site?.state ??
    getStateName(placeOfSupplyStateCode) ??
    "Tamil Nadu";
  const isIntraState = sellerStateCode === placeOfSupplyStateCode;

  const rawSubtotal = toNumber(invoice.subtotal);
  const freightChargeAmount = toNumber(invoice.freightChargeAmount);
  const otherChargesAmount = toNumber(invoice.otherChargesAmount);
  const discountAmount = toNumber(invoice.discountAmount);
  const roundingAdjustment = toNumber(invoice.roundingAdjustment);
  const netAdjustment = freightChargeAmount + otherChargesAmount - discountAmount;
  const taxableValue =
    invoice.taxableValue !== null && invoice.taxableValue !== undefined
      ? toNumber(invoice.taxableValue)
      : rawSubtotal + netAdjustment;

  let totalTaxAmount = toNumber(invoice.taxAmount);
  let cgstTotal = toNumber(invoice.cgstAmount);
  let sgstTotal = toNumber(invoice.sgstAmount);
  let igstTotal = toNumber(invoice.igstAmount);

  if (cgstTotal === 0 && sgstTotal === 0 && igstTotal === 0 && totalTaxAmount > 0) {
    if (isIntraState) {
      cgstTotal = Math.round((totalTaxAmount / 2 + Number.EPSILON) * 100) / 100;
      sgstTotal = Math.round((totalTaxAmount - cgstTotal + Number.EPSILON) * 100) / 100;
    } else {
      igstTotal = totalTaxAmount;
    }
  }

  const totalAmount = toNumber(invoice.totalAmount);

  const buyer = {
    legalName: invoice.buyerLegalName ?? invoice.builder?.legalName ?? invoice.builder?.name ?? "Contractor/Client",
    tradeName: invoice.buyerTradeName ?? invoice.builder?.tradeName ?? invoice.site?.name ?? null,
    gstin: invoice.buyerGstin ?? invoice.builder?.gstin ?? invoice.site?.gstin ?? "URP",
    addressLine: invoice.buyerAddressLine ?? invoice.builder?.billingAddress ?? invoice.site?.addressLine ?? null,
    city: invoice.buyerCity ?? invoice.builder?.billingCity ?? invoice.site?.city ?? null,
    state: invoice.buyerState ?? invoice.builder?.billingState ?? invoice.site?.state ?? null,
    pincode: invoice.buyerPincode ?? invoice.builder?.billingPincode ?? invoice.site?.pincode ?? null,
    stateCode: invoice.buyerStateCode ?? placeOfSupplyStateCode,
  };

  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate,
    status: invoice.status,
    documentType: invoice.documentType ?? "INV",
    supplyType: invoice.supplyType ?? "B2B",
    reverseCharge: Boolean(invoice.reverseCharge),
    placeOfSupplyStateCode,
    placeOfSupplyStateName,
    sellerStateCode,
    orderId: invoice.orderId,
    enquiryId: invoice.enquiryId ?? invoice.order?.enquiryId ?? invoice.orderId,
    builder: invoice.builder
      ? { id: invoice.builder.id, name: invoice.builder.name, email: invoice.builder.email, phone: invoice.builder.phone }
      : null,
    buyer,
    site: invoice.site
      ? {
          id: invoice.site.id,
          name: invoice.site.name,
          addressLine: invoice.site.addressLine,
          city: invoice.site.city,
          state: invoice.site.state,
          pincode: invoice.site.pincode,
          gstin: invoice.site.gstin,
        }
      : null,
    // Ship-from/ship-to — location only, never the supplier's identity, per
    // the buyer-facing privacy requirement.
    shipFrom:
      invoice.shipFromAddressLine || invoice.shipFromCity || invoice.shipFromState || invoice.shipFromPincode
        ? {
            addressLine: invoice.shipFromAddressLine ?? null,
            city: invoice.shipFromCity ?? null,
            state: invoice.shipFromState ?? null,
            pincode: invoice.shipFromPincode ?? null,
          }
        : null,
    shipTo:
      invoice.shipToAddressLine || invoice.shipToCity || invoice.shipToState || invoice.shipToPincode || invoice.site
        ? {
            addressLine: invoice.site?.addressLine ?? invoice.shipToAddressLine ?? null,
            city: invoice.site?.city ?? invoice.shipToCity ?? null,
            state: invoice.site?.state ?? invoice.shipToState ?? null,
            pincode: invoice.site?.pincode ?? invoice.shipToPincode ?? null,
          }
        : null,
    lineItems: sortLineItemsByCartOrder(invoice.lineItems ?? [], (li: any) => ({
      sortOrder: li.sortOrder ?? null,
      productName: li.productName ?? null,
      category: null,
    })).map((li: any, index: number) => {
      const lineTaxRate = li.taxRate !== null && li.taxRate !== undefined ? toNumber(li.taxRate) : null;
      const lineTaxAmount = toNumber(li.taxAmount);
      let lineCgst = toNumber(li.cgstAmount);
      let lineSgst = toNumber(li.sgstAmount);
      let lineIgst = toNumber(li.igstAmount);

      if (lineCgst === 0 && lineSgst === 0 && lineIgst === 0 && lineTaxAmount > 0) {
        if (isIntraState) {
          lineCgst = Math.round((lineTaxAmount / 2 + Number.EPSILON) * 100) / 100;
          lineSgst = Math.round((lineTaxAmount - lineCgst + Number.EPSILON) * 100) / 100;
        } else {
          lineIgst = lineTaxAmount;
        }
      }

      const hsnCode =
        li.hsnCode ??
        (li.productName?.toLowerCase().includes("cement")
          ? "2523"
          : li.productName?.toLowerCase().includes("steel") || li.productName?.toLowerCase().includes("tmt")
            ? "7214"
            : "6810");

      const roundedLineTotal = Math.round(toNumber(li.total));

      return {
        id: li.id,
        slNo: li.slNo ?? index + 1,
        productId: li.productId,
        productName: li.productName,
        description: li.description,
        hsnCode,
        uqc: li.uqc ?? "OTH",
        unit: li.unit ?? "Unit",
        isService: Boolean(li.isService),
        quantity: toNumber(li.quantity),
        unitPrice: toNumber(li.unitPrice),
        taxableAmount:
          li.taxableAmount !== null && li.taxableAmount !== undefined
            ? toNumber(li.taxableAmount)
            : toNumber(li.subtotal),
        taxRate: lineTaxRate,
        cgstRate:
          li.cgstRate !== null && li.cgstRate !== undefined
            ? toNumber(li.cgstRate)
            : isIntraState && lineTaxRate !== null
              ? lineTaxRate / 2
              : null,
        cgstAmount: lineCgst,
        sgstRate:
          li.sgstRate !== null && li.sgstRate !== undefined
            ? toNumber(li.sgstRate)
            : isIntraState && lineTaxRate !== null
              ? lineTaxRate / 2
              : null,
        sgstAmount: lineSgst,
        igstRate:
          li.igstRate !== null && li.igstRate !== undefined
            ? toNumber(li.igstRate)
            : !isIntraState && lineTaxRate !== null
              ? lineTaxRate
              : null,
        igstAmount: lineIgst,
        taxAmount: lineTaxAmount,
        subtotal: toNumber(li.subtotal),
        total: roundedLineTotal,
      };
    }),
    subtotal: toNumber(invoice.subtotal),
    // Invoice-level adjustments + reconciling taxable value (audit fix —
    // see Invoice.taxableValue's schema doc comment). `taxableValue` falls
    // back to `subtotal` for historical invoices generated before these
    // fields existed, so those invoices keep rendering exactly as before.
    freightChargeAmount,
    otherChargesAmount,
    discountAmount,
    roundingAdjustment,
    taxableValue,
    cgstAmount: cgstTotal,
    sgstAmount: sgstTotal,
    igstAmount: igstTotal,
    cessAmount: toNumber(invoice.cessAmount),
    taxAmount: totalTaxAmount,
    totalAmount: Math.round(totalAmount + Number.EPSILON),
    totalInWords: numberToIndianWords(Math.round(totalAmount + Number.EPSILON)),
    currency: invoice.currency,
    paymentStatus: invoice.paymentStatus,
    amountPaid: invoice.amountPaid !== null && invoice.amountPaid !== undefined ? toNumber(invoice.amountPaid) : null,
    amountDue: invoice.amountDue !== null && invoice.amountDue !== undefined ? toNumber(invoice.amountDue) : null,
    paymentDueDays:
      invoice.paymentDueDays !== null && invoice.paymentDueDays !== undefined
        ? toNumber(invoice.paymentDueDays)
        : invoice.builder?.paymentDueDays !== null && invoice.builder?.paymentDueDays !== undefined
          ? toNumber(invoice.builder.paymentDueDays)
          : 0,
    paymentDueDate: invoice.paymentDueDate ? new Date(invoice.paymentDueDate).toISOString() : null,
    paymentDueBy: (() => {
      const dueDays =
        invoice.paymentDueDays !== null && invoice.paymentDueDays !== undefined
          ? toNumber(invoice.paymentDueDays)
          : invoice.builder?.paymentDueDays !== null && invoice.builder?.paymentDueDays !== undefined
            ? toNumber(invoice.builder.paymentDueDays)
            : 0;
      if (invoice.paymentDueDate) {
        return new Date(invoice.paymentDueDate).toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        });
      }
      if (dueDays > 0) {
        const baseDate = invoice.invoiceDate ? new Date(invoice.invoiceDate) : new Date();
        const dueDate = new Date(baseDate.getTime() + dueDays * 24 * 60 * 60 * 1000);
        return dueDate.toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        });
      }
      return "Immediate";
    })(),
    bankDetails: BUILDOHUB_COMPANY.bankDetails,
    buyerPoNumber: invoice.buyerPoNumber ?? null,
    ewayBillNumber: invoice.ewayBillNumber ?? null,
    vehicleNumber: invoice.vehicleNumber ?? null,
    transporterName: invoice.transporterName ?? null,
    generatedBy: invoice.generatedBy
      ? { id: invoice.generatedBy.id, name: invoice.generatedBy.name, email: invoice.generatedBy.email }
      : null,
    generatedAt: invoice.generatedAt,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
  };
}
