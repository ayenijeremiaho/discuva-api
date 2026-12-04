import { AdminAccessService } from '../../admin/service/admin-access.service';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { Announcement } from '../entity/announcement.entity';
import { AnnouncementReaction } from '../entity/announcement-reaction.entity';
import {
  CreateAnnouncementDto,
  UpdateAnnouncementDto,
} from '../dto/create-announcement.dto';
import { SendSmsBroadcastDto } from '../dto/send-sms-broadcast.dto';
import { ReactToAnnouncementDto } from '../dto/react-to-announcement.dto';
import { AnnouncementAudienceEnum } from '../enum/announcement-audience.enum';
import { MemberRoleEnum } from '../../member/enums/member-role.enum';
import { MemberStatusEnum } from '../../member/enums/member-status.enum';
import { Department } from '../../department/entity/department.entity';
import { Member } from '../../member/entity/member.entity';
import { Group } from '../../group/entity/group.entity';
import { ChurchClass } from '../../classes/entity/church-class.entity';
import { EnrollmentStatusEnum } from '../../classes/enum/enrollment-status.enum';
import { PaginationResponseDto } from '../../utility/dto/pagination-response.dto';
import { UtilityService } from '../../utility/service/utility.service';
import { SanitizationService } from '../../utility/service/sanitization.service';
import { AuditLogService } from '../../utility/service/audit-log.service';
import { GroupService } from '../../group/service/group.service';
import { ClassesService } from '../../classes/service/classes.service';
import { PushNotificationService } from '../../push-notification/service/push-notification.service';
import { NetworkShareService } from '../../network-share/network-share.service';
import { SmsService } from '../../sms/service/sms.service';

export interface AnnouncementSmsDispatchResult {
  status: 'accepted' | 'failed' | 'skipped';
  recipientCount?: number;
  failedCount?: number;
  message?: string;
}
import { Admin } from '../../admin/entity/admin.entity';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';

function toNullableRef<T extends { id: string }>(id?: string): T | null {
  return id ? ({ id } as T) : null;
}

// Bodies are HTML; a push shows plain text.
function pushText(html: string): string {
  return html
    .replace(/<\/(p|div|li|h[1-6])>|<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// Departments, groups, classes and people belong to one church, so only these audiences mean the same at every branch.
const SHAREABLE_AUDIENCES = new Set([
  AnnouncementAudienceEnum.ALL,
  AnnouncementAudienceEnum.MEMBERS_ONLY,
  AnnouncementAudienceEnum.WORKERS_ONLY,
]);
@Injectable()
export class AnnouncementService {
  constructor(
    private readonly adminAccess: AdminAccessService,
    @InjectRepository(Announcement)
    private readonly announcementRepo: Repository<Announcement>,
    @InjectRepository(AnnouncementReaction)
    private readonly reactionRepo: Repository<AnnouncementReaction>,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    private readonly sanitizationService: SanitizationService,
    private readonly auditLogService: AuditLogService,
    private readonly groupService: GroupService,
    private readonly classesService: ClassesService,
    private readonly pushNotificationService: PushNotificationService,
    private readonly networkShare: NetworkShareService,
    private readonly smsService: SmsService,
  ) {}

  private readonly logger = new Logger(AnnouncementService.name);

  // Shared by create() and sendSmsBroadcast() — both DTOs carry the same
  // audience-target fields and require the same one-of-these-per-audience
  // validation.
  private assertAudienceTargetProvided(target: {
    audience?: AnnouncementAudienceEnum;
    departmentId?: string;
    targetMemberId?: string;
    groupId?: string;
    classId?: string;
  }): void {
    const requiredField: Partial<
      Record<AnnouncementAudienceEnum, keyof typeof target>
    > = {
      [AnnouncementAudienceEnum.DEPARTMENT]: 'departmentId',
      [AnnouncementAudienceEnum.INDIVIDUAL]: 'targetMemberId',
      [AnnouncementAudienceEnum.GROUP]: 'groupId',
      [AnnouncementAudienceEnum.CLASS]: 'classId',
    };
    const field = target.audience && requiredField[target.audience];
    if (field && !target[field]) {
      throw new BadRequestException(
        `${field} is required for ${target.audience} audience`,
      );
    }
  }

  async create(
    dto: CreateAnnouncementDto,
    authorId: string,
    admin: Admin,
  ): Promise<Announcement & { smsDispatch?: AnnouncementSmsDispatchResult }> {
    this.assertAudienceTargetProvided(dto);
    await this.assertCanSendViaSms(dto.sendViaSms, admin);
    if (dto.sendToBranches) {
      await this.assertCanSendToBranches(
        dto.audience ?? AnnouncementAudienceEnum.ALL,
      );
    }

    const announcement = this.announcementRepo.create({
      title: dto.title,
      body: this.sanitizationService.sanitizeForEmail(dto.body),
      audience: dto.audience ?? AnnouncementAudienceEnum.ALL,
      author: { id: authorId } as Member,
      department: dto.departmentId ? { id: dto.departmentId } : null,
      targetMember: dto.targetMemberId ? { id: dto.targetMemberId } : null,
      group: dto.groupId ? { id: dto.groupId } : null,
      churchClass: dto.classId ? { id: dto.classId } : null,
      publishedAt: dto.publishedAt ? new Date(dto.publishedAt) : new Date(),
      expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
      sendViaSms: dto.sendViaSms ?? false,
      smsBody: dto.sendViaSms ? dto.smsBody : null,
      sendToBranches: dto.sendToBranches ?? false,
    });

    const saved = await this.announcementRepo.save(announcement);
    if (saved.sendToBranches)
      await this.networkShare.announcementChanged(saved.id);
    this.logger.log(
      `Announcement "${saved.title}" published to ${saved.audience} audience (id: ${saved.id}) by actor ${authorId}`,
    );
    this.auditLogService.log('ANNOUNCEMENT_CREATED', {
      actorId: authorId,
      targetId: saved.id,
      targetName: saved.title,
      metadata: { title: saved.title, audience: saved.audience },
    });

    this.dispatchPushNotification(saved);

    const smsDispatch = saved.sendViaSms
      ? await this.dispatchSms(saved)
      : undefined;

    // The saved entity only holds the author's id; the feed shows "By <name>" from this response.
    const author = await this.announcementRepo.manager.findOne(Member, {
      where: { id: authorId },
      select: { id: true, firstname: true, lastname: true },
    });
    const result = { ...saved, author: author ?? saved.author };
    return smsDispatch ? { ...result, smsDispatch } : result;
  }

  // Resolves and pushes to every audience type, not just GROUP — previously
  // ALL/MEMBERS_ONLY/WORKERS_ONLY/DEPARTMENT announcements were created and
  // appeared in the feed but never triggered a push notification.
  private dispatchPushNotification(announcement: Announcement): void {
    this.resolveMemberIdsForAudience({
      audience: announcement.audience,
      departmentId: announcement.department?.id,
      targetMemberId: announcement.targetMember?.id,
      groupId: announcement.group?.id,
      classId: announcement.churchClass?.id,
    })
      .then((memberIds) => {
        if (memberIds.length === 0) return undefined;
        return this.pushNotificationService.dispatchToMemberIds(memberIds, {
          idempotencyKey: announcement.id,
          title: announcement.title,
          body: pushText(announcement.body).slice(0, 150),
          url: `/announcements/${announcement.id}`,
        });
      })
      .catch((err: Error) =>
        this.logger.warn(
          `Failed to dispatch push notification for announcement ${announcement.id}: ${err.message}`,
        ),
      );
  }

  private async resolveMemberIdsForAudience(target: {
    audience: AnnouncementAudienceEnum;
    departmentId?: string;
    targetMemberId?: string;
    groupId?: string;
    classId?: string;
  }): Promise<string[]> {
    if (target.audience === AnnouncementAudienceEnum.GROUP) {
      return target.groupId
        ? this.groupService.getMemberIdsForGroup(target.groupId)
        : [];
    }
    if (target.audience === AnnouncementAudienceEnum.CLASS) {
      return target.classId
        ? this.classesService.getMemberIdsForClass(target.classId)
        : [];
    }
    if (target.audience === AnnouncementAudienceEnum.INDIVIDUAL) {
      return target.targetMemberId ? [target.targetMemberId] : [];
    }

    const qb = this.memberRepo
      .createQueryBuilder('m')
      .leftJoin('m.workerProfile', 'wp')
      .where('m.status = :status', { status: MemberStatusEnum.ACTIVE });

    switch (target.audience) {
      case AnnouncementAudienceEnum.MEMBERS_ONLY:
        qb.andWhere('m.role = :role', { role: MemberRoleEnum.MEMBER });
        break;
      case AnnouncementAudienceEnum.WORKERS_ONLY:
        qb.andWhere('m.role = :role', { role: MemberRoleEnum.WORKER });
        break;
      case AnnouncementAudienceEnum.DEPARTMENT:
        if (!target.departmentId) return [];
        qb.andWhere('wp.department = :deptId', {
          deptId: target.departmentId,
        });
        break;
      case AnnouncementAudienceEnum.ALL:
      default:
        break;
    }

    const members = await qb.getMany();
    return members.map((m) => m.id);
  }

  // System-triggered announcements (e.g. a "we're live now" broadcast)
  // skip the SMS-permission check entirely — they never send SMS — and
  // reuse the same persist + push-notify path as an admin-authored one.
  async createSystemAnnouncement(
    title: string,
    body: string,
    actorId?: string,
    expiresAt: Date | null = null,
  ): Promise<Announcement> {
    const announcement = this.announcementRepo.create({
      title,
      body: this.sanitizationService.sanitizeForEmail(body),
      audience: AnnouncementAudienceEnum.ALL,
      author: null,
      publishedAt: new Date(),
      expiresAt,
    });

    const saved = await this.announcementRepo.save(announcement);
    this.logger.log(
      `System announcement "${saved.title}" published (id: ${saved.id})`,
    );
    this.auditLogService.log('ANNOUNCEMENT_CREATED', {
      actorId,
      targetId: saved.id,
      targetName: saved.title,
      metadata: { title: saved.title, audience: saved.audience, system: true },
    });

    this.dispatchPushNotification(saved);

    return saved;
  }

  // Adds HTML to a system announcement without pushing it again (nothing if it already has `unlessContains`).
  // False if the announcement is gone.
  async appendToSystemAnnouncement(
    id: string,
    html: string,
    unlessContains?: string,
  ): Promise<boolean> {
    const announcement = await this.announcementRepo.findOne({
      where: { id },
      select: { id: true, body: true },
    });
    if (!announcement) return false;
    if (unlessContains && announcement.body.includes(unlessContains))
      return true;
    await this.announcementRepo.update(id, {
      body: `${announcement.body}${this.sanitizationService.sanitizeForEmail(html)}`,
    });
    return true;
  }

  async update(
    id: string,
    dto: UpdateAnnouncementDto,
    actorId: string,
    admin: Admin,
  ): Promise<Announcement & { smsDispatch?: AnnouncementSmsDispatchResult }> {
    const announcement = await this.getOrThrow(id);
    this.assertNotNetworkCopy(announcement);
    await this.assertCanSendViaSms(dto.sendViaSms, admin);
    const wasShared = announcement.sendToBranches;

    const sendingSmsNow = dto.sendViaSms === true && !announcement.sendViaSms;

    if (dto.title !== undefined) announcement.title = dto.title;
    if (dto.body !== undefined)
      announcement.body = this.sanitizationService.sanitizeForEmail(dto.body);
    if (dto.audience !== undefined) announcement.audience = dto.audience;
    if (dto.departmentId !== undefined)
      announcement.department = toNullableRef<Department>(dto.departmentId);
    if (dto.targetMemberId !== undefined)
      announcement.targetMember = toNullableRef<Member>(dto.targetMemberId);
    if (dto.groupId !== undefined)
      announcement.group = toNullableRef<Group>(dto.groupId);
    if (dto.classId !== undefined)
      announcement.churchClass = toNullableRef<ChurchClass>(dto.classId);
    if (dto.publishedAt !== undefined)
      announcement.publishedAt = new Date(dto.publishedAt);
    if (dto.expiresAt !== undefined)
      announcement.expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (dto.sendViaSms !== undefined) announcement.sendViaSms = dto.sendViaSms;
    if (dto.smsBody !== undefined) announcement.smsBody = dto.smsBody;
    if (dto.sendToBranches !== undefined)
      announcement.sendToBranches = dto.sendToBranches;
    if (announcement.sendToBranches) {
      await this.assertCanSendToBranches(announcement.audience);
    }

    const saved = await this.announcementRepo.save(announcement);
    if (wasShared || saved.sendToBranches) {
      await this.networkShare.announcementChanged(saved.id);
    }
    this.auditLogService.log('ANNOUNCEMENT_UPDATED', {
      actorId,
      targetId: id,
      targetName: saved.title,
      metadata: {
        title: saved.title,
        audience: saved.audience,
        changes: Object.keys(dto),
      },
    });

    // Only dispatch on the transition into sendViaSms=true — re-saving an
    // already-SMS'd announcement (e.g. editing its title afterward) must not
    // re-text everyone.
    const smsDispatch = sendingSmsNow
      ? await this.dispatchSms(saved)
      : undefined;

    return smsDispatch ? { ...saved, smsDispatch } : saved;
  }

  // Checked before anything is persisted — an announcement created with
  // sendViaSms=true must not succeed if the SMS itself can never actually
  // be sent (missing permission, or no SMS provider configured for this
  // tenant yet). Previously the "not configured" case was only discovered
  // inside dispatchSms(), after the announcement already existed, and was
  // silently swallowed there — the admin had no way to know it happened.
  private async assertCanSendViaSms(
    sendViaSms: boolean | undefined,
    admin: Admin,
  ): Promise<void> {
    if (!sendViaSms) return;
    if (!(await this.adminAccess.has(admin, AdminPermission.SMS_SEND))) {
      throw new ForbiddenException(
        `Missing required permission: ${AdminPermission.SMS_SEND}`,
      );
    }
    await this.smsService.assertConfigured();
  }

  async sendSmsBroadcast(
    dto: SendSmsBroadcastDto,
    actorId: string,
  ): Promise<{ sentCount: number; failedCount?: number; failures?: string[] }> {
    this.assertAudienceTargetProvided(dto);

    const phoneNumbers = await this.resolvePhoneNumbers({
      audience: dto.audience,
      departmentId: dto.departmentId,
      targetMemberId: dto.targetMemberId,
      groupId: dto.groupId,
      classId: dto.classId,
    });

    if (phoneNumbers.length === 0) {
      return { sentCount: 0 };
    }

    const outcome = await this.smsService.send(phoneNumbers, dto.message, {
      sourceType: 'sms_broadcast',
      sourceLabel: dto.audience,
    });

    if (outcome.failedCount > 0) {
      this.auditLogService.log('SMS_BROADCAST_FAILED', {
        actorId,
        metadata: {
          audience: dto.audience,
          acceptedCount: outcome.acceptedCount,
          failedCount: outcome.failedCount,
          failures: outcome.failures,
        },
      });
      return {
        sentCount: outcome.acceptedCount,
        failedCount: outcome.failedCount,
        failures: outcome.failures,
      };
    }

    this.logger.log(
      `SMS-only broadcast accepted by provider for ${outcome.acceptedCount} recipient(s) for ${dto.audience} audience by actor ${actorId}`,
    );
    this.auditLogService.log('SMS_BROADCAST_SENT', {
      actorId,
      metadata: { audience: dto.audience, count: outcome.acceptedCount },
    });

    return { sentCount: outcome.acceptedCount };
  }

  private async dispatchSms(
    announcement: Announcement,
  ): Promise<AnnouncementSmsDispatchResult> {
    try {
      if (!announcement.smsBody) {
        return { status: 'skipped', message: 'No SMS message was provided.' };
      }
      const phoneNumbers = await this.resolvePhoneNumbers({
        audience: announcement.audience,
        departmentId: announcement.department?.id,
        targetMemberId: announcement.targetMember?.id,
        groupId: announcement.group?.id,
        classId: announcement.churchClass?.id,
      });
      if (phoneNumbers.length === 0) {
        return {
          status: 'skipped',
          message: 'No recipients with a phone number were found.',
        };
      }
      const outcome = await this.smsService.send(
        phoneNumbers,
        announcement.smsBody,
        {
          sourceType: 'announcement',
          sourceId: announcement.id,
          sourceLabel: announcement.title,
        },
      );
      if (outcome.failedCount > 0) {
        return {
          status: 'failed',
          recipientCount: phoneNumbers.length,
          failedCount: outcome.failedCount,
          message: outcome.failures.join('; '),
        };
      }
      return { status: 'accepted', recipientCount: outcome.acceptedCount };
    } catch (err: any) {
      const message = err?.message ?? String(err);
      this.logger.error(
        `Failed to dispatch SMS for announcement ${announcement.id}: ${message}`,
      );
      return { status: 'failed', message };
    }
  }

  private async resolvePhoneNumbers(target: {
    audience: AnnouncementAudienceEnum;
    departmentId?: string;
    targetMemberId?: string;
    groupId?: string;
    classId?: string;
  }): Promise<string[]> {
    if (target.audience === AnnouncementAudienceEnum.GROUP) {
      if (!target.groupId) return [];
      return this.resolveGroupPhoneNumbers(target.groupId);
    }
    if (target.audience === AnnouncementAudienceEnum.CLASS) {
      if (!target.classId) return [];
      return this.resolveClassPhoneNumbers(target.classId);
    }

    const qb = this.memberRepo
      .createQueryBuilder('m')
      .leftJoin('m.workerProfile', 'wp')
      .where('m.phoneNumber IS NOT NULL')
      .andWhere('m.status = :status', { status: MemberStatusEnum.ACTIVE });

    switch (target.audience) {
      case AnnouncementAudienceEnum.MEMBERS_ONLY:
        qb.andWhere('m.role = :role', { role: MemberRoleEnum.MEMBER });
        break;
      case AnnouncementAudienceEnum.WORKERS_ONLY:
        qb.andWhere('m.role = :role', { role: MemberRoleEnum.WORKER });
        break;
      case AnnouncementAudienceEnum.DEPARTMENT:
        if (!target.departmentId) return [];
        qb.andWhere('wp.department = :deptId', {
          deptId: target.departmentId,
        });
        break;
      case AnnouncementAudienceEnum.INDIVIDUAL:
        if (!target.targetMemberId) return [];
        qb.andWhere('m.id = :memberId', {
          memberId: target.targetMemberId,
        });
        break;
      case AnnouncementAudienceEnum.ALL:
      default:
        break;
    }

    const members = await qb.getMany();
    return members.map((m) => m.phoneNumber).filter((p): p is string => !!p);
  }

  // A group can hold real Members (need the active/phone-on-file filter,
  // like every other audience) and phone-only entries (already just raw
  // numbers, e.g. imported first-timers with no Member account) — these
  // two sources are unioned+deduped rather than resolved via one querybuilder.
  private async resolveGroupPhoneNumbers(groupId: string): Promise<string[]> {
    const memberIds = await this.groupService.getMemberIdsForGroup(groupId);
    let memberPhones: string[] = [];
    if (memberIds.length > 0) {
      const members = await this.memberRepo.find({
        where: {
          id: In(memberIds),
          status: MemberStatusEnum.ACTIVE,
          phoneNumber: Not(IsNull()),
        },
      });
      memberPhones = members
        .map((m) => m.phoneNumber)
        .filter((p): p is string => !!p);
    }

    const phoneOnlyNumbers =
      await this.groupService.getPhoneOnlyNumbersForGroup(groupId);

    return [...new Set([...memberPhones, ...phoneOnlyNumbers])];
  }

  // Same dual-source shape as resolveGroupPhoneNumbers — a class enrollee
  // is either a real Member (needs the active/phone-on-file filter) or a
  // Guest (no Member account, so their own phone, if any, is the only
  // channel besides email).
  private async resolveClassPhoneNumbers(classId: string): Promise<string[]> {
    const memberIds = await this.classesService.getMemberIdsForClass(classId);
    let memberPhones: string[] = [];
    if (memberIds.length > 0) {
      const members = await this.memberRepo.find({
        where: {
          id: In(memberIds),
          status: MemberStatusEnum.ACTIVE,
          phoneNumber: Not(IsNull()),
        },
      });
      memberPhones = members
        .map((m) => m.phoneNumber)
        .filter((p): p is string => !!p);
    }

    const guestPhones =
      await this.classesService.getGuestPhonesForClass(classId);

    return [...new Set([...memberPhones, ...guestPhones])];
  }

  async delete(id: string, actorId: string): Promise<void> {
    const announcement = await this.getOrThrow(id);
    this.assertNotNetworkCopy(announcement);
    // Capture title before removal — record is gone after this line
    const { title, audience, sendToBranches } = announcement;
    await this.announcementRepo.remove(announcement);
    if (sendToBranches) await this.networkShare.announcementChanged(id);
    this.auditLogService.log('ANNOUNCEMENT_DELETED', {
      actorId,
      targetId: id,
      targetName: title,
      metadata: { title, audience },
    });
  }

  // A branch's copy of a network announcement: hidden from its members or shown again, never edited here.
  async setNetworkHidden(
    id: string,
    hidden: boolean,
    actorId: string,
  ): Promise<Announcement> {
    const announcement = await this.getOrThrow(id);
    if (!announcement.networkSourceId) {
      throw new BadRequestException(
        'Only announcements from the network can be hidden.',
      );
    }
    announcement.networkHidden = hidden;
    const saved = await this.announcementRepo.save(announcement);
    this.auditLogService.log('ANNOUNCEMENT_UPDATED', {
      actorId,
      targetId: id,
      targetName: saved.title,
      metadata: { title: saved.title, networkHidden: hidden },
    });
    return saved;
  }

  // Runs in the branch's own context, so its members are reached through its own audience rules and push list.
  async upsertNetworkCopy(
    source: Pick<
      Announcement,
      'id' | 'title' | 'body' | 'audience' | 'publishedAt' | 'expiresAt'
    >,
    sourceTenantId: string,
    from: string,
  ): Promise<void> {
    const existing = await this.announcementRepo.findOne({
      where: {
        networkSourceTenantId: sourceTenantId,
        networkSourceId: source.id,
      },
    });
    const fields = {
      title: source.title,
      body: source.body,
      audience: source.audience,
      publishedAt: source.publishedAt,
      expiresAt: source.expiresAt,
      networkFrom: from,
    };
    if (existing) {
      await this.announcementRepo.update(existing.id, fields);
      return;
    }
    // Insert-unless-there: a second run of the same job (a retry overlapping the first) only updates, and never pushes twice.
    const inserted = await this.announcementRepo
      .createQueryBuilder()
      .insert()
      .values({
        ...fields,
        networkSourceId: source.id,
        networkSourceTenantId: sourceTenantId,
      })
      .orIgnore()
      .returning(['id'])
      .execute();
    const newId = (inserted.raw as { id: string }[])[0]?.id;
    if (!newId) {
      await this.announcementRepo.update(
        { networkSourceTenantId: sourceTenantId, networkSourceId: source.id },
        fields,
      );
      return;
    }
    const saved = { ...fields, id: newId } as Announcement;
    // Awaited: the member lookup needs this branch's schema, which the job leaves when it moves on.
    const memberIds = await this.resolveMemberIdsForAudience({
      audience: saved.audience,
    });
    await this.pushNotificationService.dispatchToMemberIds(memberIds, {
      idempotencyKey: saved.id,
      title: saved.title,
      body: pushText(saved.body).slice(0, 150),
      url: `/announcements/${saved.id}`,
    });
  }

  async removeNetworkCopy(
    sourceId: string,
    sourceTenantId: string,
  ): Promise<void> {
    await this.announcementRepo.delete({
      networkSourceId: sourceId,
      networkSourceTenantId: sourceTenantId,
    });
  }

  private assertNotNetworkCopy(announcement: Announcement): void {
    if (announcement.networkSourceId) {
      throw new ForbiddenException(
        `This came from ${announcement.networkFrom ?? 'your network'}. You can hide it here, but only they can change it.`,
      );
    }
  }

  private async assertCanSendToBranches(
    audience: AnnouncementAudienceEnum,
  ): Promise<void> {
    if (!SHAREABLE_AUDIENCES.has(audience)) {
      throw new BadRequestException(
        'Only announcements for everyone, all members or all workers can go to branches.',
      );
    }
    await this.networkShare.assertCanShare();
  }

  async getById(id: string): Promise<Announcement> {
    return this.getOrThrow(id);
  }

  async getForMember(
    memberId: string,
    role: MemberRoleEnum,
    departmentId: string | null,
    page = 1,
    limit = 10,
  ): Promise<PaginationResponseDto<Announcement>> {
    const now = new Date();

    const inMemberGroup =
      '(a.audience = :group AND EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = grp.id AND gm.member_id = :memberId))';
    const inMemberClass = `(a.audience = :class AND EXISTS (SELECT 1 FROM class_enrollments ce WHERE ce.church_class_id = cls.id AND ce.member_id = :memberId AND ce.status IN ('${EnrollmentStatusEnum.IN_PROGRESS}', '${EnrollmentStatusEnum.COMPLETED}')))`;

    const qb = this.announcementRepo
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.author', 'author')
      .leftJoinAndSelect('a.department', 'department')
      .leftJoinAndSelect('a.targetMember', 'targetMember')
      .leftJoinAndSelect('a.group', 'grp')
      .leftJoinAndSelect('a.churchClass', 'cls')
      .where('(a.publishedAt IS NULL OR a.publishedAt <= :now)', { now })
      .andWhere('(a.expiresAt IS NULL OR a.expiresAt > :now)', { now })
      .andWhere('a.networkHidden = false')
      .orderBy('a.publishedAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (role === MemberRoleEnum.MEMBER) {
      qb.andWhere(
        `(a.audience = :all OR a.audience = :membersOnly OR (a.audience = :individual AND targetMember.id = :memberId) OR ${inMemberGroup} OR ${inMemberClass})`,
        {
          all: AnnouncementAudienceEnum.ALL,
          membersOnly: AnnouncementAudienceEnum.MEMBERS_ONLY,
          individual: AnnouncementAudienceEnum.INDIVIDUAL,
          group: AnnouncementAudienceEnum.GROUP,
          class: AnnouncementAudienceEnum.CLASS,
          memberId,
        },
      );
    } else if (role === MemberRoleEnum.WORKER && departmentId) {
      qb.andWhere(
        `(a.audience = :all OR a.audience = :workers OR (a.audience = :dept AND department.id = :departmentId) OR (a.audience = :individual AND targetMember.id = :memberId) OR ${inMemberGroup} OR ${inMemberClass})`,
        {
          all: AnnouncementAudienceEnum.ALL,
          workers: AnnouncementAudienceEnum.WORKERS_ONLY,
          dept: AnnouncementAudienceEnum.DEPARTMENT,
          individual: AnnouncementAudienceEnum.INDIVIDUAL,
          group: AnnouncementAudienceEnum.GROUP,
          class: AnnouncementAudienceEnum.CLASS,
          departmentId,
          memberId,
        },
      );
    } else {
      qb.andWhere(
        `(a.audience = :all OR a.audience = :workers OR (a.audience = :individual AND targetMember.id = :memberId) OR ${inMemberGroup} OR ${inMemberClass})`,
        {
          all: AnnouncementAudienceEnum.ALL,
          workers: AnnouncementAudienceEnum.WORKERS_ONLY,
          individual: AnnouncementAudienceEnum.INDIVIDUAL,
          group: AnnouncementAudienceEnum.GROUP,
          class: AnnouncementAudienceEnum.CLASS,
          memberId,
        },
      );
    }

    const [announcements, total] = await qb.getManyAndCount();
    return UtilityService.createPaginationResponse(
      announcements,
      page,
      limit,
      total,
    );
  }

  async getAll(
    page = 1,
    limit = 10,
    search?: string,
    audience?: AnnouncementAudienceEnum,
  ): Promise<PaginationResponseDto<Announcement>> {
    const qb = this.announcementRepo
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.author', 'author')
      .leftJoinAndSelect('a.department', 'department')
      .leftJoinAndSelect('a.targetMember', 'targetMember')
      .leftJoinAndSelect('a.group', 'grp')
      .leftJoinAndSelect('a.churchClass', 'cls')
      .orderBy('a.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (audience) qb.andWhere('a.audience = :audience', { audience });

    if (search) {
      qb.andWhere('LOWER(a.title) LIKE :s', {
        s: `%${search.toLowerCase()}%`,
      });
    }

    const [announcements, total] = await qb.getManyAndCount();
    return UtilityService.createPaginationResponse(
      announcements,
      page,
      limit,
      total,
    );
  }

  async react(
    announcementId: string,
    memberId: string,
    dto: ReactToAnnouncementDto,
  ): Promise<AnnouncementReaction> {
    await this.getOrThrow(announcementId);

    const existing = await this.reactionRepo.findOne({
      where: {
        announcement: { id: announcementId },
        member: { id: memberId },
      },
    });

    if (existing) {
      existing.emoji = dto.emoji;
      return this.reactionRepo.save(existing);
    }

    const reaction = this.reactionRepo.create({
      announcement: { id: announcementId } as Announcement,
      member: { id: memberId } as Member,
      emoji: dto.emoji,
    });
    return this.reactionRepo.save(reaction);
  }

  async removeReaction(
    announcementId: string,
    memberId: string,
  ): Promise<void> {
    await this.reactionRepo.delete({
      announcement: { id: announcementId },
      member: { id: memberId },
    });
  }

  async getReactionSummary(
    announcementId: string,
    memberId?: string,
  ): Promise<{
    summary: { emoji: string; count: number }[];
    myReaction: string | null;
  }> {
    const rows = await this.reactionRepo
      .createQueryBuilder('r')
      .select('r.emoji', 'emoji')
      .addSelect('COUNT(*)', 'count')
      .where('r.announcement_id = :announcementId', { announcementId })
      .groupBy('r.emoji')
      .getRawMany<{ emoji: string; count: string }>();

    const summary = rows.map((r) => ({
      emoji: r.emoji,
      count: Number.parseInt(r.count, 10),
    }));

    let myReaction: string | null = null;
    if (memberId) {
      const mine = await this.reactionRepo.findOne({
        where: {
          announcement: { id: announcementId },
          member: { id: memberId },
        },
      });
      myReaction = mine?.emoji ?? null;
    }

    return { summary, myReaction };
  }

  private async getOrThrow(id: string): Promise<Announcement> {
    const announcement = await this.announcementRepo.findOne({
      where: { id },
      relations: [
        'author',
        'department',
        'targetMember',
        'group',
        'churchClass',
      ],
    });
    if (!announcement) throw new NotFoundException('Announcement not found');
    return announcement;
  }
}
