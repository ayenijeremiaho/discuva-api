import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { TransactionHost } from '@nestjs-cls/transactional';
import { ServiceProgrammeService } from './service-programme.service';
import { ServiceProgramme } from '../entity/service-programme.entity';
import { ServiceProgrammeSlot } from '../entity/service-programme-slot.entity';
import { ServiceProgrammeTemplate } from '../entity/service-programme-template.entity';
import { ServiceSlot } from '../../event/entity/service-slot.entity';
import { Member } from '../../member/entity/member.entity';
import { PushNotificationKey } from '../../notification-catalogue/push-catalogue';
import { Department } from '../../department/entity/department.entity';
import { DepartmentAccessService } from '../../department/service/department-access.service';
import { Admin } from '../../admin/entity/admin.entity';
import { ServiceProgrammeStatusEnum } from '../enum/service-programme-status.enum';
import { ServiceSlotTypeEnum } from '../enum/service-slot-type.enum';
import { UtilityService } from '../../utility/service/utility.service';
import { PdfService } from '../../utility/service/pdf.service';
import { NotificationDispatchService } from '../../utility/service/notification-dispatch.service';
import { EmailCategory } from '../../utility/email-provider/email-category.enum';
import { ChurchTimezoneService } from '../../utility/service/church-timezone.service';

const mockProgrammeQueryBuilder = {
  innerJoinAndSelect: jest.fn().mockReturnThis(),
  leftJoinAndSelect: jest.fn().mockReturnThis(),
  loadRelationCountAndMap: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  orderBy: jest.fn().mockReturnThis(),
  skip: jest.fn().mockReturnThis(),
  take: jest.fn().mockReturnThis(),
  addOrderBy: jest.fn().mockReturnThis(),
  setParameter: jest.fn().mockReturnThis(),
  offset: jest.fn().mockReturnThis(),
  limit: jest.fn().mockReturnThis(),
  getManyAndCount: jest.fn(),
  getOne: jest.fn(),
};

const mockProgrammeRepo = {
  create: jest.fn(),
  save: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn(),
  findAndCount: jest.fn(),
  remove: jest.fn(),
  update: jest.fn(),
  createQueryBuilder: jest.fn(() => mockProgrammeQueryBuilder),
};

const mockSlotConflictQueryBuilder = {
  innerJoinAndSelect: jest.fn().mockReturnThis(),
  leftJoinAndSelect: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  orderBy: jest.fn().mockReturnThis(),
  getOne: jest.fn().mockResolvedValue(undefined),
  getMany: jest.fn().mockResolvedValue([]),
};

const mockSlotRepo = {
  create: jest.fn(),
  save: jest.fn(),
  findOne: jest.fn(),
  remove: jest.fn(),
  createQueryBuilder: jest.fn(() => mockSlotConflictQueryBuilder),
};

const mockTemplateQb = {
  where: jest.fn().mockReturnThis(),
  getOne: jest.fn(),
};
const mockTemplateRepo = {
  createQueryBuilder: jest.fn(() => mockTemplateQb),
  create: jest.fn(),
  save: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn(),
  remove: jest.fn(),
};

const mockServiceSlotRepo = {
  findOne: jest.fn(),
  find: jest.fn(),
};

const mockMemberRepo = {
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
};

const mockManager = {
  remove: jest.fn(),
  create: jest.fn((_e: unknown, data: unknown) => data),
  save: jest.fn((_e: unknown, data: unknown) => Promise.resolve(data)),
};

const mockTxHost = { tx: mockManager };

const mockPdfService = {
  generateProgrammeDraft: jest.fn().mockResolvedValue(Buffer.from('')),
};

const mockNotificationDispatchService = {
  notifyMember: jest.fn().mockResolvedValue(undefined),
};

const mockAdmin = {
  id: 'admin-1',
  member: { firstname: 'Ada' },
} as unknown as Admin;

const mockServiceSlot = { id: 'slot-1', name: 'First Service' };

const draftProgramme = {
  publishedAt: new Date('2026-01-01T00:00:00Z'),
  id: 'prog-1',
  status: ServiceProgrammeStatusEnum.DRAFT,
  saveAsTemplate: false,
  serviceSlot: mockServiceSlot,
  slots: [],
  createdByAdmin: mockAdmin,
};

const liveProgramme = {
  ...draftProgramme,
  id: 'prog-2',
  status: ServiceProgrammeStatusEnum.LIVE,
};

const mockDepartmentRepo = {
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn().mockResolvedValue(null),
};
const mockDepartmentAccessService = {
  findMemberIdsInDepartment: jest.fn().mockResolvedValue([]),
  findHeadOfDepartment: jest.fn().mockResolvedValue(null),
  findDepartmentIdsForMember: jest.fn().mockResolvedValue([]),
};

describe('ServiceProgrammeService', () => {
  let service: ServiceProgrammeService;

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(UtilityService, 'createPaginationResponse').mockReturnValue({
      data: [],
      page: 1,
      limit: 20,
      totalCount: 0,
      totalPages: 0,
    });
    mockManager.remove.mockReset();
    mockManager.create
      .mockReset()
      .mockImplementation((_e: unknown, data: unknown) => data);
    mockManager.save
      .mockReset()
      .mockImplementation((_e: unknown, data: unknown) =>
        Promise.resolve(data),
      );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        {
          provide: ChurchTimezoneService,
          useValue: {
            get: jest.fn().mockResolvedValue('Africa/Lagos'),
            fallback: 'Africa/Lagos',
          },
        },
        ServiceProgrammeService,
        { provide: TransactionHost, useValue: mockTxHost },
        {
          provide: getRepositoryToken(ServiceProgramme),
          useValue: mockProgrammeRepo,
        },
        {
          provide: getRepositoryToken(ServiceProgrammeSlot),
          useValue: mockSlotRepo,
        },
        {
          provide: getRepositoryToken(ServiceProgrammeTemplate),
          useValue: mockTemplateRepo,
        },
        {
          provide: getRepositoryToken(ServiceSlot),
          useValue: mockServiceSlotRepo,
        },
        { provide: getRepositoryToken(Member), useValue: mockMemberRepo },
        {
          provide: getRepositoryToken(Department),
          useValue: mockDepartmentRepo,
        },
        {
          provide: DepartmentAccessService,
          useValue: mockDepartmentAccessService,
        },
        { provide: PdfService, useValue: mockPdfService },
        {
          provide: NotificationDispatchService,
          useValue: mockNotificationDispatchService,
        },
      ],
    }).compile();

    service = module.get<ServiceProgrammeService>(ServiceProgrammeService);
  });

  // ── create ───────────────────────────────────────────────────────────────

  describe('create', () => {
    it('creates a programme for a single service slot', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([mockServiceSlot]);
      mockProgrammeRepo.find
        .mockResolvedValueOnce([]) // no existing conflicts
        .mockResolvedValueOnce([draftProgramme]); // batched reload
      mockProgrammeRepo.create.mockReturnValue([draftProgramme]);
      mockProgrammeRepo.save.mockResolvedValue([draftProgramme]);

      const result = await service.create(
        {
          programmes: [{ serviceSlotId: 'slot-1' }],
          saveAsTemplate: false,
        },
        mockAdmin,
      );

      expect(result).toMatchObject({ id: draftProgramme.id });
      expect(mockProgrammeRepo.save).toHaveBeenCalledWith([draftProgramme]);
    });

    it('throws NotFoundException when a service slot does not exist', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([]); // requested 1, found 0
      await expect(
        service.create(
          { programmes: [{ serviceSlotId: 'slot-x' }] },
          mockAdmin,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ConflictException when a programme already exists for a selected slot', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([mockServiceSlot]);
      mockProgrammeRepo.find.mockResolvedValue([draftProgramme]);
      await expect(
        service.create(
          { programmes: [{ serviceSlotId: 'slot-1' }] },
          mockAdmin,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('creates the full order-of-service in one call when slots are provided', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([mockServiceSlot]);
      mockProgrammeRepo.find
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([draftProgramme]);
      mockProgrammeRepo.create.mockReturnValue([draftProgramme]);
      mockProgrammeRepo.save.mockResolvedValue([draftProgramme]);
      mockSlotRepo.create.mockImplementation((d) => d);
      mockSlotRepo.save.mockImplementation((d) => Promise.resolve(d));

      await service.create(
        {
          programmes: [
            {
              serviceSlotId: 'slot-1',
              slots: [
                { type: ServiceSlotTypeEnum.WORSHIP, allocatedMinutes: 20 },
                { type: ServiceSlotTypeEnum.SPEAKER, allocatedMinutes: 40 },
              ],
            },
          ],
        },
        mockAdmin,
      );

      expect(mockSlotRepo.create).toHaveBeenCalledTimes(2);
      expect(mockSlotRepo.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ position: 0 }),
      );
      expect(mockSlotRepo.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ position: 1 }),
      );
      // Both slots are persisted in a single bulk save, not one per slot.
      expect(mockSlotRepo.save).toHaveBeenCalledTimes(1);
      expect(mockSlotRepo.save).toHaveBeenCalledWith([
        expect.objectContaining({ position: 0 }),
        expect.objectContaining({ position: 1 }),
      ]);
    });

    it('creates one programme per selected slot, each with its own independent slots, and returns an array when multiple are given', async () => {
      const secondSlot = { id: 'slot-2', name: 'Second Service' };
      const secondProgramme = {
        ...draftProgramme,
        id: 'prog-2',
        serviceSlot: secondSlot,
      };

      mockServiceSlotRepo.find.mockResolvedValue([mockServiceSlot, secondSlot]);
      mockProgrammeRepo.find
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([draftProgramme, secondProgramme]);
      mockProgrammeRepo.create.mockReturnValue([
        draftProgramme,
        secondProgramme,
      ]);
      mockProgrammeRepo.save.mockResolvedValue([
        draftProgramme,
        secondProgramme,
      ]);
      mockSlotRepo.create.mockImplementation((d) => d);
      mockSlotRepo.save.mockImplementation((d) => Promise.resolve(d));

      const result = await service.create(
        {
          programmes: [
            {
              serviceSlotId: 'slot-1',
              slots: [
                { type: ServiceSlotTypeEnum.WORSHIP, allocatedMinutes: 20 },
              ],
            },
            { serviceSlotId: 'slot-2' }, // no items — independent from slot-1
          ],
        },
        mockAdmin,
      );

      expect(Array.isArray(result)).toBe(true);
      expect((result as (typeof draftProgramme)[]).map((p) => p.id)).toEqual([
        'prog-1',
        'prog-2',
      ]);
      // Only slot-1's programme got an item created for it.
      expect(mockSlotRepo.create).toHaveBeenCalledTimes(1);
      // One bulk insert for both programmes, not one per programme.
      expect(mockProgrammeRepo.save).toHaveBeenCalledTimes(1);
    });

    it('batches member lookups for all slots across all programmes into a single query', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([mockServiceSlot]);
      mockProgrammeRepo.find
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([draftProgramme]);
      mockProgrammeRepo.create.mockReturnValue([draftProgramme]);
      mockProgrammeRepo.save.mockResolvedValue([draftProgramme]);
      const memberA = { id: 'member-a', firstname: 'A', lastname: 'A' };
      const memberB = { id: 'member-b', firstname: 'B', lastname: 'B' };
      mockMemberRepo.find.mockResolvedValue([memberA, memberB]);
      mockSlotRepo.create.mockImplementation((d) => d);
      mockSlotRepo.save.mockImplementation((d) => Promise.resolve(d));

      await service.create(
        {
          programmes: [
            {
              serviceSlotId: 'slot-1',
              slots: [
                {
                  type: ServiceSlotTypeEnum.WORSHIP,
                  allocatedMinutes: 20,
                  memberId: 'member-a',
                  backupMemberId: 'member-b',
                },
              ],
            },
          ],
        },
        mockAdmin,
      );

      expect(mockMemberRepo.find).toHaveBeenCalledTimes(1);
      expect(mockSlotRepo.save).toHaveBeenCalledWith([
        expect.objectContaining({ member: memberA, backupMember: memberB }),
      ]);
    });

    it('tells nobody when a programme is created, because it starts as a draft', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([mockServiceSlot]);
      mockProgrammeRepo.find
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([draftProgramme]);
      mockProgrammeRepo.create.mockReturnValue([draftProgramme]);
      mockProgrammeRepo.save.mockResolvedValue([draftProgramme]);
      mockMemberRepo.find.mockResolvedValue([
        {
          id: 'member-a',
          firstname: 'A',
          lastname: 'A',
          email: 'a@example.com',
        },
      ]);
      mockSlotRepo.create.mockImplementation((d) => d);
      mockSlotRepo.save.mockImplementation((d) => Promise.resolve(d));

      await service.create(
        {
          programmes: [
            {
              serviceSlotId: 'slot-1',
              slots: [
                {
                  type: ServiceSlotTypeEnum.WORSHIP,
                  allocatedMinutes: 20,
                  memberId: 'member-a',
                },
              ],
            },
          ],
        },
        mockAdmin,
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(
        mockNotificationDispatchService.notifyMember,
      ).not.toHaveBeenCalled();
    });

    describe('publishing', () => {
      const member = {
        id: 'member-a',
        firstname: 'A',
        lastname: 'A',
        email: 'a@example.com',
      };
      const unpublished = (slots: object[]) => ({
        ...draftProgramme,
        publishedAt: null,
        serviceSlot: mockServiceSlot,
        slots,
      });

      beforeEach(() => {
        mockProgrammeRepo.update = jest.fn().mockResolvedValue({});
      });

      it('sends one message per person, however many parts they have', async () => {
        mockProgrammeRepo.find.mockReset();
        mockProgrammeRepo.find.mockResolvedValue([
          unpublished([
            {
              id: 's1',
              type: ServiceSlotTypeEnum.WORSHIP,
              allocatedMinutes: 20,
              member,
            },
            {
              id: 's2',
              type: ServiceSlotTypeEnum.SPEAKER,
              allocatedMinutes: 40,
              member,
            },
          ]),
        ]);
        await expect(service.publish(['prog-1'])).resolves.toEqual({
          published: 1,
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(mockProgrammeRepo.update).toHaveBeenCalled();
        const calls =
          mockNotificationDispatchService.notifyMember.mock.calls.map(
            (c) => c[0],
          );
        const pushes = calls.filter((c) => c.push);
        const emails = calls.filter((c) => c.email);
        expect(pushes).toHaveLength(1);
        expect(pushes[0].push.vars.slot_type).toBe('2 parts');
        expect(emails).toHaveLength(1);
        expect(emails[0].email.data.count).toBe(2);
      });

      it("doesn't tell anyone twice when it's already published", async () => {
        mockProgrammeRepo.find.mockReset();
        mockProgrammeRepo.find.mockResolvedValue([
          { ...unpublished([]), publishedAt: new Date() },
        ]);
        await expect(service.publish(['prog-1'])).resolves.toEqual({
          published: 0,
        });
        expect(
          mockNotificationDispatchService.notifyMember,
        ).not.toHaveBeenCalled();
      });

      it("publishes a day's services together, skipping empty ones", async () => {
        mockProgrammeRepo.find.mockReset();
        const filled = {
          ...unpublished([
            {
              id: 's1',
              type: ServiceSlotTypeEnum.WORSHIP,
              allocatedMinutes: 20,
              member,
            },
          ]),
          id: 'first',
          serviceSlot: {
            ...mockServiceSlot,
            startTime: new Date(),
            name: 'First',
          },
        };
        const second = {
          ...filled,
          id: 'second',
          slots: [
            {
              id: 's2',
              type: ServiceSlotTypeEnum.SPEAKER,
              allocatedMinutes: 40,
              member,
            },
          ],
        };
        const empty = { ...filled, id: 'empty', slots: [] };
        mockProgrammeRepo.find
          .mockResolvedValueOnce([filled, second, empty])
          .mockResolvedValueOnce([filled, second]);
        await expect(service.publishEvent('event-1')).resolves.toEqual({
          published: 2,
        });
        await new Promise((resolve) => setImmediate(resolve));
        const pushes = mockNotificationDispatchService.notifyMember.mock.calls
          .map((c) => c[0])
          .filter((c) => c.push);
        expect(pushes).toHaveLength(1);
        expect(pushes[0].push.vars.slot_type).toBe('2 parts');
      });

      it('refuses to start an unpublished programme', async () => {
        mockProgrammeRepo.findOne.mockResolvedValue(unpublished([]));
        await expect(service.assertProgrammeIsDraft('prog-1')).rejects.toThrow(
          'Publish this programme',
        );
      });

      it('refuses an empty programme', async () => {
        mockProgrammeRepo.find.mockReset();
        mockProgrammeRepo.find.mockResolvedValue([unpublished([])]);
        await expect(service.publish(['prog-1'])).rejects.toThrow(
          'Add at least one item',
        );
      });
    });

    it('throws NotFoundException when a slot references a member that does not exist', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([mockServiceSlot]);
      mockProgrammeRepo.find.mockResolvedValueOnce([]);
      mockProgrammeRepo.create.mockReturnValue([draftProgramme]);
      mockProgrammeRepo.save.mockResolvedValue([draftProgramme]);
      mockMemberRepo.find.mockResolvedValue([]);
      mockSlotRepo.create.mockImplementation((d) => d);

      await expect(
        service.create(
          {
            programmes: [
              {
                serviceSlotId: 'slot-1',
                slots: [
                  {
                    type: ServiceSlotTypeEnum.WORSHIP,
                    allocatedMinutes: 20,
                    memberId: 'missing-member',
                  },
                ],
              },
            ],
          },
          mockAdmin,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('lists the affected slot names in the conflict message', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([mockServiceSlot]);
      mockProgrammeRepo.find.mockResolvedValue([draftProgramme]);
      await expect(
        service.create(
          { programmes: [{ serviceSlotId: 'slot-1' }] },
          mockAdmin,
        ),
      ).rejects.toThrow('First Service');
    });
  });

  // ── findAll ──────────────────────────────────────────────────────────────

  describe('findAll', () => {
    it('returns paginated list', async () => {
      mockProgrammeQueryBuilder.getManyAndCount.mockResolvedValue([
        [{ ...draftProgramme, slotCount: 2 }],
        1,
      ]);
      const result = await service.findAll(1, 20);
      expect(UtilityService.createPaginationResponse).toHaveBeenCalledWith(
        [
          {
            ...draftProgramme,
            slotCount: 2,
            serviceSlotId: 'slot-1',
            serviceSlotName: 'First Service',
            event: null,
            serviceSlotDetail: {
              id: 'slot-1',
              name: 'First Service',
              startTime: undefined,
              endTime: undefined,
            },
          },
        ],
        1,
        20,
        1,
      );
      expect(result.totalCount).toBe(0);
    });

    it('lists today and upcoming soonest first, then past most recent first', async () => {
      mockProgrammeQueryBuilder.getManyAndCount.mockResolvedValue([[], 0]);
      await service.findAll(2, 20);
      expect(mockProgrammeQueryBuilder.orderBy).toHaveBeenCalledWith(
        'CASE WHEN serviceSlot.start_time >= :today THEN 0 ELSE 1 END',
        'ASC',
      );
      expect(mockProgrammeQueryBuilder.addOrderBy).toHaveBeenCalledWith(
        'serviceSlot.start_time',
        'DESC',
      );
      expect(mockProgrammeQueryBuilder.setParameter).toHaveBeenCalledWith(
        'today',
        expect.any(Date),
      );
      expect(mockProgrammeQueryBuilder.offset).toHaveBeenCalledWith(20);
      expect(mockProgrammeQueryBuilder.limit).toHaveBeenCalledWith(20);
    });

    it('throws BadRequestException for page < 1', async () => {
      await expect(service.findAll(0)).rejects.toThrow(BadRequestException);
    });
  });

  // ── findOne ──────────────────────────────────────────────────────────────

  describe('getMyUpcomingAssignments', () => {
    it('returns upcoming slots where the member is primary or backup, flagging isBackup correctly', async () => {
      const upcomingEvent = { name: 'Sunday Service' };
      const upcomingServiceSlot = {
        name: 'First Service',
        startTime: new Date('2026-08-02T09:00:00.000Z'),
        endTime: new Date('2026-08-02T11:00:00.000Z'),
        event: upcomingEvent,
      };
      mockSlotConflictQueryBuilder.getMany.mockResolvedValueOnce([
        {
          id: 'ps-1',
          type: ServiceSlotTypeEnum.SPEAKER,
          topic: 'Faith',
          allocatedMinutes: 30,
          member: { id: 'member-1' },
          programme: {
            id: 'prog-1',
            status: ServiceProgrammeStatusEnum.DRAFT,
            serviceSlot: upcomingServiceSlot,
          },
        },
        {
          id: 'ps-2',
          type: ServiceSlotTypeEnum.WORSHIP,
          topic: null,
          allocatedMinutes: 20,
          member: { id: 'someone-else' },
          programme: {
            id: 'prog-2',
            status: ServiceProgrammeStatusEnum.LIVE,
            serviceSlot: upcomingServiceSlot,
          },
        },
      ]);

      const result = await service.getMyUpcomingAssignments('member-1');
      expect(result).toHaveLength(2);
      expect(result[0].isBackup).toBe(false);
      expect(result[1].isBackup).toBe(true);
      expect(result[0].eventName).toBe('Sunday Service');
    });

    it('returns an empty list when the member has no upcoming assignments', async () => {
      mockSlotConflictQueryBuilder.getMany.mockResolvedValueOnce([]);
      const result = await service.getMyUpcomingAssignments('member-x');
      expect(result).toEqual([]);
    });

    it('includes sessionCode when the programme has gone LIVE, and null when it has not', async () => {
      const serviceSlot = {
        name: 'First Service',
        startTime: new Date('2026-08-02T09:00:00.000Z'),
        endTime: new Date('2026-08-02T11:00:00.000Z'),
        event: { name: 'Sunday Service' },
      };
      mockSlotConflictQueryBuilder.getMany.mockResolvedValueOnce([
        {
          id: 'ps-1',
          type: ServiceSlotTypeEnum.SPEAKER,
          topic: 'Faith',
          allocatedMinutes: 30,
          member: { id: 'member-1' },
          programme: {
            id: 'prog-1',
            status: ServiceProgrammeStatusEnum.LIVE,
            serviceSlot,
            session: { sessionCode: 'ABC123' },
          },
        },
        {
          id: 'ps-2',
          type: ServiceSlotTypeEnum.SPEAKER,
          topic: 'Hope',
          allocatedMinutes: 30,
          member: { id: 'member-1' },
          programme: {
            id: 'prog-2',
            status: ServiceProgrammeStatusEnum.DRAFT,
            serviceSlot,
            session: null,
          },
        },
      ]);

      const result = await service.getMyUpcomingAssignments('member-1');
      expect(result[0].sessionCode).toBe('ABC123');
      expect(result[1].sessionCode).toBeNull();
    });
  });

  describe('getUpcomingForMembers', () => {
    it('builds a filter Postgres can parse: brackets balanced', async () => {
      await service.getUpcomingForMembers();
      const where = mockProgrammeQueryBuilder.where.mock.calls.at(
        -1,
      )?.[0] as string;
      const opens = (where.match(/\(/g) ?? []).length;
      const closes = (where.match(/\)/g) ?? []).length;
      expect(opens).toBe(closes);
    });

    it('returns the programme mapped to member-safe slot views (speaker/backup names only)', async () => {
      mockProgrammeQueryBuilder.getOne.mockResolvedValueOnce({
        id: 'prog-1',
        status: ServiceProgrammeStatusEnum.LIVE,
        serviceSlot: {
          name: 'First Service',
          startTime: new Date('2026-08-02T09:00:00.000Z'),
          endTime: new Date('2026-08-02T11:00:00.000Z'),
          event: { name: 'Sunday Service' },
        },
        session: { sessionCode: 'ABC123' },
        slots: [
          {
            id: 'ps-2',
            position: 1,
            type: ServiceSlotTypeEnum.WORSHIP,
            topic: null,
            allocatedMinutes: 20,
            member: null,
            guestName: 'Guest Worship Leader',
            backupMember: null,
            backupGuestName: null,
          },
          {
            id: 'ps-1',
            position: 0,
            type: ServiceSlotTypeEnum.SPEAKER,
            topic: 'Faith',
            allocatedMinutes: 30,
            member: { firstname: 'Jane', lastname: 'Doe' },
            guestName: null,
            backupMember: { firstname: 'John', lastname: 'Smith' },
            backupGuestName: null,
          },
        ],
      });

      const result = await service.getUpcomingForMembers();

      expect(result).not.toBeNull();
      expect(result?.eventName).toBe('Sunday Service');
      expect(result?.sessionCode).toBe('ABC123');
      // Sorted by position, regardless of array order returned by the query.
      expect(result?.slots.map((s) => s.id)).toEqual(['ps-1', 'ps-2']);
      expect(result?.slots[0]).toEqual(
        expect.objectContaining({
          speakerName: 'Jane Doe',
          backupSpeakerName: 'John Smith',
        }),
      );
      expect(result?.slots[1]).toEqual(
        expect.objectContaining({
          speakerName: 'Guest Worship Leader',
          backupSpeakerName: null,
        }),
      );
      // Never leaks the raw Member row (e.g. email/phone) into the response.
      expect(result?.slots[0]).not.toHaveProperty('member');
    });

    it('returns null when nothing qualifies', async () => {
      mockProgrammeQueryBuilder.getOne.mockResolvedValueOnce(null);
      const result = await service.getUpcomingForMembers();
      expect(result).toBeNull();
    });
  });

  describe('findOne', () => {
    it('returns programme when found', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      const result = await service.findOne('prog-1');
      expect(result).toEqual({
        ...draftProgramme,
        serviceSlotId: 'slot-1',
        serviceSlotName: 'First Service',
        slotCount: 0,
        event: null,
        serviceSlotDetail: {
          id: 'slot-1',
          name: 'First Service',
          startTime: undefined,
          endTime: undefined,
        },
      });
    });

    it('surfaces the parent event and service slot time range for grouping', async () => {
      const timedProgramme = {
        ...draftProgramme,
        serviceSlot: {
          id: 'slot-1',
          name: 'First Service',
          startTime: new Date('2026-07-19T08:00:00.000Z'),
          endTime: new Date('2026-07-19T10:00:00.000Z'),
          event: {
            id: 'event-1',
            name: 'Sunday Gathering',
            eventDate: new Date('2026-07-19'),
          },
        },
      };
      mockProgrammeRepo.findOne.mockResolvedValue(timedProgramme);
      const result = await service.findOne('prog-1');
      expect(result.event).toEqual({
        id: 'event-1',
        name: 'Sunday Gathering',
        eventDate: new Date('2026-07-19'),
        cancelledAt: null,
      });
      expect(result.serviceSlotDetail).toEqual({
        id: 'slot-1',
        name: 'First Service',
        startTime: new Date('2026-07-19T08:00:00.000Z'),
        endTime: new Date('2026-07-19T10:00:00.000Z'),
      });
    });

    it('flattens assigned member/backup member names onto each slot', async () => {
      const programmeWithSlots = {
        ...draftProgramme,
        slots: [
          {
            id: 'slot-a',
            member: { id: 'member-1', firstname: 'Ada', lastname: 'Obi' },
            backupMember: {
              id: 'member-2',
              firstname: 'Ben',
              lastname: 'Uche',
            },
          },
          {
            id: 'slot-b',
            member: null,
            backupMember: null,
          },
        ],
      };
      mockProgrammeRepo.findOne.mockResolvedValue(programmeWithSlots);
      const result = await service.findOne('prog-1');
      expect(result.slots[0]).toEqual(
        expect.objectContaining({
          memberName: 'Ada Obi',
          backupMemberName: 'Ben Uche',
        }),
      );
      expect(result.slots[1]).toEqual(
        expect.objectContaining({ memberName: null, backupMemberName: null }),
      );
    });

    it('throws NotFoundException when programme not found', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(null);
      await expect(service.findOne('prog-x')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── update ───────────────────────────────────────────────────────────────

  describe('update', () => {
    it('updates saveAsTemplate flag', async () => {
      const updated = { ...draftProgramme, saveAsTemplate: true };
      mockProgrammeRepo.findOne.mockResolvedValue({ ...draftProgramme });
      mockProgrammeRepo.save.mockResolvedValue(updated);

      const result = await service.update('prog-1', { saveAsTemplate: true });
      expect(result.saveAsTemplate).toBe(true);
    });

    it('throws NotFoundException when programme not found', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(null);
      await expect(
        service.update('prog-x', { saveAsTemplate: true }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ── remove ───────────────────────────────────────────────────────────────

  describe('remove', () => {
    it('removes a DRAFT programme', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      await service.remove('prog-1');
      expect(mockProgrammeRepo.remove).toHaveBeenCalledWith(draftProgramme);
    });

    it('throws BadRequestException when programme is not DRAFT', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(liveProgramme);
      await expect(service.remove('prog-2')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException when programme not found', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(null);
      await expect(service.remove('prog-x')).rejects.toThrow(NotFoundException);
    });
  });

  // ── addSlot ──────────────────────────────────────────────────────────────

  describe('addSlot', () => {
    const dto = { type: ServiceSlotTypeEnum.SPEAKER, allocatedMinutes: 30 };

    it('appends slot at next position', async () => {
      const progWithSlots = {
        ...draftProgramme,
        slots: [{ position: 0 }, { position: 1 }],
      };
      mockProgrammeRepo.findOne.mockResolvedValue(progWithSlots);
      mockMemberRepo.findOne.mockResolvedValue(null);
      const created = { id: 'new-slot', position: 2, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      const result = await service.addSlot('prog-1', dto);
      expect(mockSlotRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ position: 2 }),
      );
      expect(result.position).toBe(2);
    });

    it('flattens the assigned member name onto the returned slot', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      const assignedMember = {
        id: 'member-1',
        firstname: 'Ada',
        lastname: 'Obi',
        email: 'ada@example.com',
      };
      mockMemberRepo.findOne.mockResolvedValue(assignedMember);
      const created = {
        id: 'new-slot',
        position: 0,
        member: assignedMember,
        ...dto,
      };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      const result = await service.addSlot('prog-1', {
        ...dto,
        memberId: 'member-1',
      });
      expect(result.memberName).toBe('Ada Obi');
    });

    it('sets position to 0 when programme has no slots', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      const created = { id: 'new-slot', position: 0, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      await service.addSlot('prog-1', dto);
      expect(mockSlotRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ position: 0 }),
      );
    });

    it('throws BadRequestException when programme is not DRAFT', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(liveProgramme);
      await expect(service.addSlot('prog-2', dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException when programme not found', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(null);
      await expect(service.addSlot('prog-x', dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws NotFoundException when memberId is provided but member not found', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      mockMemberRepo.findOne.mockResolvedValue(null);
      await expect(
        service.addSlot('prog-1', { ...dto, memberId: 'member-x' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('emails the assigned member when they have an email address', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      const assignedMember = {
        id: 'member-1',
        firstname: 'Ada',
        email: 'ada@example.com',
      };
      mockMemberRepo.findOne.mockResolvedValue(assignedMember);
      const created = { id: 'new-slot', position: 0, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      await service.addSlot('prog-1', { ...dto, memberId: 'member-1' });

      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
          email: expect.objectContaining({
            to: 'ada@example.com',
            template: 'service-slot-assigned',
            data: expect.objectContaining({ memberName: 'Ada' }),
          }),
        }),
      );
    });

    it('also emails the backup member, with the backup-specific subject and template flag', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      const assignedMember = {
        id: 'member-1',
        firstname: 'Ada',
        email: 'ada@example.com',
      };
      const backupMember = {
        id: 'member-2',
        firstname: 'Ben',
        email: 'ben@example.com',
      };
      mockMemberRepo.findOne
        .mockResolvedValueOnce(assignedMember)
        .mockResolvedValueOnce(backupMember);
      const created = { id: 'new-slot', position: 0, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      await service.addSlot('prog-1', {
        ...dto,
        memberId: 'member-1',
        backupMemberId: 'member-2',
      });

      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
          email: expect.objectContaining({
            to: 'ben@example.com',
            subject: expect.stringContaining('Backup'),
            template: 'service-slot-assigned',
            data: expect.objectContaining({
              memberName: 'Ben',
              isBackup: true,
            }),
          }),
        }),
      );
      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
          email: expect.objectContaining({
            to: 'ada@example.com',
            template: 'service-slot-assigned',
            data: expect.objectContaining({
              memberName: 'Ada',
              isBackup: false,
            }),
          }),
        }),
      );
    });

    it('attaches an .ics calendar invite when the service slot has a start/end time', async () => {
      const timedProgramme = {
        ...draftProgramme,
        serviceSlot: {
          ...mockServiceSlot,
          startTime: new Date('2026-08-02T09:00:00.000Z'),
          endTime: new Date('2026-08-02T11:00:00.000Z'),
        },
      };
      mockProgrammeRepo.findOne.mockResolvedValue(timedProgramme);
      const assignedMember = {
        id: 'member-1',
        firstname: 'Ada',
        email: 'ada@example.com',
      };
      mockMemberRepo.findOne.mockResolvedValue(assignedMember);
      const created = { id: 'new-slot', position: 0, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      await service.addSlot('prog-1', { ...dto, memberId: 'member-1' });

      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
          email: expect.objectContaining({
            to: 'ada@example.com',
            template: 'service-slot-assigned',
            data: expect.objectContaining({ memberName: 'Ada' }),
            attachments: [
              expect.objectContaining({ filename: 'service-slot.ics' }),
            ],
          }),
        }),
      );
    });

    it('does not email when the assigned member has no email', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      mockMemberRepo.findOne.mockResolvedValue({
        id: 'member-1',
        firstname: 'Ada',
        email: null,
      });
      const created = { id: 'new-slot', position: 0, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      await service.addSlot('prog-1', { ...dto, memberId: 'member-1' });
      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({ email: undefined }),
      );
    });

    it('dispatches a push notification to the assigned member even when they have no email', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      mockMemberRepo.findOne.mockResolvedValue({
        id: 'member-1',
        firstname: 'Ada',
        email: null,
      });
      const created = { id: 'new-slot', position: 0, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      await service.addSlot('prog-1', { ...dto, memberId: 'member-1' });

      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          push: expect.objectContaining({
            memberIds: ['member-1'],
            idempotencyKey: 'service-slot-assigned:new-slot:member-1',
          }),
        }),
      );
    });

    it('includes the formatted service date and time in both the email data and the push body', async () => {
      const timedProgramme = {
        ...draftProgramme,
        serviceSlot: {
          ...mockServiceSlot,
          startTime: new Date('2026-08-02T09:00:00.000Z'),
          endTime: new Date('2026-08-02T11:00:00.000Z'),
        },
      };
      mockProgrammeRepo.findOne.mockResolvedValue(timedProgramme);
      const assignedMember = {
        id: 'member-1',
        firstname: 'Ada',
        email: 'ada@example.com',
      };
      mockMemberRepo.findOne.mockResolvedValue(assignedMember);
      const created = { id: 'new-slot', position: 0, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      await service.addSlot('prog-1', { ...dto, memberId: 'member-1' });

      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          email: expect.objectContaining({
            to: 'ada@example.com',
            template: 'service-slot-assigned',
            data: expect.objectContaining({
              serviceDate: expect.stringContaining('2026'),
              serviceTime: expect.stringContaining('–'),
            }),
          }),
          push: expect.objectContaining({
            key: 'SERVICE_SLOT_ASSIGNED',
            vars: expect.objectContaining({
              when: expect.stringContaining('2026'),
            }),
          }),
        }),
      );
    });

    it('returns a conflictWarning when the member has an overlapping slot elsewhere', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      const assignedMember = {
        id: 'member-1',
        firstname: 'Ada',
        lastname: 'Lovelace',
        email: 'ada@example.com',
      };
      mockMemberRepo.findOne.mockResolvedValue(assignedMember);
      const created = { id: 'new-slot', position: 0, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);
      mockSlotConflictQueryBuilder.getOne.mockResolvedValueOnce({
        id: 'other-slot',
        programme: {
          serviceSlot: { name: 'Second Service', event: { name: 'Sunday' } },
        },
      });

      const result = await service.addSlot('prog-1', {
        ...dto,
        memberId: 'member-1',
      });
      expect(result.conflictWarning).toContain('Ada Lovelace');
      expect(result.conflictWarning).toContain('Sunday');
    });

    it('does not set conflictWarning when there is no overlapping slot', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      const assignedMember = {
        id: 'member-1',
        firstname: 'Ada',
        email: 'ada@example.com',
      };
      mockMemberRepo.findOne.mockResolvedValue(assignedMember);
      const created = { id: 'new-slot', position: 0, ...dto };
      mockSlotRepo.create.mockReturnValue(created);
      mockSlotRepo.save.mockResolvedValue(created);

      const result = await service.addSlot('prog-1', {
        ...dto,
        memberId: 'member-1',
      });
      expect(result.conflictWarning).toBeUndefined();
    });
  });

  // ── updateSlot ───────────────────────────────────────────────────────────

  describe('updateSlot', () => {
    const baseSlot = {
      id: 'slot-1',
      type: ServiceSlotTypeEnum.SPEAKER,
      topic: 'Opening',
      allocatedMinutes: 15,
      member: null,
      backupMember: null,
      programme: draftProgramme,
    };

    it('emails the newly assigned member', async () => {
      mockSlotRepo.findOne.mockResolvedValue({ ...baseSlot });
      const assignedMember = {
        id: 'member-1',
        firstname: 'Ada',
        email: 'ada@example.com',
      };
      mockMemberRepo.findOne.mockResolvedValue(assignedMember);
      mockSlotRepo.save.mockImplementation((s) => Promise.resolve(s));

      await service.updateSlot('prog-1', 'slot-1', { memberId: 'member-1' });

      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
          email: expect.objectContaining({
            to: 'ada@example.com',
            template: 'service-slot-assigned',
            data: expect.objectContaining({ memberName: 'Ada' }),
          }),
        }),
      );
    });

    it('emails the newly assigned backup member', async () => {
      mockSlotRepo.findOne.mockResolvedValue({ ...baseSlot });
      const backupMember = {
        id: 'member-2',
        firstname: 'Ben',
        email: 'ben@example.com',
      };
      mockMemberRepo.findOne.mockResolvedValue(backupMember);
      mockSlotRepo.save.mockImplementation((s) => Promise.resolve(s));

      await service.updateSlot('prog-1', 'slot-1', {
        backupMemberId: 'member-2',
      });
      await new Promise(setImmediate);

      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
          email: expect.objectContaining({
            to: 'ben@example.com',
            subject: expect.stringContaining('Backup'),
            template: 'service-slot-assigned',
            data: expect.objectContaining({
              memberName: 'Ben',
              isBackup: true,
            }),
          }),
        }),
      );
    });

    it('does not re-email the backup when the backup member is unchanged', async () => {
      const existingBackup = {
        id: 'member-2',
        firstname: 'Ben',
        email: 'ben@example.com',
      };
      mockSlotRepo.findOne.mockResolvedValue({
        ...baseSlot,
        backupMember: existingBackup,
      });
      mockMemberRepo.findOne.mockResolvedValue(existingBackup);
      mockSlotRepo.save.mockImplementation((s) => Promise.resolve(s));

      await service.updateSlot('prog-1', 'slot-1', {
        backupMemberId: 'member-2',
        topic: 'Updated',
      });

      expect(
        mockNotificationDispatchService.notifyMember,
      ).not.toHaveBeenCalled();
    });

    it('does not re-email when the member is unchanged', async () => {
      const existingMember = {
        id: 'member-1',
        firstname: 'Ada',
        email: 'ada@example.com',
      };
      mockSlotRepo.findOne.mockResolvedValue({
        ...baseSlot,
        member: existingMember,
      });
      mockSlotRepo.save.mockImplementation((s) => Promise.resolve(s));

      await service.updateSlot('prog-1', 'slot-1', { topic: 'Updated Topic' });
      expect(
        mockNotificationDispatchService.notifyMember,
      ).not.toHaveBeenCalled();
    });

    it('does not email when the slot is cleared to no member', async () => {
      const existingMember = {
        id: 'member-1',
        firstname: 'Ada',
        email: 'ada@example.com',
      };
      mockSlotRepo.findOne.mockResolvedValue({
        ...baseSlot,
        member: existingMember,
      });
      mockSlotRepo.save.mockImplementation((s) => Promise.resolve(s));

      await service.updateSlot('prog-1', 'slot-1', { memberId: null });
      expect(
        mockNotificationDispatchService.notifyMember,
      ).not.toHaveBeenCalled();
    });

    it('returns a conflictWarning when the newly assigned member overlaps another slot', async () => {
      mockSlotRepo.findOne.mockResolvedValue({ ...baseSlot });
      const assignedMember = {
        id: 'member-1',
        firstname: 'Ada',
        lastname: 'Lovelace',
        email: 'ada@example.com',
      };
      mockMemberRepo.findOne.mockResolvedValue(assignedMember);
      mockSlotRepo.save.mockImplementation((s) => Promise.resolve(s));
      mockSlotConflictQueryBuilder.getOne.mockResolvedValueOnce({
        id: 'other-slot',
        programme: { serviceSlot: { name: 'Second Service', event: null } },
      });

      const result = await service.updateSlot('prog-1', 'slot-1', {
        memberId: 'member-1',
      });
      expect(result.conflictWarning).toContain('Ada Lovelace');
    });

    it('does not check for conflicts when the member is unchanged', async () => {
      const existingMember = {
        id: 'member-1',
        firstname: 'Ada',
        email: 'ada@example.com',
      };
      mockSlotRepo.findOne.mockResolvedValue({
        ...baseSlot,
        member: existingMember,
      });
      mockSlotRepo.save.mockImplementation((s) => Promise.resolve(s));

      const result = await service.updateSlot('prog-1', 'slot-1', {
        topic: 'Updated Topic',
      });
      expect(mockSlotRepo.createQueryBuilder).not.toHaveBeenCalled();
      expect(result.conflictWarning).toBeUndefined();
    });

    it('throws BadRequestException when programme is not DRAFT', async () => {
      mockSlotRepo.findOne.mockResolvedValue({
        ...baseSlot,
        programme: liveProgramme,
      });
      await expect(
        service.updateSlot('prog-2', 'slot-1', { topic: 'x' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when slot not found', async () => {
      mockSlotRepo.findOne.mockResolvedValue(null);
      await expect(
        service.updateSlot('prog-1', 'slot-x', { topic: 'x' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ── reorderSlots ─────────────────────────────────────────────────────────

  describe('reorderSlots', () => {
    const slotA = { id: 'sa', position: 0 };
    const slotB = { id: 'sb', position: 1 };

    it('reorders slots and saves updated positions', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue({
        ...draftProgramme,
        slots: [slotA, slotB],
      });
      mockSlotRepo.save.mockResolvedValue([
        { ...slotB, position: 0 },
        { ...slotA, position: 1 },
      ]);

      await service.reorderSlots('prog-1', {
        slots: [{ id: 'sb' }, { id: 'sa' }],
      });
      expect(mockSlotRepo.save).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'sb', position: 0 }),
          expect.objectContaining({ id: 'sa', position: 1 }),
        ]),
      );
    });

    it('throws BadRequestException when slot IDs do not match programme slots', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue({
        ...draftProgramme,
        slots: [slotA, slotB],
      });
      await expect(
        service.reorderSlots('prog-1', {
          slots: [{ id: 'sa' }, { id: 'unknown' }],
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── removeSlot ───────────────────────────────────────────────────────────

  describe('removeSlot', () => {
    it('removes a slot from a DRAFT programme', async () => {
      const slot = { id: 'slot-a', programme: draftProgramme };
      mockSlotRepo.findOne.mockResolvedValue(slot);
      await service.removeSlot('prog-1', 'slot-a');
      expect(mockSlotRepo.remove).toHaveBeenCalledWith(slot);
    });

    it('throws BadRequestException when programme is LIVE', async () => {
      mockSlotRepo.findOne.mockResolvedValue({
        id: 'slot-a',
        programme: liveProgramme,
      });
      await expect(service.removeSlot('prog-2', 'slot-a')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException when slot not found', async () => {
      mockSlotRepo.findOne.mockResolvedValue(null);
      await expect(service.removeSlot('prog-1', 'slot-x')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── upsertTemplateFromProgramme ───────────────────────────────────────────

  describe('upsertTemplateFromProgramme', () => {
    const progWithSlots = {
      ...draftProgramme,
      serviceSlot: { name: 'First Service' },
      slots: [
        {
          position: 0,
          type: ServiceSlotTypeEnum.SPEAKER,
          topic: 'Opening',
          allocatedMinutes: 10,
        },
        {
          position: 1,
          type: ServiceSlotTypeEnum.BREAK,
          topic: null,
          allocatedMinutes: 5,
        },
      ],
    } as any;

    it('creates a new template when none exists for the slot name', async () => {
      mockTemplateRepo.findOne.mockResolvedValue(null);
      const created = { id: 'tpl-1' };
      mockTemplateRepo.create.mockReturnValue(created);
      mockTemplateRepo.save.mockResolvedValue(created);

      await service.upsertTemplateFromProgramme(progWithSlots);
      expect(mockTemplateRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'First Service',
          serviceSlotName: 'First Service',
        }),
      );
      expect(mockTemplateRepo.save).toHaveBeenCalledWith(created);
    });

    it('updates existing template when one exists for the slot name', async () => {
      const existingTemplate = { id: 'tpl-1', slots: [], createdFrom: null };
      mockTemplateRepo.findOne.mockResolvedValue(existingTemplate);
      mockTemplateRepo.save.mockResolvedValue({
        ...existingTemplate,
        slots: progWithSlots.slots,
      });

      await service.upsertTemplateFromProgramme(progWithSlots);
      expect(mockTemplateRepo.create).not.toHaveBeenCalled();
      expect(mockTemplateRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'tpl-1', createdFrom: progWithSlots }),
      );
    });
  });

  // ── findAllTemplates / removeTemplate ─────────────────────────────────────

  describe('findAllTemplates', () => {
    it('returns all templates ordered by name', async () => {
      const templates = [{ id: 'tpl-1', name: 'First Service' }];
      mockTemplateRepo.find.mockResolvedValue(templates);
      const result = await service.findAllTemplates();
      expect(result).toEqual(templates);
    });
  });

  describe('removeTemplate', () => {
    it('removes template when found', async () => {
      const template = { id: 'tpl-1', name: 'First Service' };
      mockTemplateRepo.findOne.mockResolvedValue(template);
      await service.removeTemplate('tpl-1');
      expect(mockTemplateRepo.remove).toHaveBeenCalledWith(template);
    });

    it('throws NotFoundException when template not found', async () => {
      mockTemplateRepo.findOne.mockResolvedValue(null);
      await expect(service.removeTemplate('tpl-x')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── findStartableDraftProgrammesForEvent ──────────────────────────────────

  describe('findStartableDraftProgrammesForEvent', () => {
    it('returns only DRAFT programmes that have at least one slot', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([
        mockServiceSlot,
        { id: 'slot-2', name: 'Second Service' },
      ]);
      mockProgrammeRepo.find.mockResolvedValue([
        { ...draftProgramme, id: 'prog-1', slots: [{ id: 'ps-1' }] },
        { ...draftProgramme, id: 'prog-2', slots: [] },
        { ...liveProgramme, id: 'prog-3', slots: [{ id: 'ps-3' }] },
      ]);

      const result =
        await service.findStartableDraftProgrammesForEvent('event-1');
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('prog-1');
    });

    it('throws NotFoundException when the event has no service slots', async () => {
      mockServiceSlotRepo.find.mockResolvedValue([]);
      await expect(
        service.findStartableDraftProgrammesForEvent('event-x'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('applyTemplate', () => {
    it('throws NotFoundException when the programme does not exist', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(null);
      await expect(service.applyTemplate('prog-x', 'tpl-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws BadRequestException when the programme is not DRAFT', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(liveProgramme);
      await expect(service.applyTemplate('prog-2', 'tpl-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException when the template does not exist', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue({
        ...draftProgramme,
        slots: [],
      });
      mockTemplateRepo.findOne.mockResolvedValue(null);
      await expect(service.applyTemplate('prog-1', 'tpl-x')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('removes existing slots, creates the template slots, and saves the programme', async () => {
      const existingSlot = { id: 'ps-old' };
      const programme = { ...draftProgramme, slots: [existingSlot] };
      mockProgrammeRepo.findOne.mockResolvedValue(programme);
      mockTemplateRepo.findOne.mockResolvedValue({
        id: 'tpl-1',
        slots: [
          {
            position: 0,
            type: ServiceSlotTypeEnum.WORSHIP,
            topic: 'Opening',
            allocatedMinutes: 5,
          },
          {
            position: 1,
            type: ServiceSlotTypeEnum.SPEAKER,
            topic: 'Message',
            allocatedMinutes: 30,
          },
        ],
      });
      const result = await service.applyTemplate('prog-1', 'tpl-1');

      expect(mockManager.remove).toHaveBeenCalledWith(ServiceProgrammeSlot, [
        existingSlot,
      ]);
      expect(mockManager.save).toHaveBeenCalledWith(
        ServiceProgrammeSlot,
        expect.arrayContaining([
          expect.objectContaining({ topic: 'Opening' }),
          expect.objectContaining({ topic: 'Message' }),
        ]),
      );
      expect(result.slots).toHaveLength(2);
    });

    it('skips removing slots when the programme has none yet', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue({
        ...draftProgramme,
        slots: [],
      });
      mockTemplateRepo.findOne.mockResolvedValue({ id: 'tpl-1', slots: [] });

      await service.applyTemplate('prog-1', 'tpl-1');

      expect(mockManager.remove).not.toHaveBeenCalled();
    });
  });

  describe('department slots', () => {
    const choir = { id: 'dept-choir', name: 'Choir' };
    const dto = { type: ServiceSlotTypeEnum.WORSHIP, allocatedMinutes: 20 };
    const flush = () => new Promise((resolve) => setImmediate(resolve));

    beforeEach(() => {
      mockDepartmentRepo.findOne.mockResolvedValue(choir);
      mockDepartmentAccessService.findMemberIdsInDepartment.mockResolvedValue([
        'm-1',
        'm-2',
      ]);
      mockDepartmentAccessService.findHeadOfDepartment.mockResolvedValue({
        id: 'm-hod',
        firstname: 'Hilda',
        lastname: 'O',
        email: 'hilda@example.com',
      });
      mockSlotRepo.create.mockImplementation((v) => v);
      mockSlotRepo.save.mockImplementation((v) =>
        Promise.resolve({ id: 'slot-d', ...v }),
      );
    });

    it('gives a slot to a department, pushing every member and emailing only the HOD', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);

      const result = await service.addSlot('prog-1', {
        ...dto,
        departmentId: 'dept-choir',
      });
      await flush();

      expect(result.departmentName).toBe('Choir');
      const call =
        mockNotificationDispatchService.notifyMember.mock.calls[0][0];
      expect(call.email).toEqual(
        expect.objectContaining({
          to: 'hilda@example.com',
          recipientMemberId: 'm-hod',
          subject: expect.stringContaining('Choir is on the programme'),
        }),
      );
      expect(call.push.memberIds.sort()).toEqual(['m-1', 'm-2', 'm-hod']);
      expect(call.push.key).toBe(
        PushNotificationKey.SERVICE_SLOT_TEAM_ASSIGNED,
      );
      expect(call.push.vars.department_name).toBe('Choir');
    });

    it('looks a department up once when it holds several slots in one programme', async () => {
      mockProgrammeRepo.update = jest.fn().mockResolvedValue({});
      mockProgrammeRepo.find.mockReset();
      mockProgrammeRepo.find.mockResolvedValue([
        {
          ...draftProgramme,
          publishedAt: null,
          serviceSlot: mockServiceSlot,
          slots: [
            {
              id: 's1',
              department: choir,
              type: 'WORSHIP',
              allocatedMinutes: 10,
            },
            {
              id: 's2',
              department: choir,
              type: 'WORSHIP',
              allocatedMinutes: 10,
            },
          ],
        },
      ]);

      await service.publish(['prog-1']);
      await flush();

      expect(
        mockDepartmentAccessService.findMemberIdsInDepartment,
      ).toHaveBeenCalledTimes(1);
      expect(
        mockNotificationDispatchService.notifyMember,
      ).toHaveBeenCalledTimes(2);
    });

    it('rejects a slot given to both a person and a department', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      mockMemberRepo.findOne.mockResolvedValue({ id: 'member-1' });

      await expect(
        service.addSlot('prog-1', {
          ...dto,
          memberId: 'member-1',
          departmentId: 'dept-choir',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockSlotRepo.save).not.toHaveBeenCalled();
    });

    it('404s for an unknown department', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(draftProgramme);
      mockDepartmentRepo.findOne.mockResolvedValue(null);

      await expect(
        service.addSlot('prog-1', { ...dto, departmentId: 'dept-x' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('switching a slot from a person to a department clears the person and notifies the team', async () => {
      mockSlotRepo.findOne.mockResolvedValue({
        id: 'slot-1',
        type: ServiceSlotTypeEnum.WORSHIP,
        allocatedMinutes: 20,
        member: { id: 'member-1', firstname: 'Ada' },
        guestName: null,
        department: null,
        backupMember: null,
        backupDepartment: null,
        programme: draftProgramme,
      });
      mockSlotRepo.save.mockImplementation((v) => Promise.resolve(v));

      const result = await service.updateSlot('prog-1', 'slot-1', {
        departmentId: 'dept-choir',
      });
      await flush();

      expect(result.member).toBeNull();
      expect(result.departmentName).toBe('Choir');
      expect(mockNotificationDispatchService.notifyMember).toHaveBeenCalledWith(
        expect.objectContaining({
          push: expect.objectContaining({
            key: PushNotificationKey.SERVICE_SLOT_TEAM_ASSIGNED,
          }),
        }),
      );
    });

    it('does not re-notify the department when it is unchanged', async () => {
      mockSlotRepo.findOne.mockResolvedValue({
        id: 'slot-1',
        type: ServiceSlotTypeEnum.WORSHIP,
        allocatedMinutes: 20,
        member: null,
        department: choir,
        backupMember: null,
        backupDepartment: null,
        programme: draftProgramme,
      });
      mockSlotRepo.save.mockImplementation((v) => Promise.resolve(v));

      await service.updateSlot('prog-1', 'slot-1', {
        departmentId: 'dept-choir',
        allocatedMinutes: 25,
      });
      await flush();

      expect(
        mockNotificationDispatchService.notifyMember,
      ).not.toHaveBeenCalled();
    });

    it("shows a department slot in a member's assignments, labelled with the department", async () => {
      mockDepartmentAccessService.findDepartmentIdsForMember.mockResolvedValue([
        'dept-choir',
      ]);
      mockSlotConflictQueryBuilder.getMany.mockResolvedValueOnce([
        {
          id: 'ps-1',
          type: ServiceSlotTypeEnum.WORSHIP,
          topic: null,
          allocatedMinutes: 20,
          member: null,
          department: choir,
          programme: {
            id: 'prog-1',
            status: ServiceProgrammeStatusEnum.DRAFT,
            serviceSlot: mockServiceSlot,
          },
        },
      ]);

      const result = await service.getMyUpcomingAssignments('member-9');

      expect(mockSlotConflictQueryBuilder.where).toHaveBeenCalledWith(
        expect.stringContaining('slot.department_id IN (:...departmentIds)'),
        { memberId: 'member-9', departmentIds: ['dept-choir'] },
      );
      expect(result[0]).toEqual(
        expect.objectContaining({
          isBackup: false,
          asDepartment: { id: 'dept-choir', name: 'Choir' },
        }),
      );
    });

    it('keeps the department when saving a template and restores it when applying', async () => {
      mockTemplateRepo.findOne.mockResolvedValueOnce(null);
      mockTemplateRepo.create.mockImplementation((v) => v);
      await service.upsertTemplateFromProgramme({
        ...draftProgramme,
        slots: [
          {
            position: 0,
            type: ServiceSlotTypeEnum.WORSHIP,
            topic: null,
            allocatedMinutes: 20,
            department: choir,
          },
        ],
      } as never);
      expect(mockTemplateRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          slots: [expect.objectContaining({ departmentId: 'dept-choir' })],
        }),
      );

      mockProgrammeRepo.findOne.mockResolvedValue({
        ...draftProgramme,
        slots: [],
      });
      mockTemplateRepo.findOne.mockResolvedValue({
        id: 'tpl-1',
        slots: [
          {
            position: 0,
            type: ServiceSlotTypeEnum.WORSHIP,
            topic: null,
            allocatedMinutes: 20,
            departmentId: 'dept-choir',
          },
        ],
      });
      mockDepartmentRepo.find.mockResolvedValue([choir]);

      await service.applyTemplate('prog-1', 'tpl-1');

      expect(mockManager.create).toHaveBeenCalledWith(
        ServiceProgrammeSlot,
        expect.objectContaining({ department: choir }),
      );
    });
  });

  describe('createDraftsFromTemplates', () => {
    const choir = { id: 'dept-choir', name: 'Choir' };

    it('builds a quiet draft for each service with a matching template, keeping department slots', async () => {
      mockTemplateRepo.find.mockResolvedValue([
        {
          serviceSlotName: 'First Service',
          slots: [
            {
              position: 0,
              type: ServiceSlotTypeEnum.WORSHIP,
              topic: 'Praise & Worship',
              allocatedMinutes: 20,
              departmentId: 'dept-choir',
            },
            {
              position: 1,
              type: ServiceSlotTypeEnum.SPEAKER,
              topic: 'Sermon',
              allocatedMinutes: 40,
            },
          ],
        },
      ]);
      mockProgrammeRepo.find.mockResolvedValue([]);
      mockDepartmentRepo.find.mockResolvedValue([choir]);
      mockProgrammeRepo.create.mockImplementation((v) => v);
      mockSlotRepo.create.mockImplementation((v) => v);
      mockProgrammeRepo.save.mockImplementation((v) => Promise.resolve(v));

      const result = await service.createDraftsFromTemplates([
        { id: 'ss-1', name: 'first service ' },
        { id: 'ss-2', name: 'Youth Service' },
      ] as never);

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(
        expect.objectContaining({
          serviceSlot: expect.objectContaining({ id: 'ss-1' }),
          createdByAdmin: null,
          slots: [
            expect.objectContaining({
              topic: 'Praise & Worship',
              department: choir,
            }),
            expect.objectContaining({ topic: 'Sermon', department: null }),
          ],
        }),
      );
      expect(
        mockNotificationDispatchService.notifyMember,
      ).not.toHaveBeenCalled();
    });

    it('leaves services that already have a programme alone', async () => {
      mockTemplateRepo.find.mockResolvedValue([
        {
          serviceSlotName: 'First Service',
          slots: [
            {
              position: 0,
              type: ServiceSlotTypeEnum.SPEAKER,
              topic: null,
              allocatedMinutes: 30,
            },
          ],
        },
      ]);
      mockProgrammeRepo.find.mockResolvedValue([
        { serviceSlot: { id: 'ss-1' } },
      ]);

      const result = await service.createDraftsFromTemplates([
        { id: 'ss-1', name: 'First Service' },
      ] as never);

      expect(result).toEqual([]);
      expect(mockProgrammeRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('saveAsNamedTemplate', () => {
    const programme = {
      id: 'p1',
      serviceSlot: { name: 'First Service' },
      slots: [
        {
          position: 3,
          type: 'SPEAKER',
          topic: 'Sermon',
          allocatedMinutes: 40,
          department: null,
          member: { id: 'm1' },
        },
        {
          position: 1,
          type: 'WORSHIP',
          topic: 'Praise',
          allocatedMinutes: 20,
          department: { id: 'd1' },
        },
      ],
    };

    it('saves the order now, without people, under the given name', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(programme);
      mockTemplateQb.getOne.mockResolvedValue(null);
      mockTemplateRepo.create.mockImplementation((x) => x);
      mockTemplateRepo.save.mockImplementation((x) =>
        Promise.resolve({ id: 't1', ...x }),
      );

      await expect(
        service.saveAsNamedTemplate('p1', 'Standard Sunday'),
      ).resolves.toEqual({
        id: 't1',
        name: 'Standard Sunday',
        replaced: false,
      });
      expect(mockTemplateRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          slots: [
            {
              position: 0,
              type: 'WORSHIP',
              topic: 'Praise',
              allocatedMinutes: 20,
              departmentId: 'd1',
            },
            {
              position: 1,
              type: 'SPEAKER',
              topic: 'Sermon',
              allocatedMinutes: 40,
              departmentId: null,
            },
          ],
        }),
      );
    });

    it('replaces a template with the same name', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue(programme);
      mockTemplateQb.getOne.mockResolvedValue({
        id: 't9',
        name: 'Standard Sunday',
        slots: [],
      });
      mockTemplateRepo.save.mockImplementation((x) => Promise.resolve(x));
      await expect(
        service.saveAsNamedTemplate('p1', 'standard sunday'),
      ).resolves.toEqual({
        id: 't9',
        name: 'Standard Sunday',
        replaced: true,
      });
    });

    it('needs at least one item', async () => {
      mockProgrammeRepo.findOne.mockResolvedValue({ ...programme, slots: [] });
      await expect(service.saveAsNamedTemplate('p1', 'Empty')).rejects.toThrow(
        'Add at least one item',
      );
    });
  });
});
