import { IsBoolean, IsOptional } from "class-validator";

export class UpdateOrderSplittingConfigDto {
  @IsOptional()
  @IsBoolean()
  allowMultiSupplierSplitting?: boolean;

  @IsOptional()
  @IsBoolean()
  splitOnlyAcrossCategories?: boolean;
}

