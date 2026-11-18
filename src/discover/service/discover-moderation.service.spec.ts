import { NotFoundException } from '@nestjs/common';
import { DiscoverModerationService } from './discover-moderation.service';
import { DiscoverModerationAction } from '../entity/discover-moderation-log.entity';
import * as tenantContext from '../../tenant/utility/run-in-tenant-context';

describe('DiscoverModerationService', () => {
  const tenantRepo = { findOne: jest.fn(), find: jest.fn() };
  const listingRepo = {
    findOne: jest.fn(),
    update: jest.fn(),
    find: jest.fn(),
  };
  const eventRepo = { findOne: jest.fn(), update: jest.fn(), find: jest.fn() };
  const logRepo = { insert: jest.fn(), find: jest.fn() };
  const adminRepo = { find: jest.fn() };
  const cache = {
    delGlobal: jest.fn(),
    flushGlobalNamespace: jest.fn().mockResolvedValue(undefined),
  };
  const utility = { sendEmailWithTemplate: jest.fn() };
  let service: DiscoverModerationService;
  const flush = () => new Promise((r) => setImmediate(r));

  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .spyOn(tenantContext, 'runInTenantContext')
      .mockImplementation((_c: any, _t: any, _e: any, fn: any) => fn());
    tenantRepo.findOne.mockResolvedValue({
      id: 't1',
      schemaName: 'tenant_grace',
    });
    listingRepo.findOne.mockResolvedValue({
      tenantId: 't1',
      address: 'grace',
      name: 'Grace Chapel',
    });
    eventRepo.findOne.mockResolvedValue({
      tenantId: 't1',
      eventId: 'e1',
      title: 'Night of Worship',
    });
    adminRepo.find.mockResolvedValue([
      { member: { email: 'owner@grace.test', firstname: 'Ada' } },
      { member: null },
    ]);
    service = new DiscoverModerationService(
      tenantRepo as any,
      listingRepo as any,
      eventRepo as any,
      logRepo as any,
      adminRepo as any,
      cache as any,
      utility as any,
      {} as any,
      {} as any,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('hides a listing at once, logs who did it and why, and tells the owners', async () => {
    await service.hideListing(
      't1',
      { reason: 'Misleading information', details: ' Old address ' },
      'staff-1',
    );
    expect(listingRepo.update).toHaveBeenCalledWith(
      { tenantId: 't1' },
      {
        hiddenAt: expect.any(Date),
        hiddenReason: 'Misleading information: Old address',
      },
    );
    expect(logRepo.insert).toHaveBeenCalledWith({
      tenantId: 't1',
      eventId: null,
      action: DiscoverModerationAction.HIDE_LISTING,
      reason: 'Misleading information: Old address',
      platformAdminId: 'staff-1',
    });
    expect(cache.delGlobal).toHaveBeenCalledWith('discover:listing:grace');
    expect(cache.flushGlobalNamespace).toHaveBeenCalledWith('discover');
    await flush();
    expect(utility.sendEmailWithTemplate).toHaveBeenCalledTimes(1);
    expect(utility.sendEmailWithTemplate).toHaveBeenCalledWith(
      'owner@grace.test',
      'Your Discover listing has been hidden',
      'admin-security-notice',
      expect.objectContaining({
        name: 'Ada',
        message: expect.stringContaining('Old address'),
      }),
    );
  });

  it('restores a listing and logs it', async () => {
    await service.restoreListing('t1', 'staff-1');
    expect(listingRepo.update).toHaveBeenCalledWith(
      { tenantId: 't1' },
      { hiddenAt: null, hiddenReason: null },
    );
    expect(logRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        action: DiscoverModerationAction.RESTORE_LISTING,
        reason: null,
      }),
    );
  });

  it('hides one event without touching the listing', async () => {
    await service.hideEvent(
      'e1',
      { reason: 'Misuses someone’s name' },
      'staff-1',
    );
    expect(eventRepo.update).toHaveBeenCalledWith(
      { eventId: 'e1' },
      { hiddenAt: expect.any(Date), hiddenReason: 'Misuses someone’s name' },
    );
    expect(listingRepo.update).not.toHaveBeenCalled();
    expect(logRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 't1',
        eventId: 'e1',
        action: DiscoverModerationAction.HIDE_EVENT,
      }),
    );
  });

  it('is not found for something not on Discover', async () => {
    listingRepo.findOne.mockResolvedValue(null);
    eventRepo.findOne.mockResolvedValue(null);
    await expect(
      service.hideListing('t9', { reason: 'Other' }, 'staff-1'),
    ).rejects.toThrow(NotFoundException);
    await expect(service.restoreEvent('e9', 'staff-1')).rejects.toThrow(
      NotFoundException,
    );
    expect(logRepo.insert).not.toHaveBeenCalled();
  });
});
