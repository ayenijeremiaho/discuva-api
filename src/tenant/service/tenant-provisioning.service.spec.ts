import { OrganisationTypeEnum } from '../enum/organisation-type.enum';
import { ProtectedNameService } from '../../protected-name/protected-name.service';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { getQueueToken } from '@nestjs/bull';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { ConfigService } from '@nestjs/config';
import {
  TenantProvisioningService,
  TENANT_PROVISIONING_QUEUE,
  TENANT_PROVISIONING_JOB,
} from './tenant-provisioning.service';
import { Tenant } from '../entity/tenant.entity';
import { Subscription } from '../../billing/entity/subscription.entity';
import { Member } from '../../member/entity/member.entity';
import { UtilityService } from '../../utility/service/utility.service';
import { TenantOnboardingEvent } from '../entity/tenant-onboarding-event.entity';
import { TenantOnboardingStatus } from '../enum/tenant-onboarding-status.enum';
import { TenantOnboardingActorType } from '../enum/tenant-onboarding-actor-type.enum';
import { PlatformAdmin } from '../../platform-admin/entity/platform-admin.entity';
import { PlatformAdminPermission } from '../../platform-admin/enum/platform-admin-permission.enum';

const mockTenantRepo = {
  findOne: jest.fn(),
  find: jest.fn(),
  findOneBy: jest.fn(),
  save: jest.fn(),
  update: jest.fn(),
  create: jest.fn((v) => v),
};
const mockSubscriptionRepo = {
  findOneBy: jest.fn(),
  save: jest.fn(),
  create: jest.fn((v) => v),
};
const mockEventRepo = {
  save: jest.fn(),
  findOne: jest.fn(),
  create: jest.fn((v) => v),
};
const mockPlatformAdminRepo = { find: jest.fn() };
const mockProvisioningQueue = { add: jest.fn() };
const mockDataSource = { query: jest.fn() };
const mockUtilityService = { sendEmailWithTemplate: jest.fn() };
const mockConfigService = {
  get: jest.fn((key: string) => {
    if (key === 'ADMIN_LOGIN_URL') return 'https://admin.example.com';
    if (key === 'PLATFORM_LOGIN_URL') return 'https://platform.example.com';
    return 'Discuva';
  }),
};

// Real runWith/withTransaction set up AsyncLocalStorage + a DB transaction —
// neither is what this spec is testing (trusted elsewhere) — just invoking
// the callback is enough to exercise seedTenantAdmin's real logic.
const mockTx = {
  query: jest.fn(),
  findOneBy: jest.fn(),
  save: jest.fn((entity) => Promise.resolve({ id: 'generated-id', ...entity })),
  create: jest.fn((_entity, data) => data),
};
const mockCls = { runWith: jest.fn((_store, fn) => fn()) };
const mockTxHost = { tx: mockTx, withTransaction: jest.fn((fn) => fn()) };

const mockProtectedNames = {
  findNameMatch: jest.fn().mockResolvedValue(null),
  isReservedAddress: jest.fn().mockResolvedValue(false),
  list: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  remove: jest.fn(),
};

describe('TenantProvisioningService', () => {
  let service: TenantProvisioningService;

  const baseParams = {
    subdomain: 'test-church',
    churchName: 'Test Church',
    adminFirstname: 'Ada',
    adminLastname: 'Min',
    adminEmail: 'admin@test-church.org',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockCls.runWith.mockImplementation((_store, fn) => fn());
    mockTxHost.withTransaction.mockImplementation((fn) => fn());
    mockTx.save.mockImplementation((entity) =>
      Promise.resolve({ id: 'generated-id', ...entity }),
    );
    mockTx.create.mockImplementation((_entity, data) => data);
    mockTx.query.mockResolvedValue([{ c: 0 }]); // no admins yet
    mockTx.findOneBy.mockResolvedValue(null); // no existing role/member

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        {
          provide: ProtectedNameService,
          useValue: mockProtectedNames,
        },
        TenantProvisioningService,
        { provide: getDataSourceToken(), useValue: mockDataSource },
        { provide: getRepositoryToken(Tenant), useValue: mockTenantRepo },
        {
          provide: getRepositoryToken(Subscription),
          useValue: mockSubscriptionRepo,
        },
        {
          provide: getRepositoryToken(TenantOnboardingEvent),
          useValue: mockEventRepo,
        },
        {
          provide: getRepositoryToken(PlatformAdmin),
          useValue: mockPlatformAdminRepo,
        },
        {
          provide: getQueueToken(TENANT_PROVISIONING_QUEUE),
          useValue: mockProvisioningQueue,
        },
        { provide: ClsService, useValue: mockCls },
        { provide: TransactionHost, useValue: mockTxHost },
        { provide: UtilityService, useValue: mockUtilityService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();
    service = module.get(TenantProvisioningService);

    mockTenantRepo.findOneBy.mockResolvedValue(null);
    mockTenantRepo.save.mockImplementation((t) =>
      Promise.resolve({ id: 'tenant-1', ...t }),
    );
    mockSubscriptionRepo.findOneBy.mockResolvedValue(null);
    mockDataSource.query.mockResolvedValue(undefined);
    mockTenantRepo.update.mockResolvedValue(undefined);
    mockPlatformAdminRepo.find.mockResolvedValue([]);
    mockProvisioningQueue.add.mockResolvedValue(undefined);
  });

  // provision() itself creates a real, unmocked DataSource inside
  // runTenantMigrations() to run tenant-schema migrations — that's only
  // exercisable against a live Postgres instance (this codebase has no
  // existing precedent of unit-testing provision() end-to-end for exactly
  // this reason). These specs call the private seedTenantAdmin/
  // sendWelcomeEmail methods directly instead, which is where all of this
  // change's actual new logic lives.
  const baseTenant = {
    id: 'tenant-1',
    subdomain: 'test-church',
    schemaName: 'church_test_church',
    name: 'Test Church',
  } as Tenant;

  describe('seedTenantAdmin — no adminPasswordHash supplied (signup and platform-admin paths)', () => {
    it('generates a random password, seeds a welcome OTP, and returns it', async () => {
      const otp = await (service as any).seedTenantAdmin(
        baseTenant,
        baseParams,
      );

      const memberSaveCall = mockTx.save.mock.calls.find(
        (call) => call[0]?.email === baseParams.adminEmail,
      );
      expect(memberSaveCall).toBeDefined();
      expect(memberSaveCall[0].password).toEqual(expect.any(String));
      expect(memberSaveCall[0].password).not.toBe('');
      expect(memberSaveCall[0].changedPassword).toBe(false);

      const otpSaveCall = mockTx.save.mock.calls.find(
        (call) => call[0]?.memberId === 'generated-id',
      );
      expect(otpSaveCall).toBeDefined();
      expect(otpSaveCall[0].otpHash).toEqual(expect.any(String));
      expect(otpSaveCall[0].expiresAt.getTime()).toBeGreaterThan(Date.now());

      expect(otp).toMatch(/^\d{6}$/);
    });
  });

  describe('sendWelcomeEmail', () => {
    it('emails the new admin a set-password link carrying the tenant subdomain as a query param, not a subdomain host (discuva-admin has no wildcard)', () => {
      (service as any).sendWelcomeEmail(baseTenant, baseParams, '123456');

      expect(mockUtilityService.sendEmailWithTemplate).toHaveBeenCalledWith(
        baseParams.adminEmail,
        expect.stringContaining(baseParams.churchName),
        'tenant-welcome',
        expect.objectContaining({
          email: baseParams.adminEmail,
          otp: '123456',
          set_password_url: `https://admin.example.com/set-password?email=${encodeURIComponent(baseParams.adminEmail)}&otp=123456&subdomain=${baseTenant.subdomain}`,
        }),
      );
    });
  });

  describe('seedTenantAdmin — adminPasswordHash supplied (provision-tenant CLI only)', () => {
    it('uses the caller-supplied hash, sets changedPassword true, and generates no OTP', async () => {
      const otp = await (service as any).seedTenantAdmin(baseTenant, {
        ...baseParams,
        adminPasswordHash: 'caller-supplied-hash',
      });

      const memberSaveCall = mockTx.save.mock.calls.find(
        (call) => call[0]?.email === baseParams.adminEmail,
      );
      expect(memberSaveCall[0].password).toBe('caller-supplied-hash');
      expect(memberSaveCall[0].changedPassword).toBe(true);

      const otpSaveCall = mockTx.save.mock.calls.find(
        (call) => call[0]?.otpHash !== undefined,
      );
      expect(otpSaveCall).toBeUndefined();
      expect(otp).toBeNull();
    });
  });

  describe('seedTenantAdmin — resuming an already-seeded tenant', () => {
    it('does not regenerate a password/OTP', async () => {
      mockTx.query.mockResolvedValue([{ c: 1 }]); // an admin already exists

      const otp = await (service as any).seedTenantAdmin(
        baseTenant,
        baseParams,
      );

      expect(mockTx.findOneBy).not.toHaveBeenCalledWith(
        Member,
        expect.anything(),
      );
      expect(otp).toBeNull();
    });
  });

  describe('provision — reserved subdomain', () => {
    it('rejects a reserved subdomain before touching the database', async () => {
      await expect(
        service.provision({ ...baseParams, subdomain: 'admin' }),
      ).rejects.toThrow('reserved subdomain');
      expect(mockTenantRepo.findOneBy).not.toHaveBeenCalled();
    });
  });

  describe('ensurePendingTenant', () => {
    it('rejects a reserved subdomain before touching the database', async () => {
      await expect(
        service.ensurePendingTenant('admin', 'Test Church'),
      ).rejects.toThrow('reserved subdomain');
      expect(mockTenantRepo.findOneBy).not.toHaveBeenCalled();
    });

    it('rejects a generic/abuse-prone subdomain by default', async () => {
      await expect(
        service.ensurePendingTenant('demo', 'Test Church'),
      ).rejects.toThrow("isn't available as a subdomain");
      expect(mockTenantRepo.findOneBy).not.toHaveBeenCalled();
    });

    it('allows a generic/abuse-prone subdomain when a trusted caller opts in', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(null);
      mockTenantRepo.create.mockImplementation((v) => v);
      mockTenantRepo.save.mockImplementation((v) => v);

      await expect(
        service.ensurePendingTenant('demo', 'Test Church', undefined, true),
      ).resolves.toBeDefined();
    });

    it('never allows a routing-reserved subdomain, even with the bypass flag set', async () => {
      await expect(
        service.ensurePendingTenant('admin', 'Test Church', undefined, true),
      ).rejects.toThrow('reserved subdomain');
      expect(mockTenantRepo.findOneBy).not.toHaveBeenCalled();
    });

    it('rejects when the subdomain is already in use by an active tenant', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        id: 'tenant-1',
        isActive: true,
      });

      await expect(
        service.ensurePendingTenant('test-church', 'Test Church'),
      ).rejects.toThrow('already in use');
      expect(mockTenantRepo.save).not.toHaveBeenCalled();
    });

    it('returns the existing row unchanged when one already exists but is not yet active (resuming a partial provision)', async () => {
      const existing = {
        id: 'tenant-1',
        subdomain: 'test-church',
        isActive: false,
        onboardingStatus: TenantOnboardingStatus.PROVISIONING,
      };
      mockTenantRepo.findOneBy.mockResolvedValue(existing);

      const result = await service.ensurePendingTenant(
        'test-church',
        'Test Church',
      );

      expect(result).toBe(existing);
      expect(mockTenantRepo.save).not.toHaveBeenCalled();
    });

    it('creates a new PENDING tenant row when none exists', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(null);

      const result = await service.ensurePendingTenant(
        'Test-Church',
        'Test Church',
        'parent-1',
      );

      expect(mockTenantRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          subdomain: 'test-church',
          isActive: false,
          onboardingStatus: TenantOnboardingStatus.PENDING,
          parentTenantId: 'parent-1',
        }),
      );
      expect(result.subdomain).toBe('test-church');
    });
  });

  describe('findMigratableTenants', () => {
    it('includes suspended churches, so they never fall behind on migrations', async () => {
      mockTenantRepo.find.mockResolvedValue([]);
      await service.findMigratableTenants();
      expect(mockTenantRepo.find).toHaveBeenCalledWith({
        select: { subdomain: true, schemaName: true },
        where: { onboardingStatus: TenantOnboardingStatus.ACTIVE },
        order: { createdAt: 'ASC' },
      });
    });
  });

  describe('lastEventAt', () => {
    it('returns the latest time an event happened, by tenant', async () => {
      const at = new Date('2026-11-30T10:00:00Z');
      mockEventRepo.findOne.mockResolvedValueOnce({ id: 'e1', createdAt: at });
      await expect(
        service.lastEventAt('tenant-1', 'AWAITING_APPROVAL'),
      ).resolves.toBe(at);
      expect(mockEventRepo.findOne).toHaveBeenCalledWith({
        where: { tenant: { id: 'tenant-1' }, event: 'AWAITING_APPROVAL' },
        order: { createdAt: 'DESC' },
        select: { id: true, createdAt: true },
      });
    });

    it('is null when it never happened', async () => {
      mockEventRepo.findOne.mockResolvedValueOnce(null);
      await expect(
        service.lastEventAt('tenant-1', 'AWAITING_APPROVAL'),
      ).resolves.toBeNull();
    });
  });

  describe('recordEvent', () => {
    it('saves a TenantOnboardingEvent row with the given event/actor/metadata', async () => {
      await service.recordEvent(
        'tenant-1',
        'PROVISIONING_COMPLETED',
        TenantOnboardingActorType.SYSTEM,
        { actorId: 'admin-1', metadata: { note: 'done' } },
      );

      expect(mockEventRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          tenant: { id: 'tenant-1' },
          event: 'PROVISIONING_COMPLETED',
          actorType: TenantOnboardingActorType.SYSTEM,
          actorId: 'admin-1',
          metadata: { note: 'done' },
        }),
      );
    });

    it('defaults actorId/metadata to null when not provided', async () => {
      await service.recordEvent(
        'tenant-1',
        'SIGNUP_INITIATED',
        TenantOnboardingActorType.SELF_SERVE,
      );

      expect(mockEventRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: null, metadata: null }),
      );
    });
  });

  describe('enqueueProvisioning', () => {
    it('adds a job to the provisioning queue with the given payload', async () => {
      const jobData = {
        tenantId: 'tenant-1',
        subdomain: 'test-church',
        churchName: 'Test Church',
        adminFirstname: 'Ada',
        adminLastname: 'Min',
        adminEmail: 'admin@test-church.org',
        actorType: TenantOnboardingActorType.SELF_SERVE,
      };

      await service.enqueueProvisioning(jobData);

      expect(mockProvisioningQueue.add).toHaveBeenCalledWith(
        TENANT_PROVISIONING_JOB,
        jobData,
      );
    });
  });

  describe('holdForApproval', () => {
    const pendingParams = {
      adminFirstname: 'Ada',
      adminLastname: 'Min',
      adminEmail: 'admin@test-church.org',
      planId: 'free',
    };

    it('sets the tenant AWAITING_APPROVAL and persists the pending signup params', async () => {
      await service.holdForApproval(baseTenant, pendingParams);

      expect(mockTenantRepo.update).toHaveBeenCalledWith('tenant-1', {
        onboardingStatus: TenantOnboardingStatus.AWAITING_APPROVAL,
        pendingSignupParams: pendingParams,
      });
    });

    it('records an AWAITING_APPROVAL event attributed to SELF_SERVE', async () => {
      await service.holdForApproval(baseTenant, pendingParams);

      expect(mockEventRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'AWAITING_APPROVAL',
          actorType: TenantOnboardingActorType.SELF_SERVE,
        }),
      );
    });

    it('emails only platform admins with TENANTS_WRITE, not every active admin', async () => {
      mockPlatformAdminRepo.find.mockResolvedValue([
        {
          email: 'can-write@example.com',
          isActive: true,
          platformAdminRole: {
            permissions: [PlatformAdminPermission.TENANTS_WRITE],
          },
        },
        {
          email: 'read-only@example.com',
          isActive: true,
          platformAdminRole: {
            permissions: [PlatformAdminPermission.TENANTS_READ],
          },
        },
      ]);

      await service.holdForApproval(baseTenant, pendingParams);
      // notifyPlatformAdminsOfPendingApproval fires the query fire-and-forget
      await new Promise(process.nextTick);

      expect(mockUtilityService.sendEmailWithTemplate).toHaveBeenCalledTimes(1);
      expect(mockUtilityService.sendEmailWithTemplate).toHaveBeenCalledWith(
        'can-write@example.com',
        expect.stringContaining(baseTenant.name),
        'tenant-approval-needed',
        expect.objectContaining({
          church_name: baseTenant.name,
          subdomain: baseTenant.subdomain,
          admin_name: 'Ada Min',
          admin_email: pendingParams.adminEmail,
          review_url: 'https://platform.example.com/tenants',
        }),
      );
    });

    it('does not throw when the admin-notification query itself fails', async () => {
      mockPlatformAdminRepo.find.mockRejectedValue(new Error('db down'));

      await expect(
        service.holdForApproval(baseTenant, pendingParams),
      ).resolves.not.toThrow();
    });
  });

  describe('Discover page words', () => {
    it('refuses them as an address even for platform staff', async () => {
      await expect(
        service.ensurePendingTenant('map', 'Map Church', undefined, true),
      ).rejects.toThrow('reserved');
    });
  });

  describe('checkSubdomain', () => {
    it.each([
      ['Bad_Name!', 'INVALID'],
      ['-grace', 'INVALID'],
      ['admin', 'RESERVED'],
      ['events', 'RESERVED'],
      ['featured', 'RESERVED'],
      ['ngo', 'RESERVED'],
      ['grp', 'RESERVED'],
    ])('rejects %s as %s', async (subdomain, reason) => {
      await expect(service.checkSubdomain(subdomain)).resolves.toEqual({
        available: false,
        reason,
      });
    });

    it("checks an NGO's or community's address with its prefix", async () => {
      mockTenantRepo.findOne.mockResolvedValue(null);
      await expect(
        service.checkSubdomain('ngo-hopecare', {
          orgType: OrganisationTypeEnum.MINISTRY,
        }),
      ).resolves.toEqual({ available: true });
      await expect(
        service.checkSubdomain('hopecare', {
          orgType: OrganisationTypeEnum.MINISTRY,
        }),
      ).resolves.toEqual({ available: false, reason: 'INVALID' });
      await expect(
        service.checkSubdomain('grp-circle', {
          orgType: OrganisationTypeEnum.CHURCH,
        }),
      ).resolves.toEqual({ available: false, reason: 'INVALID' });
    });

    it('keeps hyphens for branch addresses, which only the Network page asks for', async () => {
      mockTenantRepo.findOne.mockResolvedValue(null);
      await expect(service.checkSubdomain('grace-ikeja')).resolves.toEqual({
        available: false,
        reason: 'INVALID',
      });
      await expect(
        service.checkSubdomain('grace-ikeja', { allowHyphen: true }),
      ).resolves.toEqual({ available: true });
    });

    it('reports a free address as available', async () => {
      mockTenantRepo.findOne.mockResolvedValue(null);
      await expect(service.checkSubdomain('grace')).resolves.toEqual({
        available: true,
      });
    });

    it('reports an active or approved account as taken', async () => {
      mockTenantRepo.findOne.mockResolvedValue({
        isActive: false,
        onboardingStatus: TenantOnboardingStatus.AWAITING_APPROVAL,
      });
      await expect(service.checkSubdomain('grace')).resolves.toEqual({
        available: false,
        reason: 'TAKEN',
      });
    });

    it("doesn't let an unconfirmed request hold an address", async () => {
      mockTenantRepo.findOne.mockResolvedValue({
        isActive: false,
        onboardingStatus: TenantOnboardingStatus.AWAITING_CONFIRMATION,
      });
      await expect(service.checkSubdomain('grace')).resolves.toEqual({
        available: true,
      });
    });
  });
});
