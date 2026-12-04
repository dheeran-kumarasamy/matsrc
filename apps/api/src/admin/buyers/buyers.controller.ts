import { Body, Controller, Get, Param, Patch, Post, UseGuards } from "@nestjs/common";
import { Role } from "@matsrc/db";
import { CurrentUser } from "src/auth/current-user.decorator";
import { OptionalJwtAuthGuard } from "src/auth/optional-jwt-auth.guard";
import { Roles } from "src/auth/roles.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { BuyersService } from "./buyers.service";
import { UpdateBuyerCreditTermsDto } from "./dto/update-buyer-credit-terms.dto";
import { CreateBuyerBehaviorReviewDto } from "./dto/create-buyer-behavior-review.dto";

@Controller("admin/buyers")
@UseGuards(OptionalJwtAuthGuard, RoleGuard)
@Roles(Role.ADMIN, Role.SUPER_ADMIN)
export class BuyersController {
  constructor(private readonly buyersService: BuyersService) {}

  @Get()
  async findAll() {
    return this.buyersService.findAll();
  }

  @Get(":id")
  async findOne(@Param("id") id: string) {
    return this.buyersService.findOne(id);
  }

  @Patch(":id/credit-terms")
  async updateCreditTerms(@Param("id") id: string, @Body() dto: UpdateBuyerCreditTermsDto) {
    return this.buyersService.updateCreditTerms(id, dto.paymentDueDays);
  }

  @Post(":id/reviews")
  async createReview(
    @Param("id") id: string,
    @Body() dto: CreateBuyerBehaviorReviewDto,
    @CurrentUser() user: any
  ) {
    return this.buyersService.createReview(id, dto, user);
  }
}

