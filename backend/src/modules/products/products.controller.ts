// File: backend/src/modules/products/products.controller.ts
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Module,
  Patch,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPreconditionFailedResponse,
  ApiProduces,
  ApiPropertyOptional,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { ApiPageResponse, Page, PaginationQueryDto } from '../../common/dto/pagination.dto';
import { SetActiveDto } from '../../common/dto/status.dto';
import { AppException } from '../../common/errors/app-exception';
import { withEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import {
  ConfirmImageDto,
  CreateProductDto,
  ExportProductsQueryDto,
  ImageUploadRequestDto,
  ImageUploadTicketDto,
  ImportQueryDto,
  ImportResultDto,
  ListProductsQueryDto,
  LocationStockDto,
  LookupProductQueryDto,
  MovementDto,
  ProductDetailDto,
  ProductDto,
  UpdateProductDto,
} from './dto/product.dto';
import { IMPORT_MAX_FILE_BYTES, ProductsExcelService, XLSX_MIME } from './products-excel.service';
import { ProductsService } from './products.service';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag from GET /products/:id; 412 if the product changed since' };

export class MovementsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;
}

/** Local date as YYYYMMDD in Asia/Bangkok, for download file names. */
function bangkokDate(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).replace(/-/g, '');
}

function xlsxDownload(res: Response, buffer: Buffer, fileName: string): StreamableFile {
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(buffer, { type: XLSX_MIME, length: buffer.length });
}

@ApiTags('Products')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly excel: ProductsExcelService,
  ) {}

  @Get()
  @RequirePermissions('product.read')
  @ApiOperation({
    summary: 'List products (search: SKU, barcode, name, Thai name, brand, model). Stock figures cover only warehouses the caller may view',
  })
  @ApiPageResponse(ProductDto)
  list(@CurrentUser() user: AuthUser, @Query() query: ListProductsQueryDto): Promise<Page<ProductDto>> {
    return this.products.list(user, query);
  }

  @Get('lookup')
  @RequirePermissions('product.read')
  @ApiOperation({ summary: 'Find one product by exact SKU or barcode (scanner input)' })
  @ApiOkResponse({ type: ProductDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  lookup(@CurrentUser() user: AuthUser, @Query() query: LookupProductQueryDto): Promise<ProductDto> {
    return this.products.lookup(user, query.code);
  }

  @Get('export')
  @RequirePermissions('product.read', 'report.export')
  @ApiOperation({ summary: `Export products matching the list filters as .xlsx (max 50,000 rows; X-Export-Truncated: true when cut)` })
  @ApiProduces(XLSX_MIME)
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async export(@CurrentUser() user: AuthUser, @Query() query: ExportProductsQueryDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { buffer, rowCount, truncated } = await this.excel.export(user, query);
    res.setHeader('X-Export-Rows', String(rowCount));
    res.setHeader('X-Export-Truncated', String(truncated));
    return xlsxDownload(res, buffer, `products-${bangkokDate()}.xlsx`);
  }

  @Get('import/template')
  @RequirePermissions('product.import')
  @ApiOperation({ summary: 'Download the import template (.xlsx) with instructions and the valid codes' })
  @ApiProduces(XLSX_MIME)
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async template(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return xlsxDownload(res, await this.excel.template(), 'product-import-template.xlsx');
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermissions('product.import')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: IMPORT_MAX_FILE_BYTES, files: 1, fields: 5 } }))
  @ApiOperation({
    summary:
      'Import products from .xlsx (≤ 5 MB, ≤ 5,000 rows). dryRun=true (default) only validates. With dryRun=false every row is written in one transaction, or none',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOkResponse({ type: ImportResultDto })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'IMPORT_INVALID (details.errors lists row errors)' })
  importProducts(
    @CurrentUser() actor: AuthUser,
    @Query() query: ImportQueryDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<ImportResultDto> {
    if (!file?.buffer?.length) throw new AppException('INVALID_FILE', { details: { reason: 'NO_FILE' } });
    if (!/\.xlsx$/i.test(file.originalname ?? '')) throw new AppException('INVALID_FILE', { details: { reason: 'NOT_XLSX' } });
    return this.excel.import(actor, file.buffer, { dryRun: query.dryRun ?? true, mode: query.mode ?? 'create' });
  }

  @Get(':id')
  @RequirePermissions('product.read')
  @ApiOperation({ summary: 'Product with stock per warehouse (caller-visible) and a signed image URL; returns ETag' })
  @ApiOkResponse({ type: ProductDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<ProductDetailDto> {
    return withEtag(res, await this.products.findOne(user, id));
  }

  @Post()
  @RequirePermissions('product.manage')
  @ApiOperation({ summary: 'Create a product (item type comes from the category)' })
  @ApiCreatedResponse({ type: ProductDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_SKU / DUPLICATE_BARCODE' })
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateProductDto, @Res({ passthrough: true }) res: Response): Promise<ProductDetailDto> {
    return withEtag(res, await this.products.create(actor, dto));
  }

  @Patch(':id')
  @RequirePermissions('product.manage')
  @ApiOperation({ summary: 'Update a product (trackingType, unit and isAsset are locked once stock movements exist)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: ProductDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_SKU / DUPLICATE_BARCODE / PRODUCT_FIELD_LOCKED' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateProductDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProductDetailDto> {
    return withEtag(res, await this.products.update(actor, id, dto, ifMatch));
  }

  @Patch(':id/status')
  @RequirePermissions('product.manage')
  @ApiOperation({ summary: 'Activate / deactivate (deactivation requires zero stock in every warehouse)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: ProductDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'PRODUCT_HAS_STOCK' })
  async setStatus(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: SetActiveDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProductDetailDto> {
    return withEtag(res, await this.products.setActive(actor, id, dto.isActive, ifMatch));
  }

  @Get(':id/stock')
  @RequirePermissions('product.read', 'inventory.read')
  @ApiOperation({ summary: 'On-hand stock per location (warehouses the caller may view)' })
  @ApiOkResponse({ type: LocationStockDto, isArray: true })
  stock(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<LocationStockDto[]> {
    return this.products.stock(user, id);
  }

  @Get(':id/movements')
  @RequirePermissions('product.read', 'inventory.read')
  @ApiOperation({ summary: 'Stock ledger entries of the product, newest first' })
  @ApiPageResponse(MovementDto)
  movements(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Query() query: MovementsQueryDto): Promise<Page<MovementDto>> {
    return this.products.movements(user, id, query);
  }

  @Post(':id/image/upload-url')
  @HttpCode(200)
  @RequirePermissions('product.manage')
  @ApiOperation({ summary: 'Step 1/3: get a signed Supabase Storage URL to PUT the image to (JPEG/PNG/WebP ≤ 5 MB)' })
  @ApiOkResponse({ type: ImageUploadTicketDto })
  requestImageUpload(@UuidParam('id') id: string, @Body() dto: ImageUploadRequestDto): Promise<ImageUploadTicketDto> {
    return this.products.requestImageUpload(id, dto);
  }

  @Put(':id/image')
  @RequirePermissions('product.manage')
  @ApiOperation({ summary: 'Step 3/3: verify the uploaded object (real type, size, SHA-256) and set it as the product image' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: ProductDetailDto })
  async confirmImage(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: ConfirmImageDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProductDetailDto> {
    return withEtag(res, await this.products.confirmImage(actor, id, dto, ifMatch));
  }

  @Delete(':id/image')
  @RequirePermissions('product.manage')
  @ApiOperation({ summary: 'Remove the product image (the file is kept as history)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: ProductDetailDto })
  async removeImage(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProductDetailDto> {
    return withEtag(res, await this.products.removeImage(actor, id, ifMatch));
  }
}

@Module({ controllers: [ProductsController], providers: [ProductsService, ProductsExcelService], exports: [ProductsService] })
export class ProductsModule {}
