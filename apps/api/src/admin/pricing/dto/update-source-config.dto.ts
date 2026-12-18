import { IsBoolean, IsOptional, IsString } from "class-validator";

/**
 * Body for PATCH /admin/pricing/sources/:id/config.
 * Allows admins to configure a source's baseUrl, Apify actor slug, cron
 * schedule, and compliance flags (robotsAllowed / ToS review) directly
 * from the Admin Portal before enabling the source.
 */
export class UpdateSourceConfigDto {
  @IsOptional()
  @IsString()
  baseUrl?: string | null;

  @IsOptional()
  @IsString()
  apifyActorId?: string | null;

  @IsOptional()
  @IsString()
  cronExpression?: string | null;

  @IsOptional()
  @IsBoolean()
  robotsAllowed?: boolean;

  @IsOptional()
  @IsBoolean()
  markTosReviewed?: boolean;

  @IsOptional()
  @IsString()
  tosReviewNote?: string | null;
}

