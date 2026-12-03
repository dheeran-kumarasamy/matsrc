import { Type } from "class-transformer";
import { ArrayMinSize, IsArray, IsEnum, IsNumber, IsOptional, IsString, Min, ValidateNested } from "class-validator";

export enum ReviewAction {
  SEND_TO_BUYER = "SEND_TO_BUYER",
  REJECT = "REJECT",
}

export enum MarkupType {
  PERCENT = "PERCENT",
  FLAT = "FLAT",
}

export class ReviewSupplierQuoteDto {
  @IsEnum(ReviewAction)
  action: ReviewAction;

  @IsOptional()
  @IsEnum(MarkupType)
  markupType?: MarkupType;

  @IsOptional()
  @IsNumber()
  @Min(0)
  markupPercent?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  markupAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  buyerUnitPrice?: number;

  @IsOptional()
  @IsString()
  adminNotes?: string;
}

export class BatchReviewQuoteItemDto {
  @IsString()
  quoteId: string;

  @IsOptional()
  @IsEnum(MarkupType)
  markupType?: MarkupType;

  @IsOptional()
  @IsNumber()
  @Min(0)
  markupPercent?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  markupAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  buyerUnitPrice?: number;

  @IsOptional()
  @IsString()
  adminNotes?: string;
}

export class ReviewSupplierQuotesBatchDto {
  @IsEnum(ReviewAction)
  action: ReviewAction;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BatchReviewQuoteItemDto)
  @ArrayMinSize(1)
  items: BatchReviewQuoteItemDto[];
}
