"use server";

import { redirect } from "next/navigation";
import { auth } from "@/auth";
import {
  submitOnboardingForReview,
  upsertKycDocument,
  updateSupplierProfile,
  type KycDocType,
} from "@/lib/supplier-data";

const ALLOWED_TYPES = ["GST_CERT", "TRADE_LICENCE", "BIS_CERT", "AADHAAR"] as const;

function isValidDocType(v: unknown): v is KycDocType {
  return ALLOWED_TYPES.includes(v as KycDocType);
}

export async function submitKycDocument(formData: FormData) {
  const session = await auth();
  if (!session?.user?.email) redirect("/sign-in");

  const docType = formData.get("docType");
  const file = formData.get("file");

  if (!isValidDocType(docType)) {
    throw new Error("Invalid document type");
  }

  const fileName = file instanceof File && file.name ? file.name : "document";
  await upsertKycDocument(session.user.email, docType, fileName);
}

export async function saveBusinessInfo(data: {
  companyName: string;
  contactName: string;
  phone: string;
  whatsappNumber: string;
  bisLicenceNo: string;
  region?: string;
  dispatchDistrictId?: string;
  dispatchPincode?: string;
  serviceAreaMode?: "STRICT_AREAS" | "RADIUS_AROUND_ORIGIN" | "";
  serviceRadiusKm?: string;
  defaultFreightPerKmPerMt?: string;
  servesAllDistricts?: boolean;
  serviceAreas?: Array<{
    districtId: string;
    freightPerKmPerMt?: string;
    estimatedDeliveryDays?: string;
  }>;
}) {
  const session = await auth();
  if (!session?.user?.email) redirect("/sign-in");

  const email = session.user.email;
  await updateSupplierProfile(
    {
      companyName: data.companyName.trim(),
      contactName: data.contactName.trim(),
      email, // keep existing email unchanged
      phone: data.phone.trim(),
      whatsappNumber: data.whatsappNumber.trim(),
      bisLicenceNo: data.bisLicenceNo.trim(),
      region: data.region?.trim() ?? "",
      dispatchDistrictId: data.dispatchDistrictId,
      dispatchPincode: data.dispatchPincode,
      serviceAreaMode: data.serviceAreaMode,
      serviceRadiusKm: data.serviceRadiusKm,
      defaultFreightPerKmPerMt: data.defaultFreightPerKmPerMt,
      servesAllDistricts: data.servesAllDistricts,
      serviceAreas: data.serviceAreas,
    },
    email
  );
}

export async function submitOnboarding() {
  const session = await auth();
  if (!session?.user?.email) redirect("/sign-in");

  await submitOnboardingForReview(session.user.email);
}
