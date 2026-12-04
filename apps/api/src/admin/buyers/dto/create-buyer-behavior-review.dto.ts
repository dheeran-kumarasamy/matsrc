import { BuyerRiskTier } from "@matsrc/db";
import { IsArray, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";

export class CreateBuyerBehaviorReviewDto {
  @IsInt()
  @Min(1)
  @Max(5)
  paymentPromptnessRating: number;

  @IsInt()
  @Min(1)
  @Max(5)
  orderCommitmentRating: number;

  @IsInt()
  @Min(1)
  @Max(5)
  siteCoordinationRating: number;

  @IsInt()
  @Min(1)
  @Max(5)
  documentationComplianceRating: number;

  @IsOptional()
  @IsEnum(BuyerRiskTier)
  riskTier?: BuyerRiskTier;

  @IsOptional()
  @IsInt()
  @Min(0)
  recommendedCreditDays?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  recommendedTerms?: string;

  @IsOptional()
  @IsString()
  orderId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}
