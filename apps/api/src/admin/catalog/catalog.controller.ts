import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { Roles } from "src/auth/roles.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { CurrentUser } from "src/auth/current-user.decorator";
import { CatalogEntity, CatalogService } from "./catalog.service";
import { CreateCatalogItemDto } from "./dto/create-catalog-item.dto";
import { UpdateCatalogItemDto } from "./dto/update-catalog-item.dto";
import { UpdateOrderSplittingConfigDto } from "./dto/update-order-splitting-config.dto";
import { UpdateCatalogProductDto } from "./dto/update-catalog-product.dto";

const VALID_ENTITIES: CatalogEntity[] = ["category", "brand", "grade", "unit"];

function assertEntity(entity: string): CatalogEntity {
  if (!VALID_ENTITIES.includes(entity as CatalogEntity)) {
    throw new BadRequestException(`Unknown catalog entity: ${entity}`);
  }
  return entity as CatalogEntity;
}

@Controller("admin/catalog")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
export class CatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get("order-splitting-config")
  getOrderSplittingConfig() {
    return this.catalogService.getOrderSplittingConfig();
  }

  @Put("order-splitting-config")
  updateOrderSplittingConfig(
    @Body() dto: UpdateOrderSplittingConfigDto,
    @CurrentUser() user: any
  ) {
    return this.catalogService.updateOrderSplittingConfig(dto, user?.userId ?? "system");
  }

  @Get("products")
  findProducts() {
    return this.catalogService.findProducts();
  }

  @Patch("products/:id")
  updateProduct(
    @Param("id") id: string,
    @Body() dto: UpdateCatalogProductDto,
    @CurrentUser() user: any
  ) {
    return this.catalogService.updateProduct(id, dto, user?.userId ?? "system");
  }

  @Get(":entity")
  findAll(@Param("entity") entity: string) {
    return this.catalogService.findAll(assertEntity(entity));
  }

  @Get(":entity/:id")
  findOne(@Param("entity") entity: string, @Param("id") id: string) {
    return this.catalogService.findOne(assertEntity(entity), id);
  }

  @Post(":entity")
  create(@Param("entity") entity: string, @Body() dto: CreateCatalogItemDto, @CurrentUser() user: any) {
    return this.catalogService.create(assertEntity(entity), dto, user?.userId ?? "system");
  }

  @Patch(":entity/:id")
  update(
    @Param("entity") entity: string,
    @Param("id") id: string,
    @Body() dto: UpdateCatalogItemDto,
    @CurrentUser() user: any
  ) {
    return this.catalogService.update(assertEntity(entity), id, dto, user?.userId ?? "system");
  }

  @Delete(":entity/:id")
  @RequireStepUp(300)
  deactivate(@Param("entity") entity: string, @Param("id") id: string, @CurrentUser() user: any) {
    return this.catalogService.deactivate(assertEntity(entity), id, user?.userId ?? "system");
  }
}
