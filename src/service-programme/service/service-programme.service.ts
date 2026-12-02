import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, IsNull } from 'typeorm';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { ServiceProgramme } from '../entity/service-programme.entity';
import { ServiceProgrammeSlot } from '../entity/service-programme-slot.entity';
import {
  ServiceProgrammeTemplate,
  TemplateProgrammeSlot,
} from '../entity/service-programme-template.entity';
import { ServiceSlot } from '../../event/entity/service-slot.entity';
import { Member } from '../../member/entity/member.entity';
import { Department } from '../../department/entity/department.entity';
import { DepartmentAccessService } from '../../department/service/department-access.service';
import { Admin } from '../../admin/entity/admin.entity';
import { CreateServiceProgrammeDto } from '../dto/create-service-programme.dto';
import { UpdateServiceProgrammeDto } from '../dto/update-service-programme.dto';
import { CreateServiceProgrammeSlotDto } from '../dto/create-service-programme-slot.dto';
import { UpdateServiceProgrammeSlotDto } from '../dto/update-service-programme-slot.dto';
import { ReorderProgrammeSlotsDto } from '../dto/reorder-programme-slots.dto';
import { ServiceProgrammeStatusEnum } from '../enum/service-programme-status.enum';
import {
  ServiceSlotTypeEnum,
  ServiceSlotTypeLabels,
} from '../enum/service-slot-type.enum';
import { PaginationResponseDto } from '../../utility/dto/pagination-response.dto';
import { UtilityService } from '../../utility/service/utility.service';
import { PdfService } from '../../utility/service/pdf.service';
import {
  NotificationDispatchService,
  NotifyMemberEmail,
} from '../../utility/service/notification-dispatch.service';
import { EmailCategory } from '../../utility/email-provider/email-category.enum';
import { buildIcsEvent } from '../../utility/util/ics-builder';
import {
  withMemberNames,
  withMemberNamesList,
  ServiceProgrammeSlotWithNames,
} from '../util/slot-display';
import { PushNotificationKey } from '../../notification-catalogue/push-catalogue';
import { ChurchTimezoneService } from '../../utility/service/church-timezone.service';

export type ServiceProgrammeWithSummary = ServiceProgramme & {
  serviceSlotId?: string;
  serviceSlotName?: string;
  slotCount: number;
  event?: {
    id: string;
    name: string;
    eventDate: Date;
    cancelledAt: Date | null;
  } | null;
  serviceSlotDetail?: {
    id: string;
    name: string;
    startTime: Date;
    endTime: Date;
  } | null;
};

export interface MyAssignment {
  slotId: string;
  programmeId: string;
  eventName: string | null;
  serviceSlotName: string;
  startTime: Date;
  endTime: Date;
  type: ServiceSlotTypeEnum;
  topic: string | null;
  allocatedMinutes: number;
  isBackup: boolean;
  // Set when the caller has this slot through their department rather than personally.
  asDepartment: { id: string; name: string } | null;
  programmeStatus: ServiceProgrammeStatusEnum;
  // Only populated once the programme has actually gone LIVE — this is what
  // the frontend needs to poll GET /service-session/:code/my-status.
  sessionCode: string | null;
}

export interface UpcomingProgrammeSlotView {
  id: string;
  position: number;
  type: ServiceSlotTypeEnum;
  topic: string | null;
  allocatedMinutes: number;
  // memberName ?? guestName ?? department name — never the raw Member row (email/phone etc.),
  // since this is returned to any authenticated member, not just admins.
  speakerName: string | null;
  backupSpeakerName: string | null;
  // Set when a whole department has the slot (speakerName is then the department's name).
  departmentName: string | null;
}

export interface UpcomingProgrammeView {
  programmeId: string;
  eventName: string | null;
  serviceSlotName: string;
  startTime: Date;
  endTime: Date;
  status: ServiceProgrammeStatusEnum;
  // Only populated once LIVE — lets the frontend link straight into the
  // existing running-order view (GET /service-session/:code/my-status) for
  // whoever has their own slot in it, same as MyAssignment.sessionCode.
  sessionCode: string | null;
  slots: UpcomingProgrammeSlotView[];
}

function slotAssignmentPush(
  line: {
    serviceSlotName: string;
    slotType: string;
    serviceDate?: string | null;
    serviceTime?: string | null;
  },
  isBackup: boolean,
) {
  let when = '';
  if (line.serviceDate) when += ` on ${line.serviceDate}`;
  if (line.serviceDate && line.serviceTime) when += ` at ${line.serviceTime}`;
  return {
    key: isBackup
      ? PushNotificationKey.SERVICE_SLOT_BACKUP
      : PushNotificationKey.SERVICE_SLOT_ASSIGNED,
    vars: {
      service_name: line.serviceSlotName,
      slot_type: line.slotType,
      when,
    },
  };
}

interface DepartmentAudience {
  memberIds: string[];
  hod: Awaited<ReturnType<DepartmentAccessService['findHeadOfDepartment']>>;
}

// How the caller is on a slot: personally beats via their department, and primary beats backup.
export function myPartIn(
  slot: Pick<
    ServiceProgrammeSlot,
    'member' | 'backupMember' | 'department' | 'backupDepartment'
  >,
  memberId: string,
  departmentIds: string[],
): { isBackup: boolean; asDepartment: { id: string; name: string } | null } {
  const inDept = (d: Department | null | undefined) =>
    !!d && departmentIds.includes(d.id);
  if (slot.member?.id === memberId)
    return { isBackup: false, asDepartment: null };
  if (inDept(slot.department)) {
    return {
      isBackup: false,
      asDepartment: { id: slot.department!.id, name: slot.department!.name },
    };
  }
  if (slot.backupMember?.id === memberId) {
    return { isBackup: true, asDepartment: null };
  }
  if (inDept(slot.backupDepartment)) {
    return {
      isBackup: true,
      asDepartment: {
        id: slot.backupDepartment!.id,
        name: slot.backupDepartment!.name,
      },
    };
  }
  return { isBackup: true, asDepartment: null };
}

// A department can't share a slot with a person — one or the other.
function assertSingleAssignee(slot: ServiceProgrammeSlot): void {
  if (slot.department && (slot.member || slot.guestName)) {
    throw new BadRequestException(
      'A slot can be taken by a member, a guest or a department — choose one',
    );
  }
  if (slot.backupDepartment && (slot.backupMember || slot.backupGuestName)) {
    throw new BadRequestException(
      'The backup can be a member, a guest or a department — choose one',
    );
  }
}

@Injectable()
export class ServiceProgrammeService {
  constructor(
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
    @InjectRepository(ServiceProgramme)
    private readonly programmeRepo: Repository<ServiceProgramme>,
    @InjectRepository(ServiceProgrammeSlot)
    private readonly slotRepo: Repository<ServiceProgrammeSlot>,
    @InjectRepository(ServiceProgrammeTemplate)
    private readonly templateRepo: Repository<ServiceProgrammeTemplate>,
    @InjectRepository(ServiceSlot)
    private readonly serviceSlotRepo: Repository<ServiceSlot>,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(Department)
    private readonly departmentRepo: Repository<Department>,
    private readonly pdfService: PdfService,
    private readonly notificationDispatchService: NotificationDispatchService,
    private readonly departmentAccessService: DepartmentAccessService,
    private readonly churchTimezone: ChurchTimezoneService,
  ) {}

  private readonly logger = new Logger(ServiceProgrammeService.name);

  async create(
    dto: CreateServiceProgrammeDto,
    // Null when a planner builds it from the member app without an admin account.
    admin: Admin | null,
  ): Promise<ServiceProgrammeWithSummary | ServiceProgrammeWithSummary[]> {
    const serviceSlotIds = dto.programmes.map((p) => p.serviceSlotId);

    const serviceSlots = await this.serviceSlotRepo.find({
      where: { id: In(serviceSlotIds) },
      relations: ['event'],
    });
    if (serviceSlots.length !== serviceSlotIds.length) {
      throw new NotFoundException('One or more service slots not found');
    }
    const serviceSlotById = new Map(serviceSlots.map((s) => [s.id, s]));

    const existing = await this.programmeRepo.find({
      where: { serviceSlot: { id: In(serviceSlotIds) } },
      relations: ['serviceSlot'],
    });
    if (existing.length > 0) {
      const names = existing.map((p) => p.serviceSlot.name).join(', ');
      throw new ConflictException(`A programme already exists for: ${names}`);
    }

    const programmes = this.programmeRepo.create(
      dto.programmes.map((item) => ({
        serviceSlot: serviceSlotById.get(item.serviceSlotId),
        saveAsTemplate: dto.saveAsTemplate ?? false,
        createdByAdmin: admin,
      })),
    );
    const savedProgrammes = await this.programmeRepo.save(programmes);
    savedProgrammes.forEach((saved, index) => {
      this.logger.log(
        `Programme ${saved.id} created for slot ${dto.programmes[index].serviceSlotId} by ${admin ? `admin ${admin.id}` : 'a planner'}`,
      );
    });

    const memberIds = new Set<string>();
    for (const item of dto.programmes) {
      for (const slotDto of item.slots ?? []) {
        if (slotDto.memberId) memberIds.add(slotDto.memberId);
        if (slotDto.backupMemberId) memberIds.add(slotDto.backupMemberId);
      }
    }
    const members = memberIds.size
      ? await this.memberRepo.find({ where: { id: In([...memberIds]) } })
      : [];
    const memberById = new Map(members.map((m) => [m.id, m]));

    const departmentIds = new Set<string>();
    for (const item of dto.programmes) {
      for (const slotDto of item.slots ?? []) {
        if (slotDto.departmentId) departmentIds.add(slotDto.departmentId);
        if (slotDto.backupDepartmentId)
          departmentIds.add(slotDto.backupDepartmentId);
      }
    }
    const departments = departmentIds.size
      ? await this.departmentRepo.find({
          where: { id: In([...departmentIds]) },
        })
      : [];
    const departmentById = new Map(departments.map((d) => [d.id, d]));

    const slotsToSave: ServiceProgrammeSlot[] = [];
    dto.programmes.forEach((item, programmeIndex) => {
      const saved = savedProgrammes[programmeIndex];
      (item.slots ?? []).forEach((slotDto, position) => {
        const member = slotDto.memberId
          ? memberById.get(slotDto.memberId)
          : null;
        if (slotDto.memberId && !member) {
          throw new NotFoundException('Member not found');
        }
        const backupMember = slotDto.backupMemberId
          ? memberById.get(slotDto.backupMemberId)
          : null;
        if (slotDto.backupMemberId && !backupMember) {
          throw new NotFoundException('Backup member not found');
        }
        const department = slotDto.departmentId
          ? departmentById.get(slotDto.departmentId)
          : null;
        if (slotDto.departmentId && !department) {
          throw new NotFoundException('Department not found');
        }
        const backupDepartment = slotDto.backupDepartmentId
          ? departmentById.get(slotDto.backupDepartmentId)
          : null;
        if (slotDto.backupDepartmentId && !backupDepartment) {
          throw new NotFoundException('Backup department not found');
        }
        const slot = this.slotRepo.create({
          programme: saved,
          position,
          type: slotDto.type,
          topic: slotDto.topic ?? null,
          member: member ?? null,
          guestName: slotDto.guestName ?? null,
          department: department ?? null,
          backupMember: backupMember ?? null,
          backupGuestName: slotDto.backupGuestName ?? null,
          backupDepartment: backupDepartment ?? null,
          allocatedMinutes: slotDto.allocatedMinutes,
        });
        assertSingleAssignee(slot);
        slotsToSave.push(slot);
      });
      if (item.slots?.length) {
        this.logger.log(
          `${item.slots.length} slot(s) added to programme ${saved.id} at creation`,
        );
      }
    });

    const savedSlots = slotsToSave.length
      ? await this.slotRepo.save(slotsToSave)
      : [];

    // A new programme is a draft, so nobody hears about it until it's published.
    const summaries = await this.findManyWithSummary(
      savedProgrammes.map((p) => p.id),
    );
    const results = savedProgrammes.map((p) => summaries.get(p.id));

    return results.length === 1 ? results[0] : results;
  }

  async findAll(
    page = 1,
    limit = 20,
  ): Promise<PaginationResponseDto<ServiceProgramme>> {
    if (page < 1) throw new BadRequestException('Page must be greater than 0');

    const [data, total] = await this.programmeRepo
      .createQueryBuilder('programme')
      .leftJoinAndSelect('programme.serviceSlot', 'serviceSlot')
      .leftJoinAndSelect('serviceSlot.event', 'event')
      .leftJoinAndSelect('programme.createdByAdmin', 'createdByAdmin')
      .leftJoinAndSelect('createdByAdmin.member', 'member')
      .loadRelationCountAndMap('programme.slotCount', 'programme.slots')
      // Today and upcoming first, soonest first; then past ones, most recent first.
      .orderBy(
        'CASE WHEN serviceSlot.start_time >= :today THEN 0 ELSE 1 END',
        'ASC',
      )
      .addOrderBy(
        'CASE WHEN serviceSlot.start_time >= :today THEN serviceSlot.start_time END',
        'ASC',
      )
      .addOrderBy('serviceSlot.start_time', 'DESC')
      .addOrderBy('programme.id', 'ASC')
      .setParameter('today', await this.startOfChurchDay())
      // Every join is to-one, so rows are already one per programme.
      .offset((page - 1) * limit)
      .limit(limit)
      .getManyAndCount();

    return UtilityService.createPaginationResponse(
      data.map((p) =>
        this.withServiceSlotSummary(
          p,
          (p as unknown as { slotCount: number }).slotCount,
        ),
      ),
      page,
      limit,
      total,
    );
  }

  // A member's own upcoming slots across every not-yet-completed programme,
  // whether they're the primary assignee or the backup — the "what am I
  // doing this month" view a member/worker has no other way to see today
  // (currently the only signal is a one-off assignment email).
  async getMyUpcomingAssignments(memberId: string): Promise<MyAssignment[]> {
    const departmentIds =
      await this.departmentAccessService.findDepartmentIdsForMember(memberId);
    const teamClause = departmentIds.length
      ? ' OR slot.department_id IN (:...departmentIds) OR slot.backup_department_id IN (:...departmentIds)'
      : '';
    const slots = await this.slotRepo
      .createQueryBuilder('slot')
      .innerJoinAndSelect('slot.programme', 'programme')
      .innerJoinAndSelect('programme.serviceSlot', 'serviceSlot')
      .leftJoinAndSelect('serviceSlot.event', 'event')
      .leftJoinAndSelect('slot.member', 'member')
      .leftJoinAndSelect('slot.department', 'department')
      .leftJoinAndSelect('slot.backupDepartment', 'backupDepartment')
      .leftJoinAndSelect('programme.session', 'session')
      .where(
        `(slot.member_id = :memberId OR slot.backup_member_id = :memberId${teamClause})`,
        { memberId, departmentIds },
      )
      .andWhere('serviceSlot.start_time >= :now', { now: new Date() })
      .andWhere('programme.publishedAt IS NOT NULL')
      .andWhere('programme.status IN (:...statuses)', {
        statuses: [
          ServiceProgrammeStatusEnum.DRAFT,
          ServiceProgrammeStatusEnum.LIVE,
        ],
      })
      .orderBy('serviceSlot.start_time', 'ASC')
      .getMany();

    return slots.map((slot) => ({
      slotId: slot.id,
      programmeId: slot.programme.id,
      eventName: slot.programme.serviceSlot.event?.name ?? null,
      serviceSlotName: slot.programme.serviceSlot.name,
      startTime: slot.programme.serviceSlot.startTime,
      endTime: slot.programme.serviceSlot.endTime,
      type: slot.type,
      topic: slot.topic,
      allocatedMinutes: slot.allocatedMinutes,
      ...myPartIn(slot, memberId, departmentIds),
      programmeStatus: slot.programme.status,
      sessionCode: slot.programme.session?.sessionCode ?? null,
    }));
  }

  // The general "order of service" view — every member, not just whoever
  // has a slot in it (that narrower view is getMyUpcomingAssignments
  // above). A LIVE programme always qualifies regardless of its scheduled
  // start time (a service running long shouldn't vanish from view just
  // because the clock passed its original start), a DRAFT one only while
  // still upcoming. Returns null when nothing qualifies rather than 404ing
  // — "no service scheduled right now" is a normal state, not an error.
  // Member-safe by construction: slots map to speakerName/backupSpeakerName
  // strings only, never the raw Member row.
  async getUpcomingForMembers(): Promise<UpcomingProgrammeView | null> {
    const programme = await this.programmeRepo
      .createQueryBuilder('programme')
      .innerJoinAndSelect('programme.serviceSlot', 'serviceSlot')
      .leftJoinAndSelect('serviceSlot.event', 'event')
      .leftJoinAndSelect('programme.session', 'session')
      .leftJoinAndSelect('programme.slots', 'slots')
      .leftJoinAndSelect('slots.member', 'member')
      .leftJoinAndSelect('slots.backupMember', 'backupMember')
      .leftJoinAndSelect('slots.department', 'department')
      .leftJoinAndSelect('slots.backupDepartment', 'backupDepartment')
      .where(
        `programme.publishedAt IS NOT NULL AND (programme.status = :live OR (programme.status = :draft AND serviceSlot.start_time >= :now))`,
        {
          live: ServiceProgrammeStatusEnum.LIVE,
          draft: ServiceProgrammeStatusEnum.DRAFT,
          now: new Date(),
        },
      )
      .orderBy('serviceSlot.start_time', 'ASC')
      .getOne();

    if (!programme) return null;

    const slots = withMemberNamesList(
      [...programme.slots].sort((a, b) => a.position - b.position),
    );

    return {
      programmeId: programme.id,
      eventName: programme.serviceSlot.event?.name ?? null,
      serviceSlotName: programme.serviceSlot.name,
      startTime: programme.serviceSlot.startTime,
      endTime: programme.serviceSlot.endTime,
      status: programme.status,
      sessionCode: programme.session?.sessionCode ?? null,
      slots: slots.map((slot) => ({
        id: slot.id,
        position: slot.position,
        type: slot.type,
        topic: slot.topic,
        allocatedMinutes: slot.allocatedMinutes,
        speakerName:
          slot.memberName ?? slot.guestName ?? slot.departmentName ?? null,
        backupSpeakerName:
          slot.backupMemberName ??
          slot.backupGuestName ??
          slot.backupDepartmentName ??
          null,
        departmentName: slot.departmentName ?? null,
      })),
    };
  }

  async findOne(id: string): Promise<ServiceProgrammeWithSummary> {
    const programme = await this.programmeRepo.findOne({
      where: { id },
      relations: [
        'serviceSlot',
        'serviceSlot.event',
        'createdByAdmin',
        'createdByAdmin.member',
        'slots',
        'slots.member',
        'slots.backupMember',
        'slots.department',
        'slots.backupDepartment',
      ],
      order: { slots: { position: 'ASC' } },
    });
    if (!programme) throw new NotFoundException('Programme not found');
    return this.withServiceSlotSummary(programme);
  }

  // Batched sibling of findOne() — used by create() so a multi-programme
  // request re-fetches all of its programmes in one query instead of one
  // round trip per programme.
  private async findManyWithSummary(
    ids: string[],
  ): Promise<Map<string, ServiceProgrammeWithSummary>> {
    const programmes = await this.programmeRepo.find({
      where: { id: In(ids) },
      relations: [
        'serviceSlot',
        'serviceSlot.event',
        'createdByAdmin',
        'createdByAdmin.member',
        'slots',
        'slots.member',
        'slots.backupMember',
        'slots.department',
        'slots.backupDepartment',
      ],
      order: { slots: { position: 'ASC' } },
    });
    return new Map(
      programmes.map((p) => [p.id, this.withServiceSlotSummary(p)]),
    );
  }

  // `serviceSlot` is a relation object; the admin frontend renders flat
  // serviceSlotId/serviceSlotName/slotCount fields, so derive them here.
  // `event`/`serviceSlotTime` are also surfaced structurally (not just baked
  // into the serviceSlotName string) so the frontend can group programmes by
  // their parent event instead of treating every slot as unrelated.
  private withServiceSlotSummary(
    programme: ServiceProgramme,
    slotCount?: number,
  ): ServiceProgrammeWithSummary {
    return {
      ...programme,
      serviceSlotId: programme.serviceSlot?.id,
      serviceSlotName: programme.serviceSlot
        ? [programme.serviceSlot.event?.name, programme.serviceSlot.name]
            .filter(Boolean)
            .join(' — ')
        : undefined,
      slotCount: slotCount ?? programme.slots?.length ?? 0,
      event: programme.serviceSlot?.event
        ? {
            id: programme.serviceSlot.event.id,
            name: programme.serviceSlot.event.name,
            eventDate: programme.serviceSlot.event.eventDate,
            cancelledAt: programme.serviceSlot.event.cancelledAt ?? null,
          }
        : null,
      serviceSlotDetail: programme.serviceSlot
        ? {
            id: programme.serviceSlot.id,
            name: programme.serviceSlot.name,
            startTime: programme.serviceSlot.startTime,
            endTime: programme.serviceSlot.endTime,
          }
        : null,
      slots: programme.slots
        ? withMemberNamesList(programme.slots)
        : programme.slots,
    };
  }

  async update(
    id: string,
    dto: UpdateServiceProgrammeDto,
  ): Promise<ServiceProgramme> {
    const programme = await this.programmeRepo.findOne({ where: { id } });
    if (!programme) throw new NotFoundException('Programme not found');
    Object.assign(programme, dto);
    const saved = await this.programmeRepo.save(programme);
    this.logger.log(`Programme ${id} updated`);
    return saved;
  }

  async remove(id: string): Promise<void> {
    const programme = await this.programmeRepo.findOne({ where: { id } });
    if (!programme) throw new NotFoundException('Programme not found');
    if (programme.status !== ServiceProgrammeStatusEnum.DRAFT) {
      throw new BadRequestException('Only DRAFT programmes can be deleted');
    }
    await this.programmeRepo.remove(programme);
    this.logger.log(`Programme ${id} deleted`);
  }

  async addSlot(
    programmeId: string,
    dto: CreateServiceProgrammeSlotDto,
  ): Promise<ServiceProgrammeSlotWithNames & { conflictWarning?: string }> {
    const programme = await this.programmeRepo.findOne({
      where: { id: programmeId },
      relations: ['slots', 'serviceSlot', 'serviceSlot.event'],
    });
    if (!programme) throw new NotFoundException('Programme not found');
    if (programme.status !== ServiceProgrammeStatusEnum.DRAFT) {
      throw new BadRequestException(
        'Slots can only be added to DRAFT programmes',
      );
    }

    const nextPosition =
      programme.slots.length > 0
        ? Math.max(...programme.slots.map((s) => s.position)) + 1
        : 0;

    return this.createSlotForProgramme(programme, dto, nextPosition);
  }

  // Shared by addSlot() (one item, appended to an existing draft) and
  // create() (the full order-of-service, batched at creation time) so both
  // paths resolve members/notify/conflict-check identically.
  private async createSlotForProgramme(
    programme: ServiceProgramme,
    dto: CreateServiceProgrammeSlotDto,
    position: number,
  ): Promise<ServiceProgrammeSlotWithNames & { conflictWarning?: string }> {
    const member = dto.memberId
      ? await this.memberRepo.findOne({ where: { id: dto.memberId } })
      : null;
    if (dto.memberId && !member)
      throw new NotFoundException('Member not found');

    const backupMember = dto.backupMemberId
      ? await this.memberRepo.findOne({ where: { id: dto.backupMemberId } })
      : null;
    if (dto.backupMemberId && !backupMember)
      throw new NotFoundException('Backup member not found');

    const department = await this.findDepartment(dto.departmentId);
    const backupDepartment = await this.findDepartment(
      dto.backupDepartmentId,
      'Backup department not found',
    );

    const slot = this.slotRepo.create({
      programme,
      position,
      type: dto.type,
      topic: dto.topic ?? null,
      member: member ?? null,
      guestName: dto.guestName ?? null,
      department,
      backupMember: backupMember ?? null,
      backupGuestName: dto.backupGuestName ?? null,
      backupDepartment,
      allocatedMinutes: dto.allocatedMinutes,
    });
    assertSingleAssignee(slot);
    const saved = await this.slotRepo.save(slot);
    this.logger.log(
      `Slot added to programme ${programme.id} at position ${position}`,
    );

    if (programme.publishedAt) {
      if (member) this.notifySlotAssignment(member, programme, saved);
      if (backupMember) {
        this.notifySlotAssignment(backupMember, programme, saved, true);
      }
      if (department) {
        this.notifyDepartmentAssignment(department, programme, saved);
      }
      if (backupDepartment) {
        this.notifyDepartmentAssignment(
          backupDepartment,
          programme,
          saved,
          true,
        );
      }
    }

    const conflictWarning = member
      ? await this.findMemberConflictWarning(member, programme)
      : undefined;

    const result = withMemberNames(saved);
    return conflictWarning ? { ...result, conflictWarning } : result;
  }

  async updateSlot(
    programmeId: string,
    slotId: string,
    dto: UpdateServiceProgrammeSlotDto,
  ): Promise<ServiceProgrammeSlotWithNames & { conflictWarning?: string }> {
    const slot = await this.slotRepo.findOne({
      where: { id: slotId, programme: { id: programmeId } },
      relations: [
        'programme',
        'programme.serviceSlot',
        'programme.serviceSlot.event',
        'member',
        'backupMember',
        'department',
        'backupDepartment',
      ],
    });
    if (!slot) throw new NotFoundException('Slot not found');
    if (slot.programme.status !== ServiceProgrammeStatusEnum.DRAFT) {
      throw new BadRequestException(
        'Slots can only be edited on DRAFT programmes',
      );
    }

    const previousMemberId = slot.member?.id ?? null;
    const previousBackupMemberId = slot.backupMember?.id ?? null;
    const previousDepartmentId = slot.department?.id ?? null;
    const previousBackupDepartmentId = slot.backupDepartment?.id ?? null;

    if (dto.memberId !== undefined) {
      slot.member = dto.memberId
        ? await this.memberRepo.findOne({ where: { id: dto.memberId } })
        : null;
    }
    if (dto.backupMemberId !== undefined) {
      slot.backupMember = dto.backupMemberId
        ? await this.memberRepo.findOne({ where: { id: dto.backupMemberId } })
        : null;
    }

    this.applySlotFields(slot, dto);
    await this.applyDepartmentFields(slot, dto);
    assertSingleAssignee(slot);

    const saved = await this.slotRepo.save(slot);
    this.logger.log(`Slot ${slotId} updated on programme ${programmeId}`);

    const isNewAssignment =
      dto.memberId !== undefined &&
      saved.member &&
      saved.member.id !== previousMemberId;

    const announced = !!slot.programme.publishedAt;
    if (isNewAssignment && announced) {
      this.notifySlotAssignment(saved.member, slot.programme, saved);
    }

    const isNewBackupAssignment =
      dto.backupMemberId !== undefined &&
      saved.backupMember &&
      saved.backupMember.id !== previousBackupMemberId;

    if (isNewBackupAssignment && announced) {
      this.notifySlotAssignment(
        saved.backupMember,
        slot.programme,
        saved,
        true,
      );
    }

    if (
      announced &&
      saved.department &&
      saved.department.id !== previousDepartmentId
    ) {
      this.notifyDepartmentAssignment(saved.department, slot.programme, saved);
    }
    if (
      announced &&
      saved.backupDepartment &&
      saved.backupDepartment.id !== previousBackupDepartmentId
    ) {
      this.notifyDepartmentAssignment(
        saved.backupDepartment,
        slot.programme,
        saved,
        true,
      );
    }

    const conflictWarning = isNewAssignment
      ? await this.findMemberConflictWarning(saved.member, slot.programme)
      : undefined;

    const result = withMemberNames(saved);
    return conflictWarning ? { ...result, conflictWarning } : result;
  }

  private async findDepartment(
    id: string | null | undefined,
    notFound = 'Department not found',
  ): Promise<Department | null> {
    if (!id) return null;
    const department = await this.departmentRepo.findOne({ where: { id } });
    if (!department) throw new NotFoundException(notFound);
    return department;
  }

  // Switching a slot to a department clears the person on it, and vice versa; sending both is a 400.
  private async applyDepartmentFields(
    slot: ServiceProgrammeSlot,
    dto: UpdateServiceProgrammeSlotDto,
  ): Promise<void> {
    if (dto.departmentId !== undefined) {
      slot.department = await this.findDepartment(dto.departmentId);
      if (slot.department && !dto.memberId && !dto.guestName) {
        slot.member = null;
        slot.guestName = null;
      }
    } else if (dto.memberId || dto.guestName) {
      slot.department = null;
    }
    if (dto.backupDepartmentId !== undefined) {
      slot.backupDepartment = await this.findDepartment(
        dto.backupDepartmentId,
        'Backup department not found',
      );
      if (
        slot.backupDepartment &&
        !dto.backupMemberId &&
        !dto.backupGuestName
      ) {
        slot.backupMember = null;
        slot.backupGuestName = null;
      }
    } else if (dto.backupMemberId || dto.backupGuestName) {
      slot.backupDepartment = null;
    }
  }

  private applySlotFields(
    slot: ServiceProgrammeSlot,
    dto: UpdateServiceProgrammeSlotDto,
  ): void {
    if (dto.type !== undefined) slot.type = dto.type;
    if (dto.topic !== undefined) slot.topic = dto.topic ?? null;
    if (dto.guestName !== undefined) slot.guestName = dto.guestName ?? null;
    if (dto.backupGuestName !== undefined)
      slot.backupGuestName = dto.backupGuestName ?? null;
    if (dto.allocatedMinutes !== undefined)
      slot.allocatedMinutes = dto.allocatedMinutes;
  }

  // Non-blocking check: does this member already have a slot in a different
  // programme whose service time overlaps this one? Same-programme double
  // duty (e.g. worship lead + offering) is intentionally not flagged.
  private async findMemberConflictWarning(
    member: Member,
    programme: ServiceProgramme,
  ): Promise<string | undefined> {
    if (!programme.serviceSlot) return undefined;

    const conflict = await this.slotRepo
      .createQueryBuilder('slot')
      .innerJoinAndSelect('slot.programme', 'conflictProgramme')
      .innerJoinAndSelect(
        'conflictProgramme.serviceSlot',
        'conflictServiceSlot',
      )
      .leftJoinAndSelect('conflictServiceSlot.event', 'conflictEvent')
      .where('slot.member_id = :memberId', { memberId: member.id })
      .andWhere('conflictProgramme.id != :programmeId', {
        programmeId: programme.id,
      })
      .andWhere('conflictServiceSlot.start_time < :endTime', {
        endTime: programme.serviceSlot.endTime,
      })
      .andWhere('conflictServiceSlot.end_time > :startTime', {
        startTime: programme.serviceSlot.startTime,
      })
      .getOne();

    if (!conflict) return undefined;

    const conflictSlotName = [
      conflict.programme?.serviceSlot?.event?.name,
      conflict.programme?.serviceSlot?.name,
    ]
      .filter(Boolean)
      .join(' — ');
    const suffix = conflictSlotName ? `: ${conflictSlotName}` : '';
    return `${member.firstname} ${member.lastname} is already assigned to an overlapping service${suffix}.`;
  }

  private fmtAssignmentDate(date: Date, timeZone: string): string {
    return new Date(date).toLocaleDateString('en-GB', {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      timeZone,
    });
  }

  private fmtAssignmentTime(date: Date, timeZone: string): string {
    return new Date(date).toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone,
    });
  }

  private async startOfChurchDay(now = new Date()): Promise<Date> {
    const timeZone = await this.resolveTimezone();
    return fromZonedTime(
      `${formatInTimeZone(now, timeZone, 'yyyy-MM-dd')}T00:00:00`,
      timeZone,
    );
  }

  private resolveTimezone(): Promise<string> {
    return this.churchTimezone.get().catch(() => this.churchTimezone.fallback);
  }

  // Pure data shape for one slot assignment — shared by notifySlotAssignment
  // (one email per assignment, used by addSlot/updateSlot) and
  // notifyBulkSlotAssignments (one email covering several assignments at
  // once, used by create()) so both compute serviceSlotName/date/time
  // identically rather than duplicating the logic.
  private buildAssignmentLine(
    programme: ServiceProgramme,
    slot: ServiceProgrammeSlot,
    isBackup: boolean,
    timeZone: string,
  ): {
    serviceSlotName: string;
    slotType: string;
    topic: string;
    allocatedMinutes: number;
    isBackup: boolean;
    serviceDate: string;
    serviceTime: string;
  } {
    const serviceSlotName = programme.serviceSlot
      ? [programme.serviceSlot.event?.name, programme.serviceSlot.name]
          .filter(Boolean)
          .join(' — ')
      : 'the service';
    const serviceDate = programme.serviceSlot?.startTime
      ? this.fmtAssignmentDate(programme.serviceSlot.startTime, timeZone)
      : '';
    const serviceTime =
      programme.serviceSlot?.startTime && programme.serviceSlot?.endTime
        ? `${this.fmtAssignmentTime(programme.serviceSlot.startTime, timeZone)} – ${this.fmtAssignmentTime(programme.serviceSlot.endTime, timeZone)}`
        : '';
    return {
      serviceSlotName,
      slotType: ServiceSlotTypeLabels[slot.type] ?? slot.type,
      topic: slot.topic ?? '',
      allocatedMinutes: slot.allocatedMinutes,
      isBackup,
      serviceDate,
      serviceTime,
    };
  }

  // Fire-and-forget notification when a member is assigned a service-programme
  // slot — both an email (guests, no member record, never reach here) and a
  // push notification, since a member may have one channel but not the other
  // (no email on file, or never granted push permission) and neither should
  // block the other.
  private async notifySlotAssignment(
    member: Member,
    programme: ServiceProgramme,
    slot: ServiceProgrammeSlot,
    isBackup = false,
  ): Promise<void> {
    const timeZone = await this.resolveTimezone();
    const line = this.buildAssignmentLine(programme, slot, isBackup, timeZone);
    const { serviceSlotName, slotType, serviceDate, serviceTime } = line;

    const subject = isBackup
      ? `You're the Backup for: ${serviceSlotName}`
      : `You've Been Added to the Programme: ${serviceSlotName}`;

    const templateData = {
      memberName: member.firstname,
      serviceSlotName,
      slotType,
      topic: slot.topic ?? '',
      allocatedMinutes: slot.allocatedMinutes,
      isBackup,
      serviceDate,
      serviceTime,
    };

    let email: NotifyMemberEmail | undefined;
    if (member.email) {
      if (programme.serviceSlot?.startTime && programme.serviceSlot?.endTime) {
        const topicSuffix = slot.topic ? `: ${slot.topic}` : '';
        const ics = buildIcsEvent({
          uid: `${slot.id}@service-programme`,
          startTime: programme.serviceSlot.startTime,
          endTime: programme.serviceSlot.endTime,
          summary: `${slotType}${topicSuffix} — ${serviceSlotName}`,
          description: `You're assigned to ${slotType} for ${serviceSlotName}.`,
        });
        email = {
          to: member.email,
          subject,
          template: 'service-slot-assigned',
          data: templateData,
          attachments: [{ filename: 'service-slot.ics', content: ics }],
        };
      } else {
        email = {
          to: member.email,
          subject,
          template: 'service-slot-assigned',
          data: templateData,
        };
      }
    }

    this.notificationDispatchService.notifyMember({
      category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
      email,
      push: {
        memberIds: [member.id],
        ...slotAssignmentPush(line, isBackup),
        idempotencyKey: `service-slot-assigned:${slot.id}:${member.id}`,
      },
    });
  }

  // One push to the whole department; the email goes only to the HOD as the team's contact.
  // Shared across one request so a department holding several slots is looked up once.
  private departmentAudience(
    departmentId: string,
    cache?: Map<string, Promise<DepartmentAudience>>,
  ): Promise<DepartmentAudience> {
    const cached = cache?.get(departmentId);
    if (cached) return cached;
    const audience = Promise.all([
      this.departmentAccessService.findMemberIdsInDepartment(departmentId),
      this.departmentAccessService.findHeadOfDepartment(departmentId),
    ]).then(([memberIds, hod]) => ({ memberIds, hod }));
    cache?.set(departmentId, audience);
    return audience;
  }

  private async notifyDepartmentAssignment(
    department: Department,
    programme: ServiceProgramme,
    slot: ServiceProgrammeSlot,
    isBackup = false,
    audiences?: Map<string, Promise<DepartmentAudience>>,
  ): Promise<void> {
    try {
      const { memberIds, hod } = await this.departmentAudience(
        department.id,
        audiences,
      );
      const recipients = new Set(memberIds);
      if (hod) recipients.add(hod.id);
      if (!recipients.size) return;

      const line = this.buildAssignmentLine(
        programme,
        slot,
        isBackup,
        await this.resolveTimezone(),
      );
      const { serviceSlotName, slotType, serviceDate, serviceTime } = line;
      let when = '';
      if (serviceDate) when += ` on ${serviceDate}`;
      if (serviceDate && serviceTime) when += ` at ${serviceTime}`;

      const email: NotifyMemberEmail | undefined = hod?.email
        ? {
            to: hod.email,
            recipientMemberId: hod.id,
            subject: isBackup
              ? `${department.name} is the backup for: ${serviceSlotName}`
              : `${department.name} is on the programme: ${serviceSlotName}`,
            template: 'service-slot-assigned',
            data: {
              memberName: hod.firstname,
              serviceSlotName,
              slotType: `${slotType} (${department.name})`,
              topic: slot.topic ?? '',
              allocatedMinutes: slot.allocatedMinutes,
              isBackup,
              serviceDate,
              serviceTime,
            },
          }
        : undefined;

      this.notificationDispatchService.notifyMember({
        category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
        email,
        push: {
          memberIds: [...recipients],
          key: PushNotificationKey.SERVICE_SLOT_TEAM_ASSIGNED,
          vars: {
            department_name: department.name,
            slot_type: isBackup ? `${slotType} (backup)` : slotType,
            service_name: serviceSlotName,
            when,
          },
          idempotencyKey: `service-slot-team-assigned:${slot.id}:${department.id}:${isBackup ? 'backup' : 'primary'}`,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Could not notify ${department.name} of slot ${slot.id}: ${(err as Error).message}`,
      );
    }
  }

  // create() can assign the same member to several parts of the order of
  // service in one request — group by member and send ONE email listing
  // every part they've been assigned, instead of notifySlotAssignment's one
  // email per part. Push notifications are unaffected (still one per
  // assignment, same idempotencyKey shape as notifySlotAssignment) — only
  // the email is consolidated. addSlot/updateSlot build a DRAFT programme
  // one slot at a time across separate requests, so they keep using
  // notifySlotAssignment unchanged; batching those would need a
  // delayed/debounced send, which is a different problem from this one.
  private async notifyBulkSlotAssignments(
    items: {
      programme: ServiceProgramme;
      slot: ServiceProgrammeSlot;
      member: Member;
      isBackup: boolean;
    }[],
  ): Promise<void> {
    const timeZone = await this.resolveTimezone();
    const byMember = new Map<string, { member: Member; items: typeof items }>();
    for (const item of items) {
      const existing = byMember.get(item.member.id);
      if (existing) existing.items.push(item);
      else byMember.set(item.member.id, { member: item.member, items: [item] });
    }

    for (const { member, items: memberItems } of byMember.values()) {
      // One push per person, naming the single part or counting several.
      const lines = memberItems.map(({ programme, slot, isBackup }) =>
        this.buildAssignmentLine(programme, slot, isBackup, timeZone),
      );
      const services = new Set(lines.map((line) => line.serviceSlotName));
      const push =
        lines.length === 1
          ? slotAssignmentPush(lines[0], memberItems[0].isBackup)
          : {
              key: PushNotificationKey.SERVICE_SLOT_ASSIGNED,
              vars: {
                service_name:
                  services.size === 1
                    ? lines[0].serviceSlotName
                    : 'several services',
                slot_type: `${lines.length} parts`,
                when: '',
              },
            };
      this.notificationDispatchService.notifyMember({
        category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
        push: {
          memberIds: [member.id],
          ...push,
          idempotencyKey: `service-slot-assigned:${memberItems.map((item) => item.slot.id).join(',')}:${member.id}`,
        },
      });

      if (!member.email) continue;

      // partNumber is precomputed here (not read via Handlebars' @index)
      // since no custom helpers are registered for these templates — see
      // EmailQueueService's plain Handlebars.compile() call — so 1-based
      // numbering has to come from the data, not the template.
      const assignments = memberItems.map(
        ({ programme, slot, isBackup }, i) => ({
          ...this.buildAssignmentLine(programme, slot, isBackup, timeZone),
          partNumber: i + 1,
        }),
      );

      const subject =
        assignments.length === 1
          ? assignments[0].isBackup
            ? `You're the Backup for: ${assignments[0].serviceSlotName}`
            : `You've Been Added to the Programme: ${assignments[0].serviceSlotName}`
          : `You've Been Added to ${assignments.length} Parts of the Programme`;

      const attachments = memberItems
        .map(({ programme, slot, isBackup }, index) => {
          if (
            !programme.serviceSlot?.startTime ||
            !programme.serviceSlot?.endTime
          )
            return null;
          const line = assignments[index];
          const topicSuffix = slot.topic ? `: ${slot.topic}` : '';
          return {
            filename: `service-slot-${index + 1}.ics`,
            content: buildIcsEvent({
              uid: `${slot.id}@service-programme`,
              startTime: programme.serviceSlot.startTime,
              endTime: programme.serviceSlot.endTime,
              summary: `${line.slotType}${topicSuffix} — ${line.serviceSlotName}`,
              description: isBackup
                ? `You're the backup for ${line.slotType} for ${line.serviceSlotName}.`
                : `You're assigned to ${line.slotType} for ${line.serviceSlotName}.`,
            }),
          };
        })
        .filter((a): a is { filename: string; content: Buffer } => a !== null);

      this.notificationDispatchService.notifyMember({
        category: EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT,
        email: {
          to: member.email,
          subject,
          template: 'service-programme-assignments',
          data: {
            memberName: member.firstname,
            count: assignments.length,
            multiple: assignments.length > 1,
            assignments,
          },
          attachments: attachments.length ? attachments : undefined,
        },
      });
    }
  }

  async reorderSlots(
    programmeId: string,
    dto: ReorderProgrammeSlotsDto,
  ): Promise<ServiceProgrammeSlot[]> {
    const programme = await this.programmeRepo.findOne({
      where: { id: programmeId },
      relations: ['slots'],
    });
    if (!programme) throw new NotFoundException('Programme not found');
    if (programme.status !== ServiceProgrammeStatusEnum.DRAFT) {
      throw new BadRequestException(
        'Slots can only be reordered on DRAFT programmes',
      );
    }

    const slotMap = new Map(programme.slots.map((s) => [s.id, s]));
    const orderedIds = dto.slots.map((s) => s.id);
    if (
      orderedIds.some((id) => !slotMap.has(id)) ||
      orderedIds.length !== programme.slots.length
    ) {
      throw new BadRequestException(
        'Slot list must contain exactly the existing slot IDs',
      );
    }

    const updated = orderedIds.map((id, index) => {
      const slot = slotMap.get(id);
      slot.position = index;
      return slot;
    });
    return this.slotRepo.save(updated);
  }

  async removeSlot(programmeId: string, slotId: string): Promise<void> {
    const slot = await this.slotRepo.findOne({
      where: { id: slotId, programme: { id: programmeId } },
      relations: ['programme'],
    });
    if (!slot) throw new NotFoundException('Slot not found');
    if (slot.programme.status !== ServiceProgrammeStatusEnum.DRAFT) {
      throw new BadRequestException(
        'Slots can only be removed from DRAFT programmes',
      );
    }
    await this.slotRepo.remove(slot);
    this.logger.log(`Slot ${slotId} removed from programme ${programmeId}`);
  }

  async applyTemplate(
    programmeId: string,
    templateId: string,
  ): Promise<ServiceProgramme> {
    const programme = await this.programmeRepo.findOne({
      where: { id: programmeId },
      relations: ['slots'],
    });
    if (!programme) throw new NotFoundException('Programme not found');
    if (programme.status !== ServiceProgrammeStatusEnum.DRAFT) {
      throw new BadRequestException(
        'Templates can only be applied to DRAFT programmes',
      );
    }

    const template = await this.templateRepo.findOne({
      where: { id: templateId },
    });
    if (!template) throw new NotFoundException('Template not found');

    // this.txHost.tx, not this.dataSource.transaction() — see
    // JournalEntryService for the full rationale.
    const manager = this.txHost.tx;
    if (programme.slots.length > 0) {
      await manager.remove(ServiceProgrammeSlot, programme.slots);
    }
    // A department deleted since the template was saved is simply left off.
    const templateDepartmentIds = [
      ...new Set(
        template.slots
          .map((s) => s.departmentId)
          .filter((id): id is string => !!id),
      ),
    ];
    const departments = templateDepartmentIds.length
      ? await this.departmentRepo.find({
          where: { id: In(templateDepartmentIds) },
        })
      : [];
    const departmentById = new Map(departments.map((d) => [d.id, d]));
    const newSlots = template.slots.map((s) =>
      manager.create(ServiceProgrammeSlot, {
        programme,
        position: s.position,
        type: s.type,
        topic: s.topic,
        allocatedMinutes: s.allocatedMinutes,
        department: s.departmentId
          ? (departmentById.get(s.departmentId) ?? null)
          : null,
      }),
    );
    programme.slots = await manager.save(ServiceProgrammeSlot, newSlots);
    const result = await manager.save(ServiceProgramme, programme);
    if (programme.publishedAt) {
      const audiences = new Map<string, Promise<DepartmentAudience>>();
      for (const slot of programme.slots) {
        if (slot.department) {
          this.notifyDepartmentAssignment(
            slot.department,
            programme,
            slot,
            false,
            audiences,
          );
        }
      }
    }
    this.logger.log(
      `Template ${templateId} applied to programme ${programmeId} (${result.slots.length} slots)`,
    );
    return result;
  }

  // A draft programme for each new service whose name matches a saved template; quiet, the day-before reminder notifies.
  async createDraftsFromTemplates(
    serviceSlots: ServiceSlot[],
  ): Promise<ServiceProgramme[]> {
    if (!serviceSlots.length) return [];
    const templates = await this.templateRepo.find();
    const templateByName = new Map(
      templates.map((t) => [t.serviceSlotName.trim().toLowerCase(), t]),
    );
    const matches = serviceSlots
      .map((slot) => ({
        slot,
        template: templateByName.get(slot.name.trim().toLowerCase()),
      }))
      .filter(
        (m): m is { slot: ServiceSlot; template: ServiceProgrammeTemplate } =>
          !!m.template && m.template.slots.length > 0,
      );
    if (!matches.length) return [];

    const existing = await this.programmeRepo.find({
      where: { serviceSlot: { id: In(matches.map((m) => m.slot.id)) } },
      relations: ['serviceSlot'],
    });
    const taken = new Set(existing.map((p) => p.serviceSlot.id));
    const todo = matches.filter((m) => !taken.has(m.slot.id));
    if (!todo.length) return [];

    const departmentIds = [
      ...new Set(
        todo.flatMap((m) =>
          m.template.slots
            .map((s) => s.departmentId)
            .filter((id): id is string => !!id),
        ),
      ),
    ];
    const departments = departmentIds.length
      ? await this.departmentRepo.find({ where: { id: In(departmentIds) } })
      : [];
    const departmentById = new Map(departments.map((d) => [d.id, d]));

    const programmes = todo.map(({ slot, template }) =>
      this.programmeRepo.create({
        serviceSlot: slot,
        saveAsTemplate: false,
        createdByAdmin: null,
        slots: template.slots.map((t) =>
          this.slotRepo.create({
            position: t.position,
            type: t.type,
            topic: t.topic,
            allocatedMinutes: t.allocatedMinutes,
            department: t.departmentId
              ? (departmentById.get(t.departmentId) ?? null)
              : null,
          }),
        ),
      }),
    );
    const saved = await this.programmeRepo.save(programmes);
    this.logger.log(
      `Draft programme(s) prepared from templates for ${saved.length} service(s)`,
    );
    return saved;
  }

  async findAllTemplates(): Promise<ServiceProgrammeTemplate[]> {
    return this.templateRepo.find({ order: { name: 'ASC' } });
  }

  async removeTemplate(id: string): Promise<void> {
    const template = await this.templateRepo.findOne({ where: { id } });
    if (!template) throw new NotFoundException('Template not found');
    await this.templateRepo.remove(template);
    this.logger.log(`Template ${id} deleted`);
  }

  async downloadPdf(id: string): Promise<Buffer> {
    const programme = await this.programmeRepo.findOne({
      where: { id },
      relations: [
        'serviceSlot',
        'serviceSlot.event',
        'slots',
        'slots.member',
        'slots.backupMember',
        'slots.department',
        'slots.backupDepartment',
      ],
      order: { slots: { position: 'ASC' } },
    });
    if (!programme) throw new NotFoundException('Programme not found');
    return this.pdfService.generateProgrammeDraft(programme);
  }

  async downloadEventPdf(
    eventId: string,
  ): Promise<{ buffer: Buffer; eventName: string }> {
    const slots = await this.serviceSlotRepo.find({
      where: { event: { id: eventId } },
      relations: ['event'],
      order: { startTime: 'ASC' },
    });
    if (!slots.length)
      throw new NotFoundException('Event not found or has no service slots');

    const programmes = await this.programmeRepo.find({
      where: slots.map((s) => ({ serviceSlot: { id: s.id } })),
      relations: [
        'serviceSlot',
        'slots',
        'slots.member',
        'slots.backupMember',
        'slots.department',
        'slots.backupDepartment',
      ],
      order: { slots: { position: 'ASC' } },
    });

    const programmeBySlotId = new Map(
      programmes.map((p) => [p.serviceSlot.id, p]),
    );

    const sections = slots.map((s) => ({
      slot: s,
      programme: programmeBySlotId.get(s.id) ?? null,
    }));

    const event = slots[0].event;
    const buffer = await this.pdfService.generateEventProgramme(
      event,
      sections,
    );
    return { buffer, eventName: event.name };
  }

  // "Sunday Service — First Service", for audit entries; loads only the names.
  async labelOf(programmeId: string): Promise<string | undefined> {
    const p = await this.programmeRepo.findOne({
      where: { id: programmeId },
      relations: { serviceSlot: { event: true } },
      select: {
        id: true,
        serviceSlot: { id: true, name: true, event: { id: true, name: true } },
      },
    });
    if (!p) return undefined;
    return (
      [p.serviceSlot?.event?.name, p.serviceSlot?.name]
        .filter(Boolean)
        .join(' — ') || undefined
    );
  }

  // Saves a programme's order now as a named template (replacing one with the same name). Items keep their type,
  // title, minutes and department; people aren't kept, since they change from service to service.
  async saveAsNamedTemplate(
    programmeId: string,
    name: string,
  ): Promise<{ id: string; name: string; replaced: boolean }> {
    const programme = await this.programmeRepo.findOne({
      where: { id: programmeId },
      relations: { serviceSlot: true, slots: { department: true } },
    });
    if (!programme) throw new NotFoundException('Programme not found');
    if (!programme.slots.length)
      throw new BadRequestException(
        'Add at least one item before saving it as a template.',
      );
    const slots: TemplateProgrammeSlot[] = [...programme.slots]
      .sort((a, b) => a.position - b.position)
      .map((s, index) => ({
        position: index,
        type: s.type,
        topic: s.topic,
        allocatedMinutes: s.allocatedMinutes,
        departmentId: s.department?.id ?? null,
      }));
    const existing = await this.templateRepo
      .createQueryBuilder('t')
      .where('LOWER(t.name) = LOWER(:name)', { name })
      .getOne();
    const template =
      existing ??
      this.templateRepo.create({
        name,
        serviceSlotName: programme.serviceSlot?.name ?? name,
      });
    template.slots = slots;
    template.createdFrom = programme;
    const saved = await this.templateRepo.save(template);
    return { id: saved.id, name: saved.name, replaced: !!existing };
  }

  async upsertTemplateFromProgramme(
    programme: ServiceProgramme,
  ): Promise<void> {
    const slotName = (programme as any).serviceSlot?.name ?? 'Service';
    const slots: TemplateProgrammeSlot[] = [...programme.slots]
      .sort((a, b) => a.position - b.position)
      .map((s) => ({
        position: s.position,
        type: s.type,
        topic: s.topic,
        allocatedMinutes: s.allocatedMinutes,
        departmentId: s.department?.id ?? null,
      }));

    const existing = await this.templateRepo.findOne({
      where: { serviceSlotName: slotName },
    });
    if (existing) {
      existing.slots = slots;
      existing.createdFrom = programme;
      await this.templateRepo.save(existing);
      this.logger.log(
        `Template "${slotName}" updated from programme ${programme.id}`,
      );
    } else {
      const template = this.templateRepo.create({
        name: slotName,
        serviceSlotName: slotName,
        slots,
        createdFrom: programme,
      });
      await this.templateRepo.save(template);
      this.logger.log(
        `Template "${slotName}" created from programme ${programme.id}`,
      );
    }
  }

  // Every DRAFT programme under the event that actually has slots to run,
  // ordered by service slot start time — "Start Service" starts only the
  // earliest one (First Service before Second Service) and calling it again
  // once that slot ends picks up the next one in sequence.
  async findStartableDraftProgrammesForEvent(
    eventId: string,
  ): Promise<ServiceProgramme[]> {
    const slots = await this.serviceSlotRepo.find({
      where: { event: { id: eventId } },
    });
    if (!slots.length) {
      throw new NotFoundException('Event not found or has no service slots');
    }

    const programmes = await this.programmeRepo.find({
      where: { serviceSlot: { id: In(slots.map((s) => s.id)) } },
      relations: ['slots', 'serviceSlot'],
    });

    return programmes
      .filter(
        (p) =>
          p.status === ServiceProgrammeStatusEnum.DRAFT &&
          !!p.publishedAt &&
          p.slots &&
          p.slots.length > 0,
      )
      .sort(
        (a, b) =>
          a.serviceSlot.startTime.getTime() - b.serviceSlot.startTime.getTime(),
      );
  }

  // Tells everyone in one go, so each person gets one message however many parts they have.
  async publish(
    ids: string[],
    now = new Date(),
  ): Promise<{ published: number }> {
    const programmes = await this.programmeRepo.find({
      where: { id: In(ids) },
      relations: [
        'slots',
        'slots.member',
        'slots.backupMember',
        'slots.department',
        'slots.backupDepartment',
        'serviceSlot',
        'serviceSlot.event',
      ],
    });
    if (programmes.length !== new Set(ids).size)
      throw new NotFoundException('Programme not found');
    const toPublish = programmes.filter((p) => !p.publishedAt);
    for (const programme of toPublish) {
      if (programme.status !== ServiceProgrammeStatusEnum.DRAFT)
        throw new BadRequestException('This programme has already started.');
      if (!programme.slots?.length)
        throw new BadRequestException(
          'Add at least one item before publishing.',
        );
    }
    if (!toPublish.length) return { published: 0 };
    await this.programmeRepo.update(
      { id: In(toPublish.map((p) => p.id)) },
      { publishedAt: now },
    );
    const items: {
      programme: ServiceProgramme;
      slot: ServiceProgrammeSlot;
      member: Member;
      isBackup: boolean;
    }[] = [];
    const audiences = new Map<string, Promise<DepartmentAudience>>();
    for (const programme of toPublish) {
      for (const slot of programme.slots) {
        if (slot.member)
          items.push({ programme, slot, member: slot.member, isBackup: false });
        if (slot.backupMember)
          items.push({
            programme,
            slot,
            member: slot.backupMember,
            isBackup: true,
          });
        if (slot.department)
          this.notifyDepartmentAssignment(
            slot.department,
            programme,
            slot,
            false,
            audiences,
          );
        if (slot.backupDepartment)
          this.notifyDepartmentAssignment(
            slot.backupDepartment,
            programme,
            slot,
            true,
            audiences,
          );
      }
    }
    if (items.length) this.notifyBulkSlotAssignments(items);
    return { published: toPublish.length };
  }

  // A day's services still waiting to go out. Empty ones are left for the planner to finish.
  async draftsForEvent(
    eventId: string,
  ): Promise<{ id: string; name: string; items: number }[]> {
    const programmes = await this.programmeRepo.find({
      where: {
        status: ServiceProgrammeStatusEnum.DRAFT,
        publishedAt: IsNull(),
        serviceSlot: { event: { id: eventId } },
      },
      relations: ['serviceSlot', 'slots'],
    });
    return programmes
      .filter((p) => p.slots?.length)
      .sort(
        (a, b) =>
          a.serviceSlot.startTime.getTime() - b.serviceSlot.startTime.getTime(),
      )
      .map((p) => ({
        id: p.id,
        name: p.serviceSlot.name,
        items: p.slots.length,
      }));
  }

  async publishEvent(eventId: string): Promise<{ published: number }> {
    const drafts = await this.draftsForEvent(eventId);
    if (!drafts.length)
      throw new BadRequestException('There is nothing ready to publish.');
    return this.publish(drafts.map((draft) => draft.id));
  }

  // Back to a draft to rework it. People already told aren't told again until it's republished.
  async unpublish(id: string): Promise<void> {
    const programme = await this.programmeRepo.findOneBy({ id });
    if (!programme) throw new NotFoundException('Programme not found');
    if (programme.status !== ServiceProgrammeStatusEnum.DRAFT)
      throw new BadRequestException('This programme has already started.');
    await this.programmeRepo.update(id, { publishedAt: null });
  }

  async assertProgrammeIsDraft(id: string): Promise<ServiceProgramme> {
    const programme = await this.programmeRepo.findOne({
      where: { id },
      relations: [
        'slots',
        'slots.member',
        'slots.backupMember',
        'slots.department',
        'slots.backupDepartment',
        'serviceSlot',
        'serviceSlot.event',
      ],
    });
    if (!programme) throw new NotFoundException('Programme not found');
    if (programme.status !== ServiceProgrammeStatusEnum.DRAFT) {
      throw new ForbiddenException('Programme is not in DRAFT status');
    }
    if (!programme.publishedAt) {
      throw new BadRequestException(
        'Publish this programme before starting it.',
      );
    }
    return programme;
  }

  async setProgrammeStatus(
    id: string,
    status: ServiceProgrammeStatusEnum,
  ): Promise<void> {
    // A service that starts is out in the open, so it stops being a draft, without anyone being told.
    await this.programmeRepo
      .createQueryBuilder()
      .update(ServiceProgramme)
      .set({
        status,
        publishedAt: () => 'COALESCE(published_at, now())',
      })
      .where('id = :id', { id })
      .execute();
  }
}
