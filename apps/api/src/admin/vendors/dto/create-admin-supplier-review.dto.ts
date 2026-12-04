import { IsArray, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";

export class CreateAdminSupplierReviewDto {
  @IsInt()
  @Min(1)
  @Max(5)
  deliveryServiceRating: number;

  @IsInt()
  @Min(1)
  @Max(5)
  productQualityRating: number;

  @IsInt()
  @Min(1)
  @Max(5)
  serviceConvenienceRating: number;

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
  comment?: string;
}
