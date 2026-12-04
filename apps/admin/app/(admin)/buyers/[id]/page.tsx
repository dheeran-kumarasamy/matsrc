import { adminApiGet } from "@/lib/api";
import { requireMenu } from "@/lib/rbac";
import {
  BuyerBehaviorRepository,
  type BuyerBehaviorReviewItem,
  type BuyerBehaviorSummaryData,
  type BuyerOrderItem,
  type BuyerProfileDetail,
} from "@/components/admin/BuyerBehaviorRepository";

type Props = {
  params: { id: string };
};

type BuyerDetailResponse = {
  buyer: BuyerProfileDetail;
  behaviorSummary: BuyerBehaviorSummaryData;
  reviews: BuyerBehaviorReviewItem[];
  recentOrders: BuyerOrderItem[];
};

export default async function BuyerDetailPage({ params }: Props) {
  await requireMenu("buyers");

  const data = await adminApiGet<BuyerDetailResponse>(`/admin/buyers/${params.id}`).catch(() => null);

  if (!data?.buyer) {
    return (
      <div className="panel p-6 text-sm text-slate-600">
        Buyer record could not be loaded or does not exist.
      </div>
    );
  }

  return (
    <BuyerBehaviorRepository
      buyer={data.buyer}
      behaviorSummary={data.behaviorSummary}
      reviews={data.reviews}
      recentOrders={data.recentOrders}
    />
  );
}
