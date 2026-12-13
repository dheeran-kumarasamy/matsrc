import { IsBoolean, IsOptional } from "class-validator";

export class UpdateCatalogProductDto {
  @IsOptional()
  @IsBoolean()
  isOrderable?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

