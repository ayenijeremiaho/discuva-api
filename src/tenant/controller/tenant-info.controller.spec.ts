import { DiscoverQueueService } from '../../discover/service/discover-queue.service';
import { ProtectedNameService } from '../../protected-name/protected-name.service';
import { AccountTypeService } from '../../account-type/account-type.service';
import { TenantReportService } from '../service/tenant-report.service';
/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { ConfigService } from '@nestjs/config';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantInfoController } from './tenant-info.controller';
import { Tenant } from '../entity/tenant.entity';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { CloudinaryService } from '../../utility/service/cloudinary.service';
import { CacheService } from '../../utility/service/cache.service';
import { TenantAssetService } from '../service/tenant-asset.service';
import { ChurchThemePreset } from '../enum/church-theme-preset.enum';
import { AuditLogService } from '../../utility/service/audit-log.service';
import { Admin } from '../../admin/entity/admin.entity';
import { TenantProfileService } from '../service/tenant-profile.service';

const currentAdmin = { id: 'admin-1', member: { id: 'member-1' } } as Admin;
const mockAuditLogService = { log: jest.fn() };

const mockTenantRepo = {
  exists: jest.fn().mockResolvedValue(false),
  findOneBy: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  save: jest.fn(),
};

const mockCacheService = {
  get: jest.fn().mockResolvedValue(undefined),
  set: jest.fn().mockResolvedValue(undefined),
  del: jest.fn().mockResolvedValue(1),
  delGlobal: jest.fn().mockResolvedValue(1),
  key: jest.fn().mockReturnValue('cache-key'),
};

const mockCls = {
  get: jest.fn().mockReturnValue('tenant-1'),
};

const mockCloudinaryService = {
  uploadBuffer: jest.fn(),
  deleteByPublicId: jest.fn(),
};

const mockTenantAssetService = {
  getCatalog: jest.fn(),
  getOverrides: jest.fn().mockResolvedValue({}),
  setOverride: jest.fn(),
  removeOverride: jest.fn(),
  forDisplay: jest.fn(),
};

const mockConfigService = {
  get: jest
    .fn()
    .mockReturnValue('https://cdn.example.com/platform-default-logo.png'),
};

const baseTenant = {
  id: 'tenant-1',
  name: 'Test Church',
  subdomain: 'test-church',
  logoUrl: null,
  logoPublicId: null,
  tagline: null,
  address: null,
  supportEmail: null,
  pwaShortName: null,
  themePreset: 'classic',
  previousThemePreset: null,
  currency: 'NGN',
  timezone: 'UTC',
};

const mockProtectedNames = {
  findNameMatch: jest.fn().mockResolvedValue(null),
  isReservedAddress: jest.fn().mockResolvedValue(false),
  list: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  remove: jest.fn(),
};

describe('TenantInfoController', () => {
  let controller: TenantInfoController;
  let tenantProfileService: TenantProfileService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockCls.get.mockReturnValue('tenant-1');
    mockTenantRepo.save.mockImplementation((t) => Promise.resolve(t));
    mockTenantAssetService.getOverrides.mockResolvedValue({});
    mockTenantAssetService.forDisplay.mockResolvedValue({
      assets: {},
      fromNetwork: [],
    });
    mockConfigService.get.mockImplementation((key: string) =>
      key === 'CURRENCY_LOCALE'
        ? 'en-GB'
        : 'https://cdn.example.com/platform-default-logo.png',
    );

    const module: TestingModule = await Test.createTestingModule({
      controllers: [TenantInfoController],
      providers: [
        {
          provide: DiscoverQueueService,
          useValue: {
            changed: jest.fn().mockResolvedValue(undefined),
            changedFor: jest.fn().mockResolvedValue(undefined),
            rebuildNow: jest.fn().mockResolvedValue(undefined),
            switchChanged: jest.fn().mockResolvedValue(0),
          },
        },
        {
          provide: ProtectedNameService,
          useValue: mockProtectedNames,
        },
        {
          provide: TenantReportService,
          useValue: {
            create: jest.fn(),
            listOpen: jest.fn(),
            markReviewed: jest.fn(),
          },
        },
        { provide: ClsService, useValue: mockCls },
        { provide: CloudinaryService, useValue: mockCloudinaryService },
        {
          provide: AccountTypeService,
          useValue: {
            getProfile: jest.fn().mockResolvedValue({ wording: [] }),
          },
        },
        { provide: CacheService, useValue: mockCacheService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: getRepositoryToken(Tenant), useValue: mockTenantRepo },
        { provide: TenantAssetService, useValue: mockTenantAssetService },
        { provide: AuditLogService, useValue: mockAuditLogService },
        TenantProfileService,
      ],
    })
      .overrideGuard(AdminGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(TenantInfoController);
    tenantProfileService = module.get(TenantProfileService);
  });

  describe('getInfo', () => {
    it("gives the apps the church's own country for phone numbers", async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        ...baseTenant,
        currency: 'GHS',
        requestDetails: { countryCode: 'GH' },
      });
      mockTenantAssetService.forDisplay.mockResolvedValue({
        assets: {},
        fromNetwork: [],
      });
      const result = await controller.getInfo();
      expect(result.phoneRegion).toBe('GH');
    });

    it('falls back to the LOGO_URL env default when the tenant has no logo of its own', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(baseTenant);
      mockTenantAssetService.forDisplay.mockResolvedValue({
        assets: { 'login-backdrop': 'https://cdn.example.com/login.jpg' },
        fromNetwork: [],
      });

      const result = await controller.getInfo();

      expect(result).toEqual({
        name: 'Test Church',
        privateGroup: false,
        subdomain: 'test-church',
        orgType: undefined,
        wording: [],
        logoUrl: 'https://cdn.example.com/platform-default-logo.png',
        tagline: null,
        address: null,
        supportEmail: null,
        pwaShortName: null,
        themePreset: 'classic',
        previousThemePreset: null,
        currency: 'NGN',
        timezone: 'UTC',
        phoneRegion: 'NG',
        assets: { 'login-backdrop': 'https://cdn.example.com/login.jpg' },
        network: null,
        networkRootId: undefined,
        hasBranches: false,
        closedAt: null,
      });
    });

    it('says whether the church has branches under it, asking only inside a network', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        ...baseTenant,
        id: 'root-1',
        networkRootId: 'root-1',
      });
      mockTenantRepo.exists.mockResolvedValueOnce(true);
      const result = await controller.getInfo();
      expect(result.hasBranches).toBe(true);
      expect(mockTenantRepo.exists).toHaveBeenCalledWith({
        where: {
          networkRootId: 'root-1',
          parentTenantId: 'root-1',
          isActive: true,
        },
      });
    });

    it("gives a branch its network's logo and theme, and says what comes from the network", async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        ...baseTenant,
        networkRootId: 'root-1',
        themeFromNetwork: true,
      });
      mockTenantRepo.findOne.mockResolvedValue({
        id: 'root-1',
        logoUrl: 'https://cdn.example.com/network.png',
        themePreset: 'forest',
      });
      mockTenantAssetService.forDisplay.mockResolvedValue({
        assets: { 'events-hero': 'net.jpg' },
        fromNetwork: ['events-hero'],
      });

      const result = await controller.getInfo();

      expect(result.logoUrl).toBe('https://cdn.example.com/network.png');
      expect(result.themePreset).toBe('forest');
      expect(result.network).toEqual({
        logo: true,
        theme: true,
        assets: ['events-hero'],
      });
    });

    it("keeps a branch's own logo and chosen theme", async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        ...baseTenant,
        networkRootId: 'root-1',
        themeFromNetwork: false,
        logoUrl: 'https://cdn.example.com/own.png',
      });

      const result = await controller.getInfo();

      expect(result.logoUrl).toBe('https://cdn.example.com/own.png');
      expect(result.themePreset).toBe('classic');
      expect(result.network).toEqual({ logo: false, theme: false, assets: [] });
      expect(mockTenantRepo.findOne).not.toHaveBeenCalled();
    });

    it("prefers the tenant's own uploaded logo over the LOGO_URL default", async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        ...baseTenant,
        logoUrl: 'https://cdn.example.com/own-logo.png',
      });

      const result = await controller.getInfo();

      expect(result.logoUrl).toBe('https://cdn.example.com/own-logo.png');
    });

    it('throws NotFoundException when there is no tenant in CLS', async () => {
      mockCls.get.mockReturnValue(undefined);
      await expect(controller.getInfo()).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateInfo', () => {
    it('delegates profile updates with the authenticated administrator identity', async () => {
      const update = jest
        .spyOn(tenantProfileService, 'updateProfile')
        .mockResolvedValueOnce({ ...baseTenant } as Tenant);
      const dto = { themePreset: ChurchThemePreset.OCEAN };

      const result = await controller.updateInfo(dto, currentAdmin);

      expect(update).toHaveBeenCalledWith(dto, {
        adminId: 'admin-1',
        memberId: 'member-1',
      });
      expect(result.name).toBe('Test Church');
      expect(mockTenantRepo.save).not.toHaveBeenCalled();
      expect(mockAuditLogService.log).not.toHaveBeenCalled();
      update.mockRestore();
    });

    it('applies only the provided fields and persists them', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({ ...baseTenant });

      const result = await controller.updateInfo(
        {
          tagline: 'New tagline',
          supportEmail: 'help@example.com',
        },
        currentAdmin,
      );

      expect(mockTenantRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Test Church',
          tagline: 'New tagline',
          supportEmail: 'help@example.com',
        }),
      );
      expect(result.tagline).toBe('New tagline');
      expect(result.supportEmail).toBe('help@example.com');
      expect(result.name).toBe('Test Church');
      expect(mockCacheService.del).toHaveBeenCalledWith(
        'tenant-branding:tenant-1',
      );
      expect(mockAuditLogService.log).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when there is no tenant in CLS', async () => {
      mockCls.get.mockReturnValue(undefined);
      await expect(
        controller.updateInfo({ tagline: 'x' }, currentAdmin),
      ).rejects.toThrow(NotFoundException);
    });

    it('persists and returns pwaShortName', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({ ...baseTenant });

      const result = await controller.updateInfo(
        {
          pwaShortName: 'FBC Lagos',
        },
        currentAdmin,
      );

      expect(mockTenantRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ pwaShortName: 'FBC Lagos' }),
      );
      expect(result.pwaShortName).toBe('FBC Lagos');
    });

    it('persists and returns the church-wide theme preset', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({ ...baseTenant });

      const result = await controller.updateInfo(
        {
          themePreset: ChurchThemePreset.OCEAN,
        },
        currentAdmin,
      );

      expect(mockTenantRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ themePreset: ChurchThemePreset.OCEAN }),
      );
      expect(result.themePreset).toBe(ChurchThemePreset.OCEAN);
      expect(result.previousThemePreset).toBe(ChurchThemePreset.CLASSIC);
      expect(mockAuditLogService.log).toHaveBeenCalledTimes(1);
      expect(mockAuditLogService.log).toHaveBeenCalledWith(
        'CHURCH_THEME_CHANGED',
        {
          actorId: 'member-1',
          targetId: 'tenant-1',
          targetName: 'Test Church',
          metadata: {
            adminId: 'admin-1',
            previousThemePreset: ChurchThemePreset.CLASSIC,
            themePreset: ChurchThemePreset.OCEAN,
          },
        },
      );
    });

    it('swaps the current preset into previous when reverting', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        ...baseTenant,
        themePreset: ChurchThemePreset.OCEAN,
        previousThemePreset: ChurchThemePreset.CLASSIC,
      });

      const result = await controller.updateInfo(
        {
          themePreset: ChurchThemePreset.CLASSIC,
        },
        currentAdmin,
      );

      expect(result.themePreset).toBe(ChurchThemePreset.CLASSIC);
      expect(result.previousThemePreset).toBe(ChurchThemePreset.OCEAN);
      expect(mockAuditLogService.log).toHaveBeenCalledWith(
        'CHURCH_THEME_CHANGED',
        expect.objectContaining({
          metadata: {
            adminId: 'admin-1',
            previousThemePreset: ChurchThemePreset.OCEAN,
            themePreset: ChurchThemePreset.CLASSIC,
          },
        }),
      );
    });

    it('does not audit an unchanged palette', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({ ...baseTenant });

      await controller.updateInfo(
        { themePreset: ChurchThemePreset.CLASSIC },
        currentAdmin,
      );

      expect(mockAuditLogService.log).not.toHaveBeenCalled();
    });

    it('does not audit a palette update that failed to save', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({ ...baseTenant });
      mockTenantRepo.save.mockRejectedValueOnce(new Error('Save failed'));

      await expect(
        controller.updateInfo(
          { themePreset: ChurchThemePreset.OCEAN },
          currentAdmin,
        ),
      ).rejects.toThrow('Save failed');

      expect(mockAuditLogService.log).not.toHaveBeenCalled();
    });
  });

  describe('uploadLogo', () => {
    const file = {
      buffer: Buffer.from('fake-image'),
      mimetype: 'image/png',
    } as Express.Multer.File;

    it('throws BadRequestException when no file is provided', async () => {
      await expect(controller.uploadLogo(undefined)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('uploads, saves the new logo, and deletes no previous asset when none existed', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({ ...baseTenant });
      mockCloudinaryService.uploadBuffer.mockResolvedValue({
        secureUrl: 'https://cdn.example.com/logo.png',
        publicId: 'church-logos/1',
        resourceType: 'image',
      });

      const result = await controller.uploadLogo(file);

      expect(mockCloudinaryService.uploadBuffer).toHaveBeenCalledWith(
        file.buffer,
        'church-logos',
        undefined,
        'image/png',
      );
      expect(mockTenantRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          logoUrl: 'https://cdn.example.com/logo.png',
          logoPublicId: 'church-logos/1',
        }),
      );
      expect(mockCloudinaryService.deleteByPublicId).not.toHaveBeenCalled();
      expect(result.logoUrl).toBe('https://cdn.example.com/logo.png');
      expect(mockCacheService.del).toHaveBeenCalledWith(
        'tenant-branding:tenant-1',
      );
    });

    it('deletes the previous asset after replacing an existing logo', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        ...baseTenant,
        logoUrl: 'https://cdn.example.com/old.png',
        logoPublicId: 'church-logos/old',
      });
      mockCloudinaryService.uploadBuffer.mockResolvedValue({
        secureUrl: 'https://cdn.example.com/new.png',
        publicId: 'church-logos/new',
        resourceType: 'image',
      });

      await controller.uploadLogo(file);

      expect(mockCloudinaryService.deleteByPublicId).toHaveBeenCalledWith(
        'church-logos/old',
        'image',
      );
    });
  });

  describe('removeLogo', () => {
    it('clears the logo fields and deletes the Cloudinary asset', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        ...baseTenant,
        logoUrl: 'https://cdn.example.com/old.png',
        logoPublicId: 'church-logos/old',
      });

      const result = await controller.removeLogo();

      expect(mockTenantRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ logoUrl: null, logoPublicId: null }),
      );
      expect(mockCloudinaryService.deleteByPublicId).toHaveBeenCalledWith(
        'church-logos/old',
        'image',
      );
      // The response falls back to LOGO_URL once the tenant's own logo is
      // cleared — null is the DB column value, not what callers see.
      expect(result.logoUrl).toBe(
        'https://cdn.example.com/platform-default-logo.png',
      );
      expect(mockCacheService.del).toHaveBeenCalledWith(
        'tenant-branding:tenant-1',
      );
    });

    it('does not call Cloudinary delete when there was no logo', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({ ...baseTenant });
      await controller.removeLogo();
      expect(mockCloudinaryService.deleteByPublicId).not.toHaveBeenCalled();
    });
  });

  describe('getAssetCatalog', () => {
    it('delegates to TenantAssetService', () => {
      mockTenantAssetService.getCatalog.mockReturnValue([
        { key: 'login-backdrop' },
      ]);
      expect(controller.getAssetCatalog()).toEqual([{ key: 'login-backdrop' }]);
    });
  });

  describe('setAsset', () => {
    const file = {
      buffer: Buffer.from('fake-image'),
      mimetype: 'image/png',
    } as Express.Multer.File;

    it('throws BadRequestException when no file is provided', async () => {
      await expect(
        controller.setAsset('login-backdrop', undefined),
      ).rejects.toThrow(BadRequestException);
    });

    it('resolves the current tenant and delegates to TenantAssetService', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({ ...baseTenant });
      mockTenantAssetService.forDisplay.mockResolvedValue({
        assets: { 'login-backdrop': 'https://cdn.example.com/new-login.jpg' },
        fromNetwork: [],
      });

      const result = await controller.setAsset('login-backdrop', file);

      expect(mockTenantAssetService.setOverride).toHaveBeenCalledWith(
        'tenant-1',
        'login-backdrop',
        file,
      );
      expect(result).toEqual({
        assets: { 'login-backdrop': 'https://cdn.example.com/new-login.jpg' },
        fromNetwork: [],
      });
    });
  });

  describe('removeAsset', () => {
    it('resolves the current tenant and delegates to TenantAssetService', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({ ...baseTenant });
      mockTenantAssetService.removeOverride.mockResolvedValue({});

      const result = await controller.removeAsset('login-backdrop');

      expect(mockTenantAssetService.removeOverride).toHaveBeenCalledWith(
        'tenant-1',
        'login-backdrop',
      );
      expect(result).toEqual({ assets: {}, fromNetwork: [] });
    });
  });
});
