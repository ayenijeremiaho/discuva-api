import { LiveAlertService } from './live-alert.service';
import { NotificationDispatchService } from '../../utility/service/notification-dispatch.service';
import { mockAdminAccess } from '../../admin/testing/admin-access.mock';
import { AdminAccessService } from '../../admin/service/admin-access.service';
import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import { AuditLogService } from '../../utility/service/audit-log.service';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { TransactionHost } from '@nestjs-cls/transactional';
import {
  ServiceSessionService,
  SessionAnchor,
} from './service-session.service';
import { ServiceProgrammeService } from './service-programme.service';
import { ServiceSession } from '../entity/service-session.entity';
import { ServiceSessionSlot } from '../entity/service-session-slot.entity';
import { ServiceProgrammeSlot } from '../entity/service-programme-slot.entity';
import { ServicePauseEntry } from '../entity/service-pause-entry.entity';
import { ServiceActionEntry } from '../entity/service-action-entry.entity';
import { ServiceSessionAccessGrant } from '../entity/service-session-access-grant.entity';
import { WorkerProfile } from '../../member/entity/worker-profile.entity';
import { Member } from '../../member/entity/member.entity';
import { Admin } from '../../admin/entity/admin.entity';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { ServiceSessionStatusEnum } from '../enum/service-session-status.enum';
import { ServiceSessionSlotStatusEnum } from '../enum/service-session-slot-status.enum';
import { ServicePauseReasonEnum } from '../enum/service-pause-reason.enum';
import { ServiceProgrammeStatusEnum } from '../enum/service-programme-status.enum';
import { ServiceSlotTypeEnum } from '../enum/service-slot-type.enum';
import { ServiceActionRoleEnum } from '../enum/service-action-role.enum';
import { DepartmentCapability } from '../../department/enums/department-capability.enum';
import { DepartmentAccessService } from '../../department/service/department-access.service';
import { CacheService } from '../../utility/service/cache.service';
import { EmailQueueService } from '../../utility/service/email-queue.service';
import { PdfService } from '../../utility/service/pdf.service';
import { UtilityService } from '../../utility/service/utility.service';
import { ChurchTimezoneService } from '../../utility/service/church-timezone.service';

const mockCacheService = {
  get: jest.fn().mockResolvedValue(undefined),
  set: jest.fn().mockResolvedValue(undefined),
  del: jest.fn().mockResolvedValue(1),
  incr: jest.fn().mockResolvedValue(1),
  key: jest.fn().mockReturnValue('cache-key'),
  getOrSet: jest
    .fn()
    .mockImplementation((_key: string, fn: () => Promise<unknown>) => fn()),
  flushNamespace: jest.fn().mockResolvedValue(undefined),
};

const mockAuditLog = { log: jest.fn() };

const mockTenantRepo = {
  findOne: jest.fn().mockResolvedValue({ id: 'tenant-1', subdomain: 'grace' }),
};

const mockConfigService = {
  get: jest.fn((_key: string, defaultValue?: unknown) => defaultValue),
};

const mockProgrammeSvc = {
  assertProgrammeIsDraft: jest.fn(),
  setProgrammeStatus: jest.fn(),
  upsertTemplateFromProgramme: jest.fn(),
  findStartableDraftProgrammesForEvent: jest.fn(),
};

const mockSessionRepo = {
  create: jest.fn(),
  save: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn(),
  update: jest.fn(),
  createQueryBuilder: jest.fn(),
};

const mockSessionSlotRepo = {
  create: jest.fn(),
  save: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn(),
  count: jest.fn(),
  update: jest.fn(),
  createQueryBuilder: jest.fn(),
};

const mockPauseEntryRepo = {
  create: jest.fn(),
  save: jest.fn(),
  createQueryBuilder: jest.fn(),
};

const mockActionEntryRepo = {
  create: jest.fn(),
  save: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn(),
};

const mockAccessGrantRepo = {
  create: jest.fn(),
  save: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn(),
  update: jest.fn(),
};

const mockWorkerProfileRepo = {
  findOne: jest.fn(),
  createQueryBuilder: jest.fn(),
};

const mockDepartmentAccessService = {
  findDepartmentIdsForMember: jest.fn().mockResolvedValue([]),
  hasCapability: jest.fn(),
  assertHasCapability: jest.fn(),
};

const mockEmailQueueService = {
  queueEmailWithTemplate: jest.fn().mockResolvedValue('job-1'),
  queueEmailWithTemplateAndAttachments: jest.fn().mockResolvedValue('job-2'),
};

const mockPdfService = {
  generateSessionReport: jest.fn().mockResolvedValue(Buffer.from('pdf')),
  generateFullEventReport: jest.fn().mockResolvedValue(Buffer.from('pdf')),
};

const mockMemberRepo = {
  findOne: jest.fn(),
};

const mockAdminRepo = {
  findOne: jest.fn(),
};

const qbMock = {
  update: jest.fn().mockReturnThis(),
  set: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  execute: jest.fn().mockResolvedValue(undefined),
};

const mockManager = {
  create: jest.fn((_entity: unknown, data: unknown) => data),
  save: jest.fn((_entity: unknown, data: unknown) => Promise.resolve(data)),
  update: jest.fn().mockResolvedValue(undefined),
  delete: jest.fn().mockResolvedValue(undefined),
  createQueryBuilder: jest.fn().mockReturnValue(qbMock),
};

const mockTxHost = { tx: mockManager };

const validAdmin = {
  isActive: true,
  adminRole: { permissions: [AdminPermission.SERVICE_PROGRAMME_WRITE] },
};

const mockMember = { id: 'member-1', firstname: 'Ada' };

const mockLiveAlerts = {
  afterChange: jest.fn().mockResolvedValue(undefined),
  cancel: jest.fn().mockResolvedValue(undefined),
  frontDesk: jest.fn().mockResolvedValue(['fd-1']),
};
const mockDispatch = { notifyMember: jest.fn().mockResolvedValue(undefined) };

const draftProgramme = {
  id: 'prog-1',
  status: ServiceProgrammeStatusEnum.DRAFT,
  saveAsTemplate: false,
  serviceSlot: { name: 'First Service', startTime: new Date(), event: null },
  slots: [
    {
      id: 'ps-0',
      position: 0,
      type: ServiceSlotTypeEnum.SPEAKER,
      allocatedMinutes: 30,
    },
    {
      id: 'ps-1',
      position: 1,
      type: ServiceSlotTypeEnum.BREAK,
      allocatedMinutes: 10,
    },
  ],
};

const liveAnchor: SessionAnchor = {
  currentSlotPosition: 0,
  slotStartedAt: Date.now() - 60_000,
  slotBaseSeconds: 0,
  status: ServiceSessionStatusEnum.LIVE,
  isPaused: false,
  pausedAt: null,
};

const pausedAnchor: SessionAnchor = {
  ...liveAnchor,
  isPaused: true,
  pausedAt: Date.now() - 30_000,
};

const mockSession = {
  id: 'sess-1',
  sessionCode: 'SVC-ABC123',
  status: ServiceSessionStatusEnum.LIVE,
  programme: draftProgramme,
};

describe('ServiceSessionService', () => {
  let service: ServiceSessionService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockManager.create
      .mockReset()
      .mockImplementation((_e: unknown, data: unknown) => data);
    mockManager.save
      .mockReset()
      .mockImplementation((_e: unknown, data: unknown) =>
        Promise.resolve(data),
      );
    mockManager.update.mockReset().mockResolvedValue(undefined);
    mockManager.createQueryBuilder.mockReset().mockReturnValue(qbMock);
    mockPauseEntryRepo.createQueryBuilder.mockReturnValue(qbMock);
    mockSessionSlotRepo.createQueryBuilder.mockReturnValue(qbMock);
    mockWorkerProfileRepo.createQueryBuilder.mockReturnValue({
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    });
    mockActionEntryRepo.create.mockReturnValue({});
    mockActionEntryRepo.save.mockResolvedValue({});
    mockMemberRepo.findOne.mockResolvedValue(mockMember);
    mockAdminRepo.findOne.mockResolvedValue(null);
    // Safe default so a test that grants FRONT_DESK_OPERATIONS access
    // (via mockResolvedValue) can't leak into a later test — jest.fn()
    // mock implementations survive clearAllMocks(), only .mock.calls/
    // .mock.instances get cleared, so this has to be reasserted every run.
    mockDepartmentAccessService.hasCapability.mockResolvedValue(false);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: AdminAccessService, useValue: mockAdminAccess },
        {
          provide: ChurchTimezoneService,
          useValue: {
            get: jest.fn().mockResolvedValue('Africa/Lagos'),
            fallback: 'Africa/Lagos',
          },
        },
        ServiceSessionService,
        { provide: TransactionHost, useValue: mockTxHost },
        { provide: CacheService, useValue: mockCacheService },
        { provide: ServiceProgrammeService, useValue: mockProgrammeSvc },
        { provide: EmailQueueService, useValue: mockEmailQueueService },
        { provide: PdfService, useValue: mockPdfService },
        {
          provide: getRepositoryToken(ServiceSession),
          useValue: mockSessionRepo,
        },
        {
          provide: getRepositoryToken(ServiceSessionSlot),
          useValue: mockSessionSlotRepo,
        },
        {
          provide: getRepositoryToken(ServicePauseEntry),
          useValue: mockPauseEntryRepo,
        },
        {
          provide: getRepositoryToken(ServiceActionEntry),
          useValue: mockActionEntryRepo,
        },
        {
          provide: getRepositoryToken(ServiceSessionAccessGrant),
          useValue: mockAccessGrantRepo,
        },
        {
          provide: getRepositoryToken(WorkerProfile),
          useValue: mockWorkerProfileRepo,
        },
        { provide: getRepositoryToken(Member), useValue: mockMemberRepo },
        { provide: getRepositoryToken(Admin), useValue: mockAdminRepo },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: getRepositoryToken(Tenant), useValue: mockTenantRepo },
        {
          provide: ClsService,
          useValue: {
            get: jest.fn((k: string) =>
              k === 'tenantId' ? 'tenant-1' : undefined,
            ),
            isActive: () => true,
          },
        },
        { provide: AuditLogService, useValue: mockAuditLog },
        {
          provide: DepartmentAccessService,
          useValue: mockDepartmentAccessService,
        },
        { provide: LiveAlertService, useValue: mockLiveAlerts },
        { provide: NotificationDispatchService, useValue: mockDispatch },
      ],
    }).compile();

    service = module.get<ServiceSessionService>(ServiceSessionService);
  });

  // ── assertCanControlSession ───────────────────────────────────────────────

  describe('access control', () => {
    it('throws ForbiddenException when caller is not an admin at all', async () => {
      mockWorkerProfileRepo.findOne.mockResolvedValue(null);
      mockAdminRepo.findOne.mockResolvedValue(null);
      await expect(service.advance('SVC-ABC123', 'member-x')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('throws ForbiddenException when admin lacks SERVICE_PROGRAMME_WRITE permission', async () => {
      mockAdminRepo.findOne.mockResolvedValue({
        isActive: true,
        adminRole: { permissions: [AdminPermission.SERVICE_PROGRAMME_READ] },
      });
      await expect(service.advance('SVC-ABC123', 'admin-1')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('throws ForbiddenException for a worker without the FRONT_DESK_OPERATIONS capability', async () => {
      mockAdminRepo.findOne.mockResolvedValue(null);
      mockDepartmentAccessService.hasCapability.mockResolvedValue(false);
      await expect(service.advance('SVC-ABC123', 'member-1')).rejects.toThrow(
        ForbiddenException,
      );
    });

    // Both groups are already individually attributable via their own
    // authenticated memberId — this is the same authenticated control path
    // SERVICE_PROGRAMME_WRITE admins use, just with a different capability
    // check, not a new/separate mechanism. Anyone without either stays on
    // the public Programme Manager link + PIN.
    it('allows access when caller is a Front Desk Operations worker, even without any admin permission', async () => {
      mockAdminRepo.findOne.mockResolvedValue(null);
      mockDepartmentAccessService.hasCapability.mockResolvedValue(true);
      mockCacheService.get.mockResolvedValue(liveAnchor);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockSessionSlotRepo.count.mockResolvedValue(2);
      mockSessionSlotRepo.update.mockResolvedValue(undefined);

      await expect(
        service.advance('SVC-ABC123', 'member-1'),
      ).resolves.toBeDefined();
      expect(mockDepartmentAccessService.hasCapability).toHaveBeenCalledWith(
        'member-1',
        DepartmentCapability.FRONT_DESK_OPERATIONS,
      );
    });

    it('allows access when caller is an admin with SERVICE_PROGRAMME_WRITE permission', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get.mockResolvedValue(liveAnchor);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockSessionSlotRepo.count.mockResolvedValue(2);
      mockSessionSlotRepo.update.mockResolvedValue(undefined);

      await expect(
        service.advance('SVC-ABC123', 'admin-1'),
      ).resolves.not.toThrow();
    });
  });

  // ── start ─────────────────────────────────────────────────────────────────

  describe('start', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockProgrammeSvc.assertProgrammeIsDraft.mockResolvedValue(draftProgramme);
      mockProgrammeSvc.setProgrammeStatus.mockResolvedValue(undefined);
    });

    it('creates session and writes Redis anchor', async () => {
      const savedSession = { ...mockSession };
      mockManager.create.mockImplementation((_e: unknown, data: unknown) =>
        mockSessionRepo.create(data),
      );
      mockManager.save.mockImplementation((_e: unknown, data: unknown) =>
        mockSessionRepo.save(data),
      );
      mockSessionRepo.create.mockReturnValue(savedSession);
      mockSessionRepo.save.mockResolvedValue(savedSession);
      mockSessionSlotRepo.create.mockReturnValue({});
      mockSessionSlotRepo.save.mockResolvedValue([]);

      await service.start('prog-1', 'member-1');
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        expect.objectContaining({
          currentSlotPosition: 0,
          slotBaseSeconds: 0,
          isPaused: false,
          status: ServiceSessionStatusEnum.LIVE,
        }),
        expect.any(Number),
      );
      expect(mockProgrammeSvc.setProgrammeStatus).toHaveBeenCalledWith(
        'prog-1',
        ServiceProgrammeStatusEnum.LIVE,
      );
    });

    // Regression test: assertProgrammeIsDraft has no row lock, so two
    // concurrent starts for the same programme can both pass it. The DB's
    // service_sessions_programme_id_key unique constraint is the real
    // backstop — the loser must get the same friendly ConflictException as
    // the "still live" pre-check, not a raw 23505 driver error.
    it('converts a concurrent-start unique-violation into a friendly ConflictException', async () => {
      mockManager.create.mockImplementation((_e: unknown, data: unknown) =>
        mockSessionRepo.create(data),
      );
      const dupError = Object.assign(
        new QueryFailedError('insert', [], new Error('duplicate key')),
        { driverError: { code: '23505' } },
      );
      mockManager.save.mockRejectedValue(dupError);

      await expect(service.start('prog-1', 'member-1')).rejects.toThrow(
        ConflictException,
      );
    });

    it('throws BadRequestException when programme has no slots', async () => {
      mockProgrammeSvc.assertProgrammeIsDraft.mockResolvedValue({
        ...draftProgramme,
        slots: [],
      });
      await expect(service.start('prog-1', 'member-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('also generates and stores a share token', async () => {
      mockManager.create.mockImplementation((_e: unknown, data: unknown) =>
        mockSessionRepo.create(data),
      );
      mockManager.save.mockImplementation((_e: unknown, data: unknown) =>
        mockSessionRepo.save(data),
      );
      mockSessionRepo.create.mockReturnValue(mockSession);
      mockSessionRepo.save.mockResolvedValue(mockSession);
      mockSessionSlotRepo.create.mockReturnValue({});
      mockSessionSlotRepo.save.mockResolvedValue([]);

      await service.start('prog-1', 'member-1');
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        expect.any(String),
        expect.any(Number),
      );
    });

    it('skips the permission check and logs with an "Auto-started" label when memberId is null (system-triggered)', async () => {
      mockManager.create.mockImplementation((_e: unknown, data: unknown) =>
        mockSessionRepo.create(data),
      );
      mockManager.save.mockImplementation((_e: unknown, data: unknown) =>
        mockSessionRepo.save(data),
      );
      mockSessionRepo.create.mockReturnValue(mockSession);
      mockSessionRepo.save.mockResolvedValue(mockSession);
      mockSessionSlotRepo.create.mockReturnValue({});
      mockSessionSlotRepo.save.mockResolvedValue([]);
      mockActionEntryRepo.create.mockReturnValue({});
      mockActionEntryRepo.save.mockResolvedValue({});

      const session = await service.start('prog-1', null);

      expect(session).toEqual(mockSession);
      expect(mockAdminRepo.findOne).not.toHaveBeenCalled();
      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          performedByMember: null,
          actorLabel: 'Auto-started',
        }),
      );
    });
  });

  // ── startEvent ────────────────────────────────────────────────────────────

  describe('startEvent', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockProgrammeSvc.setProgrammeStatus.mockResolvedValue(undefined);
      mockManager.create.mockImplementation((_e: unknown, data: unknown) =>
        mockSessionRepo.create(data),
      );
      mockManager.save.mockImplementation((_e: unknown, data: unknown) =>
        mockSessionRepo.save(data),
      );
      mockSessionRepo.create.mockReturnValue(mockSession);
      mockSessionRepo.save.mockResolvedValue(mockSession);
      mockSessionSlotRepo.create.mockReturnValue({});
      mockSessionSlotRepo.save.mockResolvedValue([]);
    });

    it('starts only the earliest startable draft programme under the event', async () => {
      mockSessionRepo.findOne.mockResolvedValue(null);
      mockProgrammeSvc.findStartableDraftProgrammesForEvent.mockResolvedValue([
        { ...draftProgramme, id: 'prog-1' },
        { ...draftProgramme, id: 'prog-2' },
      ]);
      mockProgrammeSvc.assertProgrammeIsDraft.mockResolvedValue({
        ...draftProgramme,
        id: 'prog-1',
      });

      const session = await service.startEvent('event-1', 'member-1');

      expect(session).toEqual(mockSession);
      expect(
        mockProgrammeSvc.findStartableDraftProgrammesForEvent,
      ).toHaveBeenCalledWith('event-1');
      expect(mockProgrammeSvc.setProgrammeStatus).toHaveBeenCalledTimes(1);
      expect(mockProgrammeSvc.setProgrammeStatus).toHaveBeenCalledWith(
        'prog-1',
        ServiceProgrammeStatusEnum.LIVE,
      );
    });

    // Regression coverage for the auto-start bug: when a caller (only
    // ProgrammeAutoStartScheduler does this) already knows exactly which
    // programme is due, startEvent must start that one directly rather than
    // falling back to "earliest DRAFT for the whole event" — an untouched,
    // not-yet-due (or not auto-start-eligible at all) earlier sibling slot
    // must never be picked over it.
    it('starts the given programmeId directly when provided, without querying findStartableDraftProgrammesForEvent', async () => {
      mockSessionRepo.findOne.mockResolvedValue(null);
      mockProgrammeSvc.assertProgrammeIsDraft.mockResolvedValue({
        ...draftProgramme,
        id: 'prog-later',
      });

      const session = await service.startEvent('event-1', null, 'prog-later');

      expect(session).toEqual(mockSession);
      expect(
        mockProgrammeSvc.findStartableDraftProgrammesForEvent,
      ).not.toHaveBeenCalled();
      expect(mockProgrammeSvc.assertProgrammeIsDraft).toHaveBeenCalledWith(
        'prog-later',
      );
      expect(mockProgrammeSvc.setProgrammeStatus).toHaveBeenCalledWith(
        'prog-later',
        ServiceProgrammeStatusEnum.LIVE,
      );
    });

    it('throws ConflictException when a session for this event is already live', async () => {
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      await expect(service.startEvent('event-1', 'member-1')).rejects.toThrow(
        ConflictException,
      );
      expect(
        mockProgrammeSvc.findStartableDraftProgrammesForEvent,
      ).not.toHaveBeenCalled();
    });

    it('skips the permission check when memberId is null (scheduler-triggered auto-start)', async () => {
      mockSessionRepo.findOne.mockResolvedValue(null);
      mockProgrammeSvc.findStartableDraftProgrammesForEvent.mockResolvedValue([
        { ...draftProgramme, id: 'prog-1' },
      ]);
      mockProgrammeSvc.assertProgrammeIsDraft.mockResolvedValue({
        ...draftProgramme,
        id: 'prog-1',
      });

      const session = await service.startEvent('event-1', null);

      expect(session).toEqual(mockSession);
      expect(mockAdminRepo.findOne).not.toHaveBeenCalled();
    });

    it('still guards against a concurrently-live session when auto-starting (memberId null)', async () => {
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      await expect(service.startEvent('event-1', null)).rejects.toThrow(
        ConflictException,
      );
      expect(mockAdminRepo.findOne).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when the event has no startable draft programmes', async () => {
      mockSessionRepo.findOne.mockResolvedValue(null);
      mockProgrammeSvc.findStartableDraftProgrammesForEvent.mockResolvedValue(
        [],
      );
      await expect(service.startEvent('event-1', 'member-1')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  // ── getShareLinks / verifyShareToken ─────────────────────────────────────

  describe('getShareLinks', () => {
    it('returns the sessionCode and stored share token', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get
        .mockResolvedValueOnce(liveAnchor)
        .mockResolvedValueOnce('token-abc');

      const result = await service.getShareLinks('SVC-ABC123', 'member-1');
      expect(result).toEqual({
        sessionCode: 'SVC-ABC123',
        shareToken: 'token-abc',
        presentationUrl: null,
        audienceUrl: null,
      });
    });

    it("adds the church's presentation and audience links on the admin app", async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get
        .mockResolvedValueOnce(liveAnchor)
        .mockResolvedValueOnce('token-abc');
      mockConfigService.get.mockImplementation((key: string, d?: unknown) =>
        key === 'ADMIN_LOGIN_URL' ? 'https://admin.example.com/login' : d,
      );

      const result = await service.getShareLinks('SVC-ABC123', 'member-1');
      expect(result.presentationUrl).toBe(
        'https://admin.example.com/live/SVC-ABC123/presentation?t=grace',
      );
      expect(result.audienceUrl).toBe(
        'https://admin.example.com/live/SVC-ABC123/audience?t=grace',
      );
      mockConfigService.get.mockImplementation(
        (_key: string, d?: unknown) => d,
      );
    });

    it('throws NotFoundException when the session itself is not live', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get.mockResolvedValueOnce(undefined);

      await expect(
        service.getShareLinks('SVC-ABC123', 'member-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('self-heals by generating and storing a new token when the session is live but no token was ever written', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get
        .mockResolvedValueOnce(liveAnchor)
        .mockResolvedValueOnce(undefined);

      const result = await service.getShareLinks('SVC-ABC123', 'member-1');
      expect(result.sessionCode).toBe('SVC-ABC123');
      expect(result.shareToken).toEqual(expect.any(String));
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        result.shareToken,
        expect.any(Number),
      );
    });
  });

  describe('rotateShareToken', () => {
    it('generates and stores a new token, and logs the action', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);

      const result = await service.rotateShareToken('SVC-ABC123', 'member-1');
      expect(result.sessionCode).toBe('SVC-ABC123');
      expect(result.shareToken).toEqual(expect.any(String));
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        result.shareToken,
        expect.any(Number),
      );
      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'SHARE_TOKEN_ROTATED' }),
      );
    });

    it('throws NotFoundException when the session does not exist', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockSessionRepo.findOne.mockResolvedValue(null);

      await expect(
        service.rotateShareToken('SVC-ABC123', 'member-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects when the member cannot control the session', async () => {
      mockWorkerProfileRepo.findOne.mockResolvedValue(null);

      await expect(
        service.rotateShareToken('SVC-ABC123', 'member-1'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('getActiveSessions', () => {
    it('returns minimal info for every LIVE session, ordered by start time', async () => {
      mockSessionRepo.find.mockResolvedValue([
        {
          sessionCode: 'SVC-ABC123',
          startedAt: new Date('2026-08-02T09:00:00.000Z'),
          programme: {
            serviceSlot: {
              name: 'First Service',
              event: { name: 'Sunday Gathering' },
            },
          },
        },
      ]);

      const result = await service.getActiveSessions();
      expect(mockSessionRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: ServiceSessionStatusEnum.LIVE },
        }),
      );
      expect(result).toEqual([
        {
          sessionCode: 'SVC-ABC123',
          serviceSlotName: 'Sunday Gathering — First Service',
          startedAt: new Date('2026-08-02T09:00:00.000Z'),
        },
      ]);
    });

    it('returns an empty array when no session is live', async () => {
      mockSessionRepo.find.mockResolvedValue([]);
      const result = await service.getActiveSessions();
      expect(result).toEqual([]);
    });
  });

  describe('getActionLog', () => {
    it('returns the most recent entries, newest first', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockActionEntryRepo.find.mockResolvedValue([
        {
          createdAt: new Date('2026-08-02T09:05:00.000Z'),
          actorRole: ServiceActionRoleEnum.WORKER,
          action: 'ADVANCED',
          detail: 'position:1',
          performedByMember: { firstname: 'Ada', lastname: 'Obi' },
        },
      ]);

      const result = await service.getActionLog('SVC-ABC123', 'member-1');
      expect(mockActionEntryRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({ order: { createdAt: 'DESC' }, take: 10 }),
      );
      expect(result).toEqual([
        {
          createdAt: new Date('2026-08-02T09:05:00.000Z'),
          actorRole: ServiceActionRoleEnum.WORKER,
          actorName: 'Ada Obi',
          action: 'ADVANCED',
          detail: 'position:1',
        },
      ]);
    });

    it('rejects when the member cannot control the session', async () => {
      mockWorkerProfileRepo.findOne.mockResolvedValue(null);
      await expect(
        service.getActionLog('SVC-ABC123', 'member-1'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('getActionLogCsv', () => {
    it('builds a CSV with a header row and one row per action entry', async () => {
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockActionEntryRepo.find.mockResolvedValue([
        {
          createdAt: new Date('2026-08-02T09:00:00.000Z'),
          actorRole: ServiceActionRoleEnum.WORKER,
          action: 'SESSION_STARTED',
          detail: null,
          performedByMember: { firstname: 'Ada', lastname: 'Obi' },
        },
        {
          createdAt: new Date('2026-08-02T09:05:00.000Z'),
          actorRole: ServiceActionRoleEnum.PUBLIC_LINK,
          action: 'ADVANCED',
          detail: 'position:1',
          performedByMember: null,
        },
      ]);

      const csv = await service.getActionLogCsv('SVC-ABC123');
      const lines = csv.split('\n');
      expect(lines[0]).toBe('Timestamp,Actor Role,Actor,Action,Detail');
      expect(lines[1]).toContain('Ada Obi');
      expect(lines[1]).toContain('SESSION_STARTED');
      expect(lines[2]).toContain('PUBLIC_LINK');
      expect(lines[2]).toContain('position:1');
    });

    it('throws NotFoundException when the session does not exist', async () => {
      mockSessionRepo.findOne.mockResolvedValue(null);
      await expect(service.getActionLogCsv('SVC-ABC123')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('verifyShareToken', () => {
    it('resolves when the token matches', async () => {
      mockCacheService.get.mockResolvedValue('token-abc');
      await expect(
        service.verifyShareToken('SVC-ABC123', 'token-abc'),
      ).resolves.not.toThrow();
    });

    it('throws ForbiddenException when the token does not match', async () => {
      mockCacheService.get.mockResolvedValue('token-abc');
      await expect(
        service.verifyShareToken('SVC-ABC123', 'wrong-token'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException when no token is stored', async () => {
      mockCacheService.get.mockResolvedValue(undefined);
      await expect(
        service.verifyShareToken('SVC-ABC123', 'token-abc'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // ── access grants (named PM-link identity) ──────────────────────────────

  describe('generateAccessGrant', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockAccessGrantRepo.find.mockResolvedValue([]);
      mockAccessGrantRepo.create.mockImplementation((data) => data);
      mockAccessGrantRepo.save.mockImplementation((data) =>
        Promise.resolve({ id: 'grant-1', ...data }),
      );
    });

    it('creates a grant with a hashed 6-digit PIN and returns the plaintext PIN once', async () => {
      const result = await service.generateAccessGrant(
        'SVC-ABC123',
        'Ada Obi',
        'member-1',
      );

      expect(result).toEqual({
        id: 'grant-1',
        name: 'Ada Obi',
        pin: expect.stringMatching(/^\d{6}$/),
      });
      expect(mockAccessGrantRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Ada Obi',
          pinHash: expect.any(String),
        }),
      );
      expect(mockAccessGrantRepo.save.mock.calls[0][0].pinHash).not.toBe(
        result.pin,
      );
      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ACCESS_GRANT_CREATED' }),
      );
    });

    it('rejects when the caller cannot control the session', async () => {
      mockWorkerProfileRepo.findOne.mockResolvedValue(null);
      mockAdminRepo.findOne.mockResolvedValue(null);
      await expect(
        service.generateAccessGrant('SVC-ABC123', 'Ada', 'member-x'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects a duplicate active name (case/whitespace-insensitive) unless replaceExisting is set', async () => {
      mockAccessGrantRepo.find.mockResolvedValue([
        { id: 'grant-old', name: 'Ada Obi', revokedAt: null },
      ]);

      await expect(
        service.generateAccessGrant('SVC-ABC123', ' ada obi ', 'member-1'),
      ).rejects.toThrow(ConflictException);
      expect(mockAccessGrantRepo.save).not.toHaveBeenCalled();
    });

    it('allows a name matching only a revoked grant', async () => {
      mockAccessGrantRepo.find.mockResolvedValue([
        { id: 'grant-old', name: 'Ada Obi', revokedAt: new Date() },
      ]);

      const result = await service.generateAccessGrant(
        'SVC-ABC123',
        'Ada Obi',
        'member-1',
      );

      expect(result.name).toBe('Ada Obi');
    });

    it('revokes the existing active grant and creates a fresh one when replaceExisting is true', async () => {
      const existing = { id: 'grant-old', name: 'Ada Obi', revokedAt: null };
      mockAccessGrantRepo.find.mockResolvedValue([existing]);

      const result = await service.generateAccessGrant(
        'SVC-ABC123',
        'Ada Obi',
        'member-1',
        true,
      );

      expect(mockAccessGrantRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'grant-old',
          revokedAt: expect.any(Date),
        }),
      );
      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ACCESS_GRANT_REPLACED' }),
      );
      expect(result.name).toBe('Ada Obi');
      expect(result.pin).toMatch(/^\d{6}$/);
    });

    it('translates a DB-level unique-constraint race into ConflictException', async () => {
      mockAccessGrantRepo.save.mockRejectedValueOnce({ code: '23505' });

      await expect(
        service.generateAccessGrant('SVC-ABC123', 'Ada Obi', 'member-1'),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('listAccessGrants', () => {
    it('returns grants without exposing pinHash', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockAccessGrantRepo.find.mockResolvedValue([
        {
          id: 'grant-1',
          name: 'Ada Obi',
          pinHash: 'should-not-leak',
          createdAt: new Date('2026-08-02T09:00:00.000Z'),
          revokedAt: null,
          lastUsedAt: null,
        },
      ]);

      const result = await service.listAccessGrants('SVC-ABC123', 'member-1');

      expect(result).toEqual([
        {
          id: 'grant-1',
          name: 'Ada Obi',
          createdAt: new Date('2026-08-02T09:00:00.000Z'),
          revokedAt: null,
          lastUsedAt: null,
        },
      ]);
    });
  });

  describe('revokeAccessGrant', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
    });

    it('sets revokedAt on the grant', async () => {
      mockAccessGrantRepo.findOne.mockResolvedValue({
        id: 'grant-1',
        name: 'Ada Obi',
        revokedAt: null,
      });
      mockAccessGrantRepo.save.mockImplementation((g) => Promise.resolve(g));

      await service.revokeAccessGrant('SVC-ABC123', 'grant-1', 'member-1');

      expect(mockAccessGrantRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ revokedAt: expect.any(Date) }),
      );
      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ACCESS_GRANT_REVOKED' }),
      );
    });

    it('throws NotFoundException when the grant does not exist', async () => {
      mockAccessGrantRepo.findOne.mockResolvedValue(null);
      await expect(
        service.revokeAccessGrant('SVC-ABC123', 'grant-x', 'member-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('verifyAccessGrant', () => {
    beforeEach(() => {
      mockCacheService.get.mockResolvedValue(liveAnchor);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockAccessGrantRepo.save.mockImplementation((g) => Promise.resolve(g));
    });

    it('issues a grantToken for a matching, non-revoked name+PIN (case-insensitive name)', async () => {
      const pinHash = await UtilityService.hashValue('123456');
      mockAccessGrantRepo.find.mockResolvedValue([
        { id: 'grant-1', name: 'Ada Obi', pinHash, revokedAt: null },
      ]);

      const result = await service.verifyAccessGrant(
        'SVC-ABC123',
        'ada obi',
        '123456',
      );

      expect(result.name).toBe('Ada Obi');
      expect(typeof result.grantToken).toBe('string');
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        { grantId: 'grant-1', name: 'Ada Obi' },
        expect.any(Number),
      );
    });

    it('rejects an unknown name', async () => {
      mockAccessGrantRepo.find.mockResolvedValue([]);
      await expect(
        service.verifyAccessGrant('SVC-ABC123', 'Nobody', '123456'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects a revoked grant even with the correct PIN', async () => {
      const pinHash = await UtilityService.hashValue('123456');
      mockAccessGrantRepo.find.mockResolvedValue([
        { id: 'grant-1', name: 'Ada Obi', pinHash, revokedAt: new Date() },
      ]);

      await expect(
        service.verifyAccessGrant('SVC-ABC123', 'Ada Obi', '123456'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects the wrong PIN', async () => {
      const pinHash = await UtilityService.hashValue('123456');
      mockAccessGrantRepo.find.mockResolvedValue([
        { id: 'grant-1', name: 'Ada Obi', pinHash, revokedAt: null },
      ]);

      await expect(
        service.verifyAccessGrant('SVC-ABC123', 'Ada Obi', '000000'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('resolveGrantToken', () => {
    it('returns the grant identity for a cached, non-revoked token', async () => {
      mockCacheService.get.mockResolvedValue({
        grantId: 'grant-1',
        name: 'Ada Obi',
      });
      mockAccessGrantRepo.findOne.mockResolvedValue({
        id: 'grant-1',
        name: 'Ada Obi',
        revokedAt: null,
      });

      const result = await service.resolveGrantToken('SVC-ABC123', 'token-xyz');

      expect(result).toEqual({ grantId: 'grant-1', name: 'Ada Obi' });
    });

    it('rejects when no grantToken is provided', async () => {
      await expect(
        service.resolveGrantToken('SVC-ABC123', undefined),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects when the token is not (or no longer) cached', async () => {
      mockCacheService.get.mockResolvedValue(undefined);
      await expect(
        service.resolveGrantToken('SVC-ABC123', 'token-xyz'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects when the underlying grant has been revoked', async () => {
      mockCacheService.get.mockResolvedValue({
        grantId: 'grant-1',
        name: 'Ada Obi',
      });
      mockAccessGrantRepo.findOne.mockResolvedValue({
        id: 'grant-1',
        name: 'Ada Obi',
        revokedAt: new Date(),
      });

      await expect(
        service.resolveGrantToken('SVC-ABC123', 'token-xyz'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // ── advance ───────────────────────────────────────────────────────────────

  describe('getState', () => {
    // A small in-memory Redis so the cache tests exercise real keys and versions.
    const useRealisticCache = () => {
      const store = new Map<string, unknown>();
      store.set('session:SVC-ABC123:anchor', liveAnchor);
      mockCacheService.key.mockImplementation(
        (ns: string, id: string, suffix?: string) =>
          [ns, id, suffix].filter(Boolean).join(':'),
      );
      mockCacheService.get.mockImplementation(async (k: string) =>
        store.get(k),
      );
      mockCacheService.set.mockImplementation(async (k: string, v: unknown) => {
        store.set(k, JSON.parse(JSON.stringify(v)));
      });
      mockCacheService.del.mockImplementation(async (k: string) => {
        store.delete(k);
        return 1;
      });
      mockCacheService.incr.mockImplementation(async (k: string) => {
        const n = ((store.get(k) as number) ?? 0) + 1;
        store.set(k, n);
        return n;
      });
      return store;
    };
    afterEach(() => restoreCache());
    const restoreCache = () => {
      mockCacheService.key.mockReturnValue('cache-key');
      mockCacheService.get.mockResolvedValue(undefined);
      mockCacheService.set.mockResolvedValue(undefined);
      mockCacheService.del.mockResolvedValue(1);
      mockCacheService.incr.mockResolvedValue(1);
    };

    it('serves the running order from cache while nothing has changed', async () => {
      useRealisticCache();
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      await service.getState('SVC-ABC123');
      await service.getState('SVC-ABC123');
      await service.getState('SVC-ABC123');
      expect(mockSessionRepo.findOne).toHaveBeenCalledTimes(1);
    });

    it('rebuilds after any change, so every view gets the new order', async () => {
      useRealisticCache();
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockMemberRepo.findOne.mockResolvedValue(mockMember);
      await service.getState('SVC-ABC123');
      await service.adjustTime('SVC-ABC123', 60, 'member-1');
      // The live-alert refresh after the change rebuilds once in the background, like any screen would.
      await new Promise((resolve) => setImmediate(resolve));
      mockSessionRepo.findOne.mockClear();
      await service.getState('SVC-ABC123');
      expect(mockSessionRepo.findOne).toHaveBeenCalledTimes(0);
    });

    it('never lets a poll that read before a change put the old order back', async () => {
      const store = useRealisticCache();
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockMemberRepo.findOne.mockResolvedValue(mockMember);
      // The poll reads version 0, then the change lands while it is still querying.
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      mockSessionRepo.findOne.mockImplementationOnce(async () => {
        await gate;
        return mockSession;
      });
      const slowPoll = service.getState('SVC-ABC123');
      await new Promise((r) => setImmediate(r));
      await service.adjustTime('SVC-ABC123', 60, 'member-1');
      release();
      await slowPoll;
      expect(
        (store.get('session:SVC-ABC123:state') as { version: number }).version,
      ).toBe(0);
      // Bumped once during the change and again once it commits.
      expect(store.get('session:SVC-ABC123:state-version')).toBe(2);

      mockSessionRepo.findOne.mockClear();
      await service.getState('SVC-ABC123');
      expect(mockSessionRepo.findOne).toHaveBeenCalledTimes(1);
    });

    it('always loads fresh when there is no live timer to pair it with', async () => {
      mockCacheService.get.mockResolvedValue(undefined);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      await service.getState('SVC-ABC123');
      expect(mockSessionRepo.findOne).toHaveBeenCalled();
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        expect.objectContaining({ effectiveSlots: expect.any(Array) }),
        10,
      );
    });

    it('includes the caution threshold ratio from config, defaulting to 0.25', async () => {
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockCacheService.get.mockResolvedValue(liveAnchor);

      const result = await service.getState('SVC-ABC123');

      expect(result.cautionThresholdRatio).toBe(0.25);
      expect(mockConfigService.get).toHaveBeenCalledWith(
        'SERVICE_SLOT_CAUTION_THRESHOLD_RATIO',
        0.25,
      );
    });

    it('reflects a configured override value', async () => {
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockCacheService.get.mockResolvedValue(liveAnchor);
      mockConfigService.get.mockReturnValueOnce(0.4);

      const result = await service.getState('SVC-ABC123');
      expect(result.cautionThresholdRatio).toBe(0.4);
    });

    it('flattens the assigned member name onto each programme slot', async () => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        programme: {
          ...draftProgramme,
          slots: [
            {
              ...draftProgramme.slots[0],
              member: { firstname: 'Ada', lastname: 'Obi' },
            },
            { ...draftProgramme.slots[1], member: null },
          ],
        },
      });
      mockCacheService.get.mockResolvedValue(liveAnchor);

      const result = await service.getState('SVC-ABC123');
      expect(result.session.programme.slots[0]).toEqual(
        expect.objectContaining({ memberName: 'Ada Obi' }),
      );
      expect(result.session.programme.slots[1]).toEqual(
        expect.objectContaining({ memberName: null }),
      );
    });

    it('builds effectiveSlots from sessionSlots, keyed by ServiceSessionSlot id and resolving overrides', async () => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [
          {
            id: 'ss-0',
            position: 0,
            status: ServiceSessionSlotStatusEnum.IN_PROGRESS,
            adjustedAllocatedMinutes: null,
            overriddenTopic: null,
            overriddenSpeakerName: null,
            overriddenMember: null,
            actualSeconds: null,
            startedAt: null,
            completedAt: null,
            programmeSlot: {
              type: ServiceSlotTypeEnum.SPEAKER,
              topic: 'Original Topic',
              allocatedMinutes: 30,
              member: { firstname: 'Ada', lastname: 'Obi' },
              guestName: null,
              backupMember: { id: 'bm-1', firstname: 'Tunde', lastname: 'Ade' },
              backupGuestName: null,
            },
          },
          {
            id: 'ss-1',
            position: 1,
            status: ServiceSessionSlotStatusEnum.PENDING,
            adjustedAllocatedMinutes: 45,
            overriddenTopic: 'Renamed Topic',
            overriddenSpeakerName: null,
            overriddenMember: { firstname: 'Chidi', lastname: 'Eze' },
            actualSeconds: null,
            startedAt: null,
            completedAt: null,
            programmeSlot: {
              type: ServiceSlotTypeEnum.BREAK,
              topic: 'Original Break',
              allocatedMinutes: 10,
              member: null,
              guestName: 'Guest Speaker',
              backupMember: null,
              backupGuestName: null,
            },
          },
        ],
      });
      mockCacheService.get.mockResolvedValue(liveAnchor);

      const result = await service.getState('SVC-ABC123');

      expect(result.effectiveSlots).toEqual([
        expect.objectContaining({
          id: 'ss-0',
          topic: 'Original Topic',
          allocatedMinutes: 30,
          memberName: 'Ada Obi',
          guestName: null,
          backupMemberId: 'bm-1',
          backupMemberName: 'Tunde Ade',
          backupGuestName: null,
        }),
        expect.objectContaining({
          id: 'ss-1',
          topic: 'Renamed Topic',
          allocatedMinutes: 45,
          memberName: 'Chidi Eze',
          guestName: null,
          backupMemberId: null,
          backupMemberName: null,
          backupGuestName: null,
        }),
      ]);
    });

    it('keeps the backup fixed even when the primary speaker has been overridden', async () => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [
          {
            id: 'ss-0',
            position: 0,
            status: ServiceSessionSlotStatusEnum.IN_PROGRESS,
            adjustedAllocatedMinutes: null,
            overriddenTopic: null,
            overriddenSpeakerName: null,
            overriddenMember: { firstname: 'Chidi', lastname: 'Eze' },
            actualSeconds: null,
            startedAt: null,
            completedAt: null,
            programmeSlot: {
              type: ServiceSlotTypeEnum.SPEAKER,
              topic: 'Original Topic',
              allocatedMinutes: 30,
              member: { firstname: 'Ada', lastname: 'Obi' },
              guestName: null,
              backupMember: { id: 'bm-1', firstname: 'Tunde', lastname: 'Ade' },
              backupGuestName: null,
            },
          },
        ],
      });
      mockCacheService.get.mockResolvedValue(liveAnchor);

      const result = await service.getState('SVC-ABC123');

      expect(result.effectiveSlots[0]).toEqual(
        expect.objectContaining({
          memberName: 'Chidi Eze',
          backupMemberId: 'bm-1',
          backupMemberName: 'Tunde Ade',
        }),
      );
    });
  });

  describe('getMyLiveStatus', () => {
    const buildSlot = (overrides: Record<string, unknown>) => ({
      position: 0,
      status: ServiceSessionSlotStatusEnum.PENDING,
      adjustedAllocatedMinutes: null,
      overriddenTopic: null,
      overriddenSpeakerName: null,
      overriddenMember: null,
      actualSeconds: null,
      startedAt: null,
      completedAt: null,
      programmeSlot: {
        type: ServiceSlotTypeEnum.SPEAKER,
        topic: 'A topic',
        allocatedMinutes: 10,
        member: null,
        guestName: null,
        backupMember: null,
        backupGuestName: null,
      },
      ...overrides,
    });

    it('throws NotFoundException when the member has no slot in this session', async () => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [buildSlot({ position: 0 })],
      });
      mockCacheService.get.mockResolvedValue(liveAnchor);

      await expect(
        service.getMyLiveStatus('SVC-ABC123', 'not-in-this-session'),
      ).rejects.toThrow(NotFoundException);
    });

    it('reports isMyTurnNow when the current position matches my slot', async () => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [
          buildSlot({
            position: 0,
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              member: { id: 'member-1' },
            },
          }),
        ],
      });
      mockCacheService.get.mockResolvedValue({
        ...liveAnchor,
        currentSlotPosition: 0,
      });

      const result = await service.getMyLiveStatus('SVC-ABC123', 'member-1');

      expect(result.myRole).toBe('PRIMARY');
      expect(result.isMyTurnNow).toBe(true);
      expect(result.hasPassed).toBe(false);
      expect(result.estimatedSecondsUntilMyTurn).toBeNull();
    });

    it("counts added time and pauses in the speaker's time left", async () => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [
          buildSlot({
            position: 0,
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              member: { id: 'member-1' },
            },
          }),
        ],
      });
      const pausedAt = Date.now();
      // Paused after 4 of 10 minutes: 6 minutes left, and it stays there while paused.
      mockCacheService.get.mockResolvedValue({
        ...liveAnchor,
        currentSlotPosition: 0,
        slotStartedAt: pausedAt - 240_000,
        slotBaseSeconds: 0,
        isPaused: true,
        pausedAt,
      });

      const result = await service.getMyLiveStatus('SVC-ABC123', 'member-1');

      expect(result.myRemainingSeconds).toBe(360);
      expect(result.isPaused).toBe(true);
    });

    it('matches a member through their department, and says so', async () => {
      mockDepartmentAccessService.findDepartmentIdsForMember.mockResolvedValueOnce(
        ['dept-choir'],
      );
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [
          buildSlot({
            position: 1,
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              department: { id: 'dept-choir', name: 'Choir' },
            },
          }),
        ],
      });
      mockCacheService.get.mockResolvedValue({
        ...liveAnchor,
        currentSlotPosition: 1,
      });

      const result = await service.getMyLiveStatus('SVC-ABC123', 'member-9');

      expect(result.myRole).toBe('PRIMARY');
      expect(result.isMyTurnNow).toBe(true);
      expect(result.asDepartment).toEqual({ id: 'dept-choir', name: 'Choir' });
      expect(result.runningOrder[0].departmentName).toBe('Choir');
    });

    it('does not match the department once someone has been put in its place on the day', async () => {
      mockDepartmentAccessService.findDepartmentIdsForMember.mockResolvedValueOnce(
        ['dept-choir'],
      );
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [
          buildSlot({
            position: 0,
            overriddenSpeakerName: 'Guest Soloist',
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              department: { id: 'dept-choir', name: 'Choir' },
            },
          }),
        ],
      });
      mockCacheService.get.mockResolvedValue(liveAnchor);

      await expect(
        service.getMyLiveStatus('SVC-ABC123', 'member-9'),
      ).rejects.toThrow(NotFoundException);
    });

    it('identifies a BACKUP-role match when the member is not the primary speaker', async () => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [
          buildSlot({
            position: 0,
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              member: { id: 'someone-else' },
              backupMember: { id: 'member-1' },
            },
          }),
        ],
      });
      mockCacheService.get.mockResolvedValue({
        ...liveAnchor,
        currentSlotPosition: 0,
      });

      const result = await service.getMyLiveStatus('SVC-ABC123', 'member-1');
      expect(result.myRole).toBe('BACKUP');
    });

    it('reports hasPassed once the running order has moved beyond my position', async () => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [
          buildSlot({
            position: 0,
            status: ServiceSessionSlotStatusEnum.COMPLETED,
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              member: { id: 'member-1' },
            },
          }),
          buildSlot({
            position: 1,
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              member: { id: 'someone-else' },
            },
          }),
        ],
      });
      mockCacheService.get.mockResolvedValue({
        ...liveAnchor,
        currentSlotPosition: 1,
      });

      const result = await service.getMyLiveStatus('SVC-ABC123', 'member-1');
      expect(result.hasPassed).toBe(true);
      expect(result.estimatedSecondsUntilMyTurn).toBeNull();
    });

    it('estimates seconds until my turn as remaining-current-slot plus allocated time of slots in between', async () => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        sessionSlots: [
          buildSlot({
            position: 0,
            status: ServiceSessionSlotStatusEnum.IN_PROGRESS,
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              allocatedMinutes: 10, // 600s allocated
              member: { id: 'someone-else' },
            },
          }),
          buildSlot({
            position: 1,
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              allocatedMinutes: 5, // 300s — the slot in between
              member: { id: 'another-person' },
            },
          }),
          buildSlot({
            position: 2,
            programmeSlot: {
              ...buildSlot({}).programmeSlot,
              member: { id: 'member-1' },
            },
          }),
        ],
      });
      // Anchor: current slot (position 0) started 100s ago, nothing paused —
      // 600s allocated - 100s elapsed = 500s remaining on the current slot.
      mockCacheService.get.mockResolvedValue({
        ...liveAnchor,
        currentSlotPosition: 0,
        slotStartedAt: Date.now() - 100_000,
        slotBaseSeconds: 0,
      });

      const result = await service.getMyLiveStatus('SVC-ABC123', 'member-1');

      expect(result.isMyTurnNow).toBe(false);
      expect(result.hasPassed).toBe(false);
      // ~500s remaining on current + 300s for the in-between slot = ~800s
      expect(result.estimatedSecondsUntilMyTurn).toBeGreaterThan(795);
      expect(result.estimatedSecondsUntilMyTurn).toBeLessThanOrEqual(800);
    });
  });

  describe('advance', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get.mockResolvedValue(liveAnchor);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockSessionSlotRepo.count.mockResolvedValue(2);
      mockSessionSlotRepo.update.mockResolvedValue(undefined);
    });

    it('closes current slot and opens next slot', async () => {
      const newAnchor = await service.advance('SVC-ABC123', 'member-1');

      expect(mockSessionSlotRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ position: 0 }),
        expect.objectContaining({
          status: ServiceSessionSlotStatusEnum.COMPLETED,
        }),
      );
      expect(mockSessionSlotRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ position: 1 }),
        expect.objectContaining({
          status: ServiceSessionSlotStatusEnum.IN_PROGRESS,
        }),
      );
      expect(newAnchor.currentSlotPosition).toBe(1);
    });

    it('throws BadRequestException when already on last slot', async () => {
      mockSessionSlotRepo.count.mockResolvedValue(1);
      await expect(service.advance('SVC-ABC123', 'member-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException when session anchor not in Redis', async () => {
      mockCacheService.get.mockResolvedValue(undefined);
      await expect(service.advance('SVC-ABC123', 'member-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws BadRequestException when session is already completed', async () => {
      mockCacheService.get.mockResolvedValue({
        ...liveAnchor,
        status: ServiceSessionStatusEnum.COMPLETED,
      });
      await expect(service.advance('SVC-ABC123', 'member-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('allows a null memberId (public share link) without checking department access', async () => {
      const newAnchor = await service.advance('SVC-ABC123', null);
      expect(mockWorkerProfileRepo.findOne).not.toHaveBeenCalled();
      expect(newAnchor.currentSlotPosition).toBe(1);
      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          actorRole: ServiceActionRoleEnum.PUBLIC_LINK,
        }),
      );
    });
  });

  // ── rewind ────────────────────────────────────────────────────────────────

  describe('rewind', () => {
    const anchorAtSlot1: SessionAnchor = {
      ...liveAnchor,
      currentSlotPosition: 1,
    };
    const currentSlotBefore = {
      id: 'sss-1',
      position: 1,
      status: ServiceSessionSlotStatusEnum.IN_PROGRESS,
      startedAt: new Date('2026-08-02T09:10:00.000Z'),
      completedAt: null,
      actualSeconds: null,
    };
    const prevSlotBefore = {
      id: 'sss-0',
      position: 0,
      status: ServiceSessionSlotStatusEnum.COMPLETED,
      startedAt: new Date('2026-08-02T09:00:00.000Z'),
      completedAt: new Date('2026-08-02T09:09:00.000Z'),
      actualSeconds: 540,
    };

    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get.mockResolvedValue(anchorAtSlot1);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockSessionSlotRepo.update.mockResolvedValue(undefined);
      mockSessionSlotRepo.findOne.mockImplementation(({ where }) =>
        Promise.resolve(
          where.position === 1 ? currentSlotBefore : prevSlotBefore,
        ),
      );
    });

    it('resets current slot and reopens previous slot', async () => {
      const newAnchor = await service.rewind('SVC-ABC123', 'member-1');

      expect(mockSessionSlotRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ position: 1 }),
        expect.objectContaining({
          status: ServiceSessionSlotStatusEnum.PENDING,
          actualSeconds: null,
        }),
      );
      expect(mockSessionSlotRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ position: 0 }),
        expect.objectContaining({
          status: ServiceSessionSlotStatusEnum.IN_PROGRESS,
        }),
      );
      expect(newAnchor.currentSlotPosition).toBe(0);
    });

    it('throws BadRequestException when already at first slot', async () => {
      mockCacheService.get.mockResolvedValue(liveAnchor);
      await expect(service.rewind('SVC-ABC123', 'member-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('logs the pre-overwrite slot data so a mistaken rewind is recoverable', async () => {
      await service.rewind('SVC-ABC123', 'member-1');

      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'REWIND_SLOT',
          detail: expect.stringContaining(
            JSON.stringify({
              position: prevSlotBefore.position,
              status: prevSlotBefore.status,
              startedAt: prevSlotBefore.startedAt,
              completedAt: prevSlotBefore.completedAt,
              actualSeconds: prevSlotBefore.actualSeconds,
            }),
          ),
        }),
      );
    });
  });

  // ── pause ─────────────────────────────────────────────────────────────────

  describe('pause', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get.mockResolvedValue(liveAnchor);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockPauseEntryRepo.create.mockReturnValue({});
      mockPauseEntryRepo.save.mockResolvedValue({});
    });

    it('creates pause entry and sets isPaused in Redis', async () => {
      const dto = { reason: ServicePauseReasonEnum.TECHNICAL_ISSUE };
      const newAnchor = await service.pause('SVC-ABC123', dto, 'member-1');

      expect(mockPauseEntryRepo.save).toHaveBeenCalled();
      expect(newAnchor.isPaused).toBe(true);
      expect(newAnchor.pausedAt).not.toBeNull();
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        expect.objectContaining({ isPaused: true }),
        expect.any(Number),
      );
    });

    it('throws BadRequestException when session is already paused', async () => {
      mockCacheService.get.mockResolvedValue(pausedAnchor);
      await expect(
        service.pause(
          'SVC-ABC123',
          { reason: ServicePauseReasonEnum.OTHER },
          'member-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── resume ────────────────────────────────────────────────────────────────

  describe('resume', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get.mockResolvedValue(pausedAnchor);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
    });

    it('closes pause entry and adjusts slotBaseSeconds', async () => {
      const newAnchor = await service.resume('SVC-ABC123', 'member-1');

      expect(qbMock.execute).toHaveBeenCalled();
      expect(newAnchor.isPaused).toBe(false);
      expect(newAnchor.pausedAt).toBeNull();
      expect(newAnchor.slotBaseSeconds).toBeGreaterThanOrEqual(0);
    });

    it('throws BadRequestException when session is not paused', async () => {
      mockCacheService.get.mockResolvedValue(liveAnchor);
      await expect(service.resume('SVC-ABC123', 'member-1')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  // ── adjustTime ───────────────────────────────────────────────────────────

  describe('adjustTime', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
    });

    it('re-anchors slotStartedAt and reduces slotBaseSeconds when running', async () => {
      // Pin "now" to exactly 60s after slotStartedAt so the elapsed-time
      // math is deterministic — asserting against the real wall clock here
      // made this test's pass/fail depend on how long the rest of the
      // suite took to reach it.
      const fixedNow = liveAnchor.slotStartedAt + 60_000;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(fixedNow);
      try {
        mockCacheService.get.mockResolvedValue(liveAnchor);
        const newAnchor = await service.adjustTime(
          'SVC-ABC123',
          30,
          'member-1',
        );

        expect(newAnchor.slotStartedAt).toBe(fixedNow);
        expect(newAnchor.slotBaseSeconds).toBe(30);
        expect(mockCacheService.set).toHaveBeenCalledWith(
          'cache-key',
          expect.objectContaining({ slotBaseSeconds: 30 }),
          expect.any(Number),
        );
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('adjusts slotBaseSeconds only (no re-anchor) when paused', async () => {
      mockCacheService.get.mockResolvedValue(pausedAnchor);
      const newAnchor = await service.adjustTime('SVC-ABC123', 10, 'member-1');

      expect(newAnchor.slotStartedAt).toBe(pausedAnchor.slotStartedAt);
      expect(newAnchor.pausedAt).toBe(pausedAnchor.pausedAt);
      expect(newAnchor.slotBaseSeconds).toBeCloseTo(20, 0);
    });

    it('keeps the full added time when it exceeds the time elapsed', async () => {
      const fixedNow = liveAnchor.slotStartedAt + 18_000;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(fixedNow);
      try {
        mockCacheService.get.mockResolvedValue(liveAnchor);
        const newAnchor = await service.adjustTime(
          'SVC-ABC123',
          300,
          'member-1',
        );
        expect(newAnchor.slotBaseSeconds).toBe(
          liveAnchor.slotBaseSeconds + 18 - 300,
        );
      } finally {
        nowSpy.mockRestore();
      }
    });
  });

  // ── overrideSlot ─────────────────────────────────────────────────────────

  describe('audit trail for live controls', () => {
    beforeEach(() => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        programme: { serviceSlot: { name: 'First Service' } },
      });
      mockCacheService.get.mockResolvedValue(liveAnchor);
      mockMemberRepo.findOne.mockResolvedValue(mockMember);
      mockActionEntryRepo.create.mockImplementation((v: unknown) => v);
    });

    it('records an admin change as admin in the action log and the audit log', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      await service.adjustTime('SVC-ABC123', 300, 'member-1');
      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          actorRole: 'ADMIN',
          action: 'TIME_ADJUSTED',
        }),
      );
      expect(mockAuditLog.log).toHaveBeenCalledWith(
        'LIVE_SESSION_TIME_ADJUSTED',
        expect.objectContaining({
          actorId: 'member-1',
          targetName: 'First Service',
          metadata: expect.objectContaining({
            via: 'admin',
            detail: 'position:0:delta:300',
          }),
        }),
      );
    });

    it('records a Front Desk worker as front desk', async () => {
      mockAdminRepo.findOne.mockResolvedValue(null);
      mockDepartmentAccessService.hasCapability.mockResolvedValue(true);
      await service.adjustTime('SVC-ABC123', 60, 'member-1');
      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ actorRole: 'WORKER' }),
      );
      expect(mockAuditLog.log).toHaveBeenCalledWith(
        'LIVE_SESSION_TIME_ADJUSTED',
        expect.objectContaining({
          metadata: expect.objectContaining({ via: 'front_desk' }),
        }),
      );
    });

    it('records a Programme Manager link holder by the name on their access', async () => {
      await service.adjustTime('SVC-ABC123', 60, null, 'Tunde (media)');
      expect(mockAuditLog.log).toHaveBeenCalledWith(
        'LIVE_SESSION_TIME_ADJUSTED',
        expect.objectContaining({
          actorId: undefined,
          metadata: expect.objectContaining({
            via: 'programme_manager_link',
            actorLabel: 'Tunde (media)',
          }),
        }),
      );
    });

    it('records what an edit changed, including a backup swap', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockSessionSlotRepo.findOne.mockResolvedValue({
        id: 'sss-0',
        position: 2,
      });
      mockSessionSlotRepo.save.mockImplementation(async (v: unknown) => ({
        ...(v as object),
        overriddenMember: { firstname: 'Pastor', lastname: 'Sam' },
      }));
      await service.overrideSlot(
        'SVC-ABC123',
        2,
        { overriddenMemberId: 'm9', adjustedAllocatedMinutes: 30 },
        'member-1',
      );
      expect(mockAuditLog.log).toHaveBeenCalledWith(
        'LIVE_SESSION_ITEM_UPDATED',
        expect.objectContaining({
          metadata: expect.objectContaining({
            detail: 'position:2:member:Pastor Sam:minutes:30',
          }),
        }),
      );
    });
  });

  describe('overrideSlot', () => {
    const mockSessionSlot = {
      id: 'sss-0',
      position: 0,
      overriddenSpeakerName: null,
      overriddenTopic: null,
      adjustedAllocatedMinutes: null,
      overriddenMember: null,
    };

    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockSessionSlotRepo.findOne.mockResolvedValue(mockSessionSlot);
      mockSessionSlotRepo.save.mockResolvedValue({
        ...mockSessionSlot,
        overriddenSpeakerName: 'Pst John',
      });
    });

    it('updates overridden speaker name', async () => {
      const dto = { overriddenSpeakerName: 'Pst John' };
      const result = await service.overrideSlot(
        'SVC-ABC123',
        0,
        dto,
        'member-1',
      );
      expect(result.overriddenSpeakerName).toBe('Pst John');
    });

    it('throws NotFoundException when slot position does not exist', async () => {
      mockSessionSlotRepo.findOne.mockResolvedValue(null);
      await expect(
        service.overrideSlot('SVC-ABC123', 99, {}, 'member-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('allows the public Programme Manager link (memberId null) to override a slot, logged as PUBLIC_LINK', async () => {
      const dto = { overriddenTopic: 'Renamed' };
      const result = await service.overrideSlot('SVC-ABC123', 0, dto, null);
      expect(mockWorkerProfileRepo.findOne).not.toHaveBeenCalled();
      expect(result.overriddenSpeakerName).toBe('Pst John');
      expect(mockActionEntryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'SLOT_OVERRIDE',
          actorRole: ServiceActionRoleEnum.PUBLIC_LINK,
        }),
      );
    });
  });

  // ── reorderLiveSlots ─────────────────────────────────────────────────────

  describe('reorderLiveSlots', () => {
    const allSlots = [
      { id: 'sss-0', position: 0 },
      { id: 'sss-1', position: 1 },
      { id: 'sss-2', position: 2 },
      { id: 'sss-3', position: 3 },
    ];

    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get.mockResolvedValue(liveAnchor); // currentSlotPosition: 0
      mockSessionRepo.findOne.mockResolvedValue(mockSession);
      mockSessionSlotRepo.find.mockResolvedValue(allSlots);
      // mockManager.save's default (echo data back) is exactly what's
      // needed here — no override.
    });

    it('reassigns positions for the upcoming (pending) tail only', async () => {
      const result = await service.reorderLiveSlots(
        'SVC-ABC123',
        ['sss-3', 'sss-1', 'sss-2'],
        'member-1',
      );
      expect(result.map((s) => s.id)).toEqual(['sss-3', 'sss-1', 'sss-2']);
      expect(result.map((s) => s.position)).toEqual([1, 2, 3]);
    });

    it('throws BadRequestException when the id set omits a pending slot', async () => {
      await expect(
        service.reorderLiveSlots('SVC-ABC123', ['sss-3', 'sss-1'], 'member-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when an id is not part of the pending tail', async () => {
      await expect(
        service.reorderLiveSlots(
          'SVC-ABC123',
          ['sss-0', 'sss-1', 'sss-2'],
          'member-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('addLiveSlot', () => {
    const programmeSlots = [
      { id: 'ps-0', position: 0 },
      { id: 'ps-1', position: 1 },
      { id: 'ps-2', position: 2 },
    ];
    const liveSession = () => ({
      ...mockSession,
      programme: { id: 'prog-1', slots: programmeSlots.map((p) => ({ ...p })) },
      sessionSlots: programmeSlots.map((p, i) => ({
        id: `sss-${i}`,
        position: i,
        programmeSlot: { ...p },
      })),
    });

    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get.mockResolvedValue(liveAnchor); // currentSlotPosition: 0
      mockSessionRepo.findOne.mockResolvedValue(liveSession());
    });

    it('inserts the section at the requested position and shifts later slots', async () => {
      const result = await service.addLiveSlot(
        'SVC-ABC123',
        { type: ServiceSlotTypeEnum.PRAYER, allocatedMinutes: 5, position: 1 },
        'member-1',
      );

      expect(result).toEqual(
        expect.objectContaining({ position: 1, status: 'PENDING' }),
      );
      const savedSessionShift = mockManager.save.mock.calls.find(
        ([entity, data]) =>
          entity === ServiceSessionSlot && Array.isArray(data),
      )[1] as any[];
      expect(savedSessionShift.map((s: any) => [s.id, s.position])).toEqual([
        ['sss-1', 2],
        ['sss-2', 3],
      ]);
      const newProgrammeSlot = mockManager.create.mock.calls.find(
        ([entity]) => entity === ServiceProgrammeSlot,
      )[1] as unknown;
      expect(newProgrammeSlot).toEqual(
        expect.objectContaining({
          position: 1,
          type: 'PRAYER',
          allocatedMinutes: 5,
        }),
      );
    });

    it('appends to the end when no position is given', async () => {
      const result = await service.addLiveSlot(
        'SVC-ABC123',
        { type: ServiceSlotTypeEnum.OTHER, allocatedMinutes: 3 },
        'member-1',
      );
      expect(result.position).toBe(3);
    });

    it('rejects a position at or before the current slot', async () => {
      await expect(
        service.addLiveSlot(
          'SVC-ABC123',
          { type: ServiceSlotTypeEnum.OTHER, allocatedMinutes: 3, position: 0 },
          'member-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects both a member and a guest name', async () => {
      await expect(
        service.addLiveSlot(
          'SVC-ABC123',
          {
            type: ServiceSlotTypeEnum.SPEAKER,
            allocatedMinutes: 10,
            memberId: '00000000-0000-0000-0000-000000000001',
            guestName: 'Guest',
          },
          'member-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── getFullEventReportPdf ─────────────────────────────────────────────────

  describe('getFullEventReportPdf', () => {
    const buildQb = (sessions: object[]) => ({
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(sessions),
    });

    const completedSession = {
      id: 'sess-2',
      sessionCode: 'SVC-EVT001',
      status: ServiceSessionStatusEnum.COMPLETED,
      startedAt: new Date('2026-06-15T09:00:00Z'),
      endedAt: new Date('2026-06-15T11:00:00Z'),
      sessionSlots: [],
      pauseEntries: [],
      programme: {
        id: 'prog-2',
        serviceSlot: {
          name: 'First Service',
          startTime: new Date('2026-06-15T09:00:00Z'),
          endTime: new Date('2026-06-15T11:00:00Z'),
          event: { name: 'Sunday Service', eventDate: '2026-06-15' },
        },
      },
    };

    it('throws NotFoundException when no sessions found for event', async () => {
      mockSessionRepo.createQueryBuilder.mockReturnValue(buildQb([]));
      await expect(service.getFullEventReportPdf('event-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws BadRequestException when a session is not yet completed', async () => {
      const liveSession = {
        ...completedSession,
        status: ServiceSessionStatusEnum.LIVE,
      };
      mockSessionRepo.createQueryBuilder.mockReturnValue(
        buildQb([liveSession]),
      );
      await expect(service.getFullEventReportPdf('event-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('generates full event report PDF when all sessions are completed', async () => {
      mockSessionRepo.createQueryBuilder.mockReturnValue(
        buildQb([completedSession]),
      );
      const buf = await service.getFullEventReportPdf('event-1');
      expect(mockPdfService.generateFullEventReport).toHaveBeenCalledWith(
        expect.objectContaining({
          eventName: 'Sunday Service',
          eventDate: '2026-06-15',
          sessions: expect.arrayContaining([
            expect.objectContaining({ serviceSlotName: 'First Service' }),
          ]),
          summary: expect.objectContaining({
            sessionCount: 1,
            totalAllocatedMinutes: expect.any(Number),
            totalSlotVarianceMinutes: expect.any(Number),
            avgCompletionRate: expect.any(Number),
          }),
        }),
      );
      expect(buf).toEqual(Buffer.from('pdf'));
    });
  });

  // ── getAnalytics ──────────────────────────────────────────────────────────

  describe('getAnalytics', () => {
    const buildQb = (sessions: object[]) => ({
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(sessions),
    });

    const completedSession = {
      sessionCode: 'SVC-ANL001',
      startedAt: new Date('2026-06-15T09:00:00Z'),
      endedAt: new Date('2026-06-15T11:00:00Z'),
      sessionSlots: [],
      pauseEntries: [],
    };

    it('returns aggregated totals for completed sessions', async () => {
      const qb = buildQb([completedSession]);
      mockSessionRepo.createQueryBuilder.mockReturnValue(qb);

      const result = await service.getAnalytics();
      expect(result.totalSessions).toBe(1);
      expect(result.sessions[0].sessionCode).toBe('SVC-ANL001');
    });

    it('defaults to a bounded ~180-day lookback instead of scanning full history when no "from" is given', async () => {
      const qb = buildQb([completedSession]);
      mockSessionRepo.createQueryBuilder.mockReturnValue(qb);

      await service.getAnalytics();

      const call = qb.andWhere.mock.calls.find(
        (c: unknown[]) => c[0] === 'session.startedAt >= :from',
      );
      expect(call).toBeDefined();
      const usedFrom = (call![1] as { from: Date }).from;
      const daysAgo = (Date.now() - usedFrom.getTime()) / (1000 * 60 * 60 * 24);
      expect(daysAgo).toBeGreaterThan(179);
      expect(daysAgo).toBeLessThan(181);
    });

    it('uses the caller-supplied "from" as-is instead of the default when provided', async () => {
      const qb = buildQb([completedSession]);
      mockSessionRepo.createQueryBuilder.mockReturnValue(qb);

      await service.getAnalytics('2020-01-01');

      expect(qb.andWhere).toHaveBeenCalledWith('session.startedAt >= :from', {
        from: new Date('2020-01-01'),
      });
    });

    it('filters by either the sub-service name or the parent event name — not just the sub-service', async () => {
      const qb = buildQb([completedSession]);
      mockSessionRepo.createQueryBuilder.mockReturnValue(qb);

      await service.getAnalytics(undefined, undefined, 'Sunday Service');

      expect(qb.andWhere).toHaveBeenCalledWith(
        '(serviceSlot.name ILIKE :name OR event.name ILIKE :name)',
        { name: '%Sunday Service%' },
      );
      expect(qb.leftJoinAndSelect).toHaveBeenCalledWith(
        'serviceSlot.event',
        'event',
      );
    });

    it('returns an empty result when no completed sessions match', async () => {
      mockSessionRepo.createQueryBuilder.mockReturnValue(buildQb([]));
      const result = await service.getAnalytics(undefined, undefined, 'Nope');
      expect(result.totalSessions).toBe(0);
      expect(result.sessions).toEqual([]);
      expect(result.slotTypeStats).toEqual([]);
      expect(result.topSpeakers).toEqual([]);
    });

    it('scopes sessions to the given member via a session-slot subquery', async () => {
      const qb = buildQb([completedSession]);
      mockSessionRepo.createQueryBuilder.mockReturnValue(qb);

      await service.getAnalytics(undefined, undefined, undefined, 'member-1');

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('service_session_slots'),
        { memberId: 'member-1' },
      );
    });

    const mixedSession = {
      sessionCode: 'SVC-MIX001',
      startedAt: new Date('2026-06-15T09:00:00Z'),
      endedAt: new Date('2026-06-15T11:00:00Z'),
      pauseEntries: [],
      sessionSlots: [
        {
          status: ServiceSessionSlotStatusEnum.COMPLETED,
          actualSeconds: 700,
          adjustedAllocatedMinutes: null,
          overriddenMember: null,
          programmeSlot: {
            type: 'SPEAKER',
            allocatedMinutes: 10,
            member: { id: 'member-1', firstname: 'Ada', lastname: 'Obi' },
          },
        },
        {
          status: ServiceSessionSlotStatusEnum.COMPLETED,
          actualSeconds: 500,
          adjustedAllocatedMinutes: null,
          overriddenMember: null,
          programmeSlot: {
            type: 'WORSHIP',
            allocatedMinutes: 10,
            member: { id: 'member-2', firstname: 'Ben', lastname: 'Uche' },
          },
        },
      ],
    };

    it('restricts the slot-type breakdown to the requested type only, leaving completionRate session-wide', async () => {
      mockSessionRepo.createQueryBuilder.mockReturnValue(
        buildQb([mixedSession]),
      );

      const result = await service.getAnalytics(
        undefined,
        undefined,
        undefined,
        undefined,
        'SPEAKER',
      );

      expect(result.slotTypeStats).toHaveLength(1);
      expect(result.slotTypeStats[0].type).toBe('SPEAKER');
      expect(result.sessions[0].completionRate).toBe(100); // both slots completed, unfiltered
      expect(result.sessions[0].overrunSlots).toBe(1); // only the SPEAKER slot counted (700s actual vs 600s allocated — it did overrun)
    });

    it('restricts the slot-type breakdown to the requested member only, ignoring co-presenters in the same session', async () => {
      mockSessionRepo.createQueryBuilder.mockReturnValue(
        buildQb([mixedSession]),
      );

      const result = await service.getAnalytics(
        undefined,
        undefined,
        undefined,
        'member-2',
      );

      expect(result.topSpeakers).toEqual([]); // member-2's slot is WORSHIP, not SPEAKER — topSpeakers stays SPEAKER-only
      expect(result.slotTypeStats).toHaveLength(1);
      expect(result.slotTypeStats[0].type).toBe('WORSHIP');
    });
  });

  describe('getMyServiceHistory', () => {
    const buildQb = (sessions: object[]) => ({
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(sessions),
    });

    const buildSession = (over: Record<string, unknown>) => ({
      startedAt: new Date('2026-06-15T09:00:00Z'),
      programme: {
        serviceSlot: {
          name: 'First Service',
          event: { name: 'Sunday Service' },
        },
      },
      sessionSlots: [],
      ...over,
    });

    it('only includes slots where I was the effective speaker (override or original assignment), not a listed backup who never went on', async () => {
      const session = buildSession({
        sessionSlots: [
          {
            status: ServiceSessionSlotStatusEnum.COMPLETED,
            programmeSlot: {
              type: ServiceSlotTypeEnum.SPEAKER,
              topic: 'Faith',
              allocatedMinutes: 30,
              member: { id: 'member-1' },
            },
            overriddenMember: null,
            overriddenTopic: null,
            adjustedAllocatedMinutes: null,
            actualSeconds: 1800,
          },
          {
            status: ServiceSessionSlotStatusEnum.COMPLETED,
            // member-1 is listed as backup here but never actually presented
            programmeSlot: {
              type: ServiceSlotTypeEnum.WORSHIP,
              topic: null,
              allocatedMinutes: 20,
              member: { id: 'someone-else' },
              backupMember: { id: 'member-1' },
            },
            overriddenMember: null,
            overriddenTopic: null,
            adjustedAllocatedMinutes: null,
            actualSeconds: 1200,
          },
        ],
      });
      mockSessionRepo.createQueryBuilder.mockReturnValue(buildQb([session]));

      const result = await service.getMyServiceHistory('member-1');

      expect(result.totalSlots).toBe(1);
      expect(result.entries).toHaveLength(1);
      expect(result.entries[0]).toEqual(
        expect.objectContaining({
          eventName: 'Sunday Service',
          serviceSlotName: 'First Service',
          type: ServiceSlotTypeEnum.SPEAKER,
          actualSeconds: 1800,
        }),
      );
      expect(result.totalActualSeconds).toBe(1800);
    });

    it("includes the department's slots as team performance", async () => {
      mockDepartmentAccessService.findDepartmentIdsForMember.mockResolvedValueOnce(
        ['dept-choir'],
      );
      const session = buildSession({
        sessionSlots: [
          {
            status: ServiceSessionSlotStatusEnum.COMPLETED,
            programmeSlot: {
              type: ServiceSlotTypeEnum.WORSHIP,
              topic: null,
              allocatedMinutes: 20,
              member: null,
              department: { id: 'dept-choir', name: 'Choir' },
            },
            overriddenMember: null,
            overriddenSpeakerName: null,
            overriddenTopic: null,
            adjustedAllocatedMinutes: null,
            actualSeconds: 1500,
          },
        ],
      });
      const qb = buildQb([session]);
      mockSessionRepo.createQueryBuilder.mockReturnValue(qb);

      const result = await service.getMyServiceHistory('member-9');

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('ps.department_id IN (:...departmentIds)'),
        { memberId: 'member-9', departmentIds: ['dept-choir'] },
      );
      expect(result.entries[0]).toEqual(
        expect.objectContaining({
          asDepartment: { id: 'dept-choir', name: 'Choir' },
          overrunSeconds: 300,
        }),
      );
      expect(result.byDepartment).toEqual([
        {
          departmentId: 'dept-choir',
          name: 'Choir',
          count: 1,
          totalActualSeconds: 1500,
          totalOverrunSeconds: 300,
        },
      ]);
    });

    it('credits an override to whoever actually stepped in, not the originally-assigned member', async () => {
      const session = buildSession({
        sessionSlots: [
          {
            status: ServiceSessionSlotStatusEnum.COMPLETED,
            programmeSlot: {
              type: ServiceSlotTypeEnum.SPEAKER,
              topic: 'Faith',
              allocatedMinutes: 30,
              member: { id: 'originally-assigned' },
            },
            overriddenMember: { id: 'member-1' },
            overriddenTopic: null,
            adjustedAllocatedMinutes: null,
            actualSeconds: 900,
          },
        ],
      });
      mockSessionRepo.createQueryBuilder.mockReturnValue(buildQb([session]));

      const result = await service.getMyServiceHistory('member-1');
      expect(result.totalSlots).toBe(1);
      expect(result.totalActualSeconds).toBe(900);
    });

    it('aggregates totals by slot type across sessions', async () => {
      const speakerSlot = (actualSeconds: number) => ({
        status: ServiceSessionSlotStatusEnum.COMPLETED,
        programmeSlot: {
          type: ServiceSlotTypeEnum.SPEAKER,
          topic: 'A topic',
          allocatedMinutes: 30,
          member: { id: 'member-1' },
        },
        overriddenMember: null,
        overriddenTopic: null,
        adjustedAllocatedMinutes: null,
        actualSeconds,
      });
      const sessions = [
        buildSession({ sessionSlots: [speakerSlot(600)] }),
        buildSession({ sessionSlots: [speakerSlot(700)] }),
      ];
      mockSessionRepo.createQueryBuilder.mockReturnValue(buildQb(sessions));

      const result = await service.getMyServiceHistory('member-1');
      expect(result.bySlotType).toEqual([
        {
          type: ServiceSlotTypeEnum.SPEAKER,
          count: 2,
          totalActualSeconds: 1300,
        },
      ]);
    });

    it('paginates entries while keeping summary totals computed over the full set', async () => {
      const slot = (n: number) => ({
        status: ServiceSessionSlotStatusEnum.COMPLETED,
        programmeSlot: {
          type: ServiceSlotTypeEnum.SPEAKER,
          topic: `Topic ${n}`,
          allocatedMinutes: 10,
          member: { id: 'member-1' },
        },
        overriddenMember: null,
        overriddenTopic: null,
        adjustedAllocatedMinutes: null,
        actualSeconds: 100,
      });
      const sessions = Array.from({ length: 15 }, (_, i) =>
        buildSession({ sessionSlots: [slot(i)] }),
      );
      mockSessionRepo.createQueryBuilder.mockReturnValue(buildQb(sessions));

      const result = await service.getMyServiceHistory('member-1', 2, 10);

      expect(result.totalCount).toBe(15);
      expect(result.totalSlots).toBe(15);
      expect(result.entries).toHaveLength(5); // page 2 of 10 — remaining 5
      expect(result.page).toBe(2);
      expect(result.totalPages).toBe(2);
    });

    // A slot's own status flips to COMPLETED (with actualSeconds set) the
    // moment it's advanced past, well before the session as a whole is
    // ended — history should reflect that immediately rather than waiting
    // for someone to end the whole session.
    it('includes an already-completed slot from a still-LIVE session', async () => {
      const session = buildSession({
        status: ServiceSessionStatusEnum.LIVE,
        sessionSlots: [
          {
            status: ServiceSessionSlotStatusEnum.COMPLETED,
            programmeSlot: {
              type: ServiceSlotTypeEnum.SPEAKER,
              topic: 'Faith',
              allocatedMinutes: 30,
              member: { id: 'member-1' },
            },
            overriddenMember: null,
            overriddenTopic: null,
            adjustedAllocatedMinutes: null,
            actualSeconds: 1800,
          },
        ],
      });
      mockSessionRepo.createQueryBuilder.mockReturnValue(buildQb([session]));

      const result = await service.getMyServiceHistory('member-1');

      expect(result.totalSlots).toBe(1);
      expect(result.entries[0]).toEqual(
        expect.objectContaining({ actualSeconds: 1800 }),
      );
    });

    it('excludes a still-PENDING/IN_PROGRESS slot from a LIVE session, and a SKIPPED slot', async () => {
      const session = buildSession({
        status: ServiceSessionStatusEnum.LIVE,
        sessionSlots: [
          {
            status: ServiceSessionSlotStatusEnum.IN_PROGRESS,
            programmeSlot: {
              type: ServiceSlotTypeEnum.SPEAKER,
              topic: 'Not done yet',
              allocatedMinutes: 30,
              member: { id: 'member-1' },
            },
            overriddenMember: null,
            overriddenTopic: null,
            adjustedAllocatedMinutes: null,
            actualSeconds: null,
          },
          {
            status: ServiceSessionSlotStatusEnum.SKIPPED,
            programmeSlot: {
              type: ServiceSlotTypeEnum.WORSHIP,
              topic: null,
              allocatedMinutes: 20,
              member: { id: 'member-1' },
            },
            overriddenMember: null,
            overriddenTopic: null,
            adjustedAllocatedMinutes: null,
            actualSeconds: null,
          },
        ],
      });
      mockSessionRepo.createQueryBuilder.mockReturnValue(buildQb([session]));

      const result = await service.getMyServiceHistory('member-1');

      expect(result.totalSlots).toBe(0);
      expect(result.entries).toHaveLength(0);
    });
  });

  describe('getEventSummaryReportPdfForWorker', () => {
    const buildQb = (sessions: object[]) => ({
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(sessions),
    });

    it('allows an Admin-department worker regardless of SERVICE_PROGRAMME_WRITE — a separate, narrower check than session control', async () => {
      mockDepartmentAccessService.assertHasCapability.mockResolvedValue(
        undefined,
      );
      mockAdminRepo.findOne.mockResolvedValue(null);
      mockSessionRepo.createQueryBuilder.mockReturnValue(buildQb([]));

      await expect(
        service.getEventSummaryReportPdfForWorker('event-1', 'member-1'),
      ).rejects.toThrow(NotFoundException); // reaches the report logic, not a 403
    });

    it('rejects a worker who is not in the Admin department, even if they are also an Admin with SERVICE_PROGRAMME_WRITE', async () => {
      mockDepartmentAccessService.assertHasCapability.mockRejectedValue(
        new ForbiddenException(
          'Only Admin department workers can perform this action',
        ),
      );
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);

      await expect(
        service.getEventSummaryReportPdfForWorker('event-1', 'member-2'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // ── end ───────────────────────────────────────────────────────────────────

  describe('end', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockCacheService.get.mockResolvedValue(liveAnchor);
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        programme: draftProgramme,
      });
      // mockManager.update/createQueryBuilder's defaults (resolve
      // undefined / return qbMock) are exactly what's needed here.
      mockProgrammeSvc.setProgrammeStatus.mockResolvedValue(undefined);
      mockProgrammeSvc.upsertTemplateFromProgramme.mockResolvedValue(undefined);
    });

    it('marks session as COMPLETED and transitions programme status', async () => {
      await service.end('SVC-ABC123', 'member-1');

      expect(mockProgrammeSvc.setProgrammeStatus).toHaveBeenCalledWith(
        draftProgramme.id,
        ServiceProgrammeStatusEnum.COMPLETED,
      );
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        expect.objectContaining({ status: ServiceSessionStatusEnum.COMPLETED }),
        expect.any(Number),
      );
    });

    it('does not upsert template when saveAsTemplate is false', async () => {
      await service.end('SVC-ABC123', 'member-1');
      expect(
        mockProgrammeSvc.upsertTemplateFromProgramme,
      ).not.toHaveBeenCalled();
    });

    it('upserts template when saveAsTemplate is true', async () => {
      const progWithTemplate = { ...draftProgramme, saveAsTemplate: true };
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        programme: progWithTemplate,
      });

      await service.end('SVC-ABC123', 'member-1');
      expect(mockProgrammeSvc.upsertTemplateFromProgramme).toHaveBeenCalledWith(
        progWithTemplate,
      );
    });

    it('closes any still-open pause entry so it is not silently dropped from the report', async () => {
      await service.end('SVC-ABC123', 'member-1');

      expect(qbMock.update).toHaveBeenCalledWith(ServicePauseEntry);
      expect(qbMock.set).toHaveBeenCalledWith({
        resumedAt: expect.any(Date),
      });
      expect(qbMock.where).toHaveBeenCalledWith(
        'session_id = :sid AND resumed_at IS NULL',
        { sid: mockSession.id },
      );
      expect(qbMock.execute).toHaveBeenCalled();
    });
  });

  describe('when a person can start', () => {
    const at = (mins: number) => new Date(Date.now() + mins * 60_000);
    const startWith = (serviceSlot: object, early = false) => {
      mockProgrammeSvc.assertProgrammeIsDraft.mockResolvedValue({
        ...draftProgramme,
        serviceSlot: { name: 'Night Service', event: null, ...serviceSlot },
      });
      return service.start('prog-1', 'member-1', early);
    };

    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockProgrammeSvc.setProgrammeStatus.mockResolvedValue(undefined);
      mockSessionSlotRepo.save.mockResolvedValue([]);
    });

    it('refuses another day, naming the day it can be started', async () => {
      await expect(startWith({ startTime: at(3 * 24 * 60) })).rejects.toThrow(
        /It can be started that day\./,
      );
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('asks to confirm more than 30 minutes early, then starts once confirmed', async () => {
      const startTime = new Date();
      startTime.setHours(23, 30, 0, 0);
      if (startTime.getTime() - Date.now() <= 31 * 60_000) return;
      await expect(startWith({ startTime })).rejects.toThrow(
        /Confirm to start it early\./,
      );
      await expect(startWith({ startTime }, true)).resolves.toBeDefined();
    });

    it('starts at once from 30 minutes before', async () => {
      await expect(startWith({ startTime: at(20) })).resolves.toBeDefined();
    });

    it('refuses a cancelled event, even for the automatic start', async () => {
      mockProgrammeSvc.assertProgrammeIsDraft.mockResolvedValue({
        ...draftProgramme,
        serviceSlot: { startTime: at(0), event: { cancelledAt: new Date() } },
      });
      await expect(service.start('prog-1', null)).rejects.toThrow(
        'This event was cancelled.',
      );
    });

    it('lets the automatic start run without the day check', async () => {
      mockProgrammeSvc.assertProgrammeIsDraft.mockResolvedValue({
        ...draftProgramme,
        serviceSlot: { startTime: at(3 * 24 * 60), event: null },
      });
      await expect(service.start('prog-1', null)).resolves.toBeDefined();
    });
  });

  describe('undoStart', () => {
    beforeEach(() => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockProgrammeSvc.setProgrammeStatus.mockResolvedValue(undefined);
    });
    const live = (
      startedMinsAgo: number,
      status = ServiceSessionStatusEnum.LIVE,
    ) =>
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        status,
        startedAt: new Date(Date.now() - startedMinsAgo * 60_000),
        programme: { id: 'prog-1', serviceSlot: { name: 'Night Service' } },
      });

    it('puts the programme back to ready, clears its keys and leaves one audit line', async () => {
      live(4);
      await service.undoStart('SVC-ABC123', 'member-1');
      expect(mockManager.delete).toHaveBeenCalledWith(expect.anything(), {
        id: 'sess-1',
      });
      expect(mockProgrammeSvc.setProgrammeStatus).toHaveBeenCalledWith(
        'prog-1',
        ServiceProgrammeStatusEnum.DRAFT,
      );
      expect(mockCacheService.del).toHaveBeenCalled();
      expect(mockLiveAlerts.cancel).toHaveBeenCalledWith('SVC-ABC123');
      expect(mockAuditLog.log).toHaveBeenCalledWith(
        'LIVE_SESSION_START_UNDONE',
        expect.objectContaining({
          actorId: 'member-1',
          targetName: 'Night Service',
        }),
      );
    });

    it('refuses after 10 minutes', async () => {
      live(11);
      await expect(service.undoStart('SVC-ABC123', 'member-1')).rejects.toThrow(
        /first 10 minutes/,
      );
      expect(mockManager.delete).not.toHaveBeenCalled();
    });

    it('refuses once the service has ended', async () => {
      live(2, ServiceSessionStatusEnum.COMPLETED);
      await expect(service.undoStart('SVC-ABC123', 'member-1')).rejects.toThrow(
        'This service has already ended.',
      );
    });
  });

  describe('a service left running', () => {
    const times = {
      plannedEndAt: new Date(Date.now() - 25 * 60_000).toISOString(),
      pauseAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      endAt: new Date(Date.now() + 35 * 60_000).toISOString(),
    };
    beforeEach(() => {
      mockSessionRepo.findOne.mockResolvedValue({
        ...mockSession,
        programme: { id: 'prog-1', serviceSlot: { name: 'Night Service' } },
      });
      mockActionEntryRepo.findOne.mockResolvedValue({
        performedByMember: { id: 'starter-1' },
      });
    });

    it('asks whoever started it and the front desk team, once', async () => {
      mockCacheService.get.mockResolvedValue(undefined);
      await expect(service.askStillRunning('SVC-ABC123', times)).resolves.toBe(
        true,
      );
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        expect.objectContaining({ stage: 'ASKED' }),
        expect.any(Number),
      );
      expect(mockDispatch.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          push: expect.objectContaining({
            memberIds: ['starter-1', 'fd-1'],
            vars: expect.objectContaining({
              service_name: 'Night Service',
              minutes: 25,
            }),
          }),
        }),
      );
      mockCacheService.get.mockResolvedValue({ stage: 'ASKED', ...times });
      await expect(service.askStillRunning('SVC-ABC123', times)).resolves.toBe(
        false,
      );
    });

    it('pauses the clock automatically when nobody answered', async () => {
      mockCacheService.get.mockImplementation(async (key: string) =>
        key === 'cache-key' ? undefined : undefined,
      );
      const pause = jest.spyOn(service, 'pause').mockResolvedValue({} as never);
      jest
        .spyOn(service as never, 'getAnchorOrThrow' as never)
        .mockResolvedValue({ isPaused: false } as never);
      await expect(service.autoPause('SVC-ABC123', times)).resolves.toBe(true);
      expect(pause).toHaveBeenCalledWith(
        'SVC-ABC123',
        expect.anything(),
        null,
        'Paused automatically',
      );
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache-key',
        expect.objectContaining({ stage: 'PAUSED' }),
        expect.any(Number),
      );
    });

    it('keep going counts as a change', async () => {
      mockAdminRepo.findOne.mockResolvedValue(validAdmin);
      mockMemberRepo.findOne.mockResolvedValue(mockMember);
      mockActionEntryRepo.create.mockImplementation((v: unknown) => v);
      await service.keepGoing('SVC-ABC123', 'member-1');
      expect(mockActionEntryRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'KEPT_GOING' }),
      );
    });
  });
});
