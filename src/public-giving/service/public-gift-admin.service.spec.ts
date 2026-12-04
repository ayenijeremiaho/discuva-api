import { ConflictException } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import {
  PublicGiftAdminService,
  monthRange,
} from './public-gift-admin.service';
import { PublicGiftStatus } from '../public-giving.constants';
import { mockDiscoverTerms } from '../../discover-terms/testing/discover-terms.mock';

let terms: ReturnType<typeof mockDiscoverTerms>;

describe('PublicGiftAdminService', () => {
  const gift = {
    id: 'g1',
    reference: 'GIV-GC-AAAA',
    status: PublicGiftStatus.PAID,
    giverEmail: 'tolu@example.com',
    amount: '5000.00',
    provider: 'paystack',
    paidAt: new Date('2026-11-26T10:00:00Z'),
    givingOptionId: 'opt1',
    linkedRecordId: null as string | null,
    linkedMemberId: null as string | null,
  };
  let svc: PublicGiftAdminService;
  let repos: Record<string, any>;
  let audit: { log: jest.Mock };
  let cache: { delGlobal: jest.Mock };

  beforeEach(() => {
    repos = {
      tenant: { findOne: jest.fn() },
      gift: {
        findOneBy: jest.fn().mockResolvedValue({ ...gift }),
        update: jest.fn(),
      },
      settings: { findOneBy: jest.fn(), save: jest.fn() },
      option: {
        findOneBy: jest
          .fn()
          .mockResolvedValue({ id: 'opt1', name: 'Offering' }),
        update: jest.fn(),
        find: jest.fn().mockResolvedValue([]),
      },
      member: {
        findOne: jest.fn().mockResolvedValue({
          id: 'm1',
          firstname: 'Tolu',
          lastname: 'Adebayo',
        }),
        createQueryBuilder: jest.fn(() => ({
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          take: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([
            {
              id: 'm1',
              firstname: 'Tolu',
              lastname: 'Adebayo',
              email: 'TOLU@example.com',
            },
          ]),
        })),
      },
      record: {
        create: jest.fn((v) => v),
        save: jest.fn(async (v) => ({ id: 'r1', ...v })),
        delete: jest.fn(),
      },
    };
    audit = { log: jest.fn() };
    cache = { delGlobal: jest.fn().mockResolvedValue(1) };
    terms = mockDiscoverTerms();
    svc = new PublicGiftAdminService(
      repos.tenant,
      repos.gift,
      repos.settings,
      repos.option,
      repos.member,
      repos.record,
      { givingConfig: jest.fn() } as any,
      { isUsable: jest.fn() } as any,
      audit as any,
      cache as any,
      { get: (_k: string, d?: string) => d } as any,
      { get: () => 't1' } as any,
      { resolveCurrencyCode: jest.fn().mockResolvedValue('NGN') } as any,
      terms as any,
    );
  });

  it("suggests members with the giver's email but links nothing by itself", async () => {
    expect(await svc.suggestions('g1')).toEqual([
      { id: 'm1', name: 'Tolu Adebayo', email: 'TOLU@example.com' },
    ]);
    expect(repos.record.save).not.toHaveBeenCalled();
    expect(repos.gift.update).not.toHaveBeenCalled();
  });

  it("moves a linked gift into the member's giving history, and can undo it", async () => {
    expect(await svc.link('g1', 'm1', 'admin1')).toEqual({
      linkedMember: { id: 'm1', name: 'Tolu Adebayo' },
    });
    expect(repos.record.save).toHaveBeenCalledWith(
      expect.objectContaining({
        member: { id: 'm1' },
        amount: 5000,
        paymentDate: '2026-11-26',
        externalReference: 'GIV-GC-AAAA',
        givingOption: { id: 'opt1' },
      }),
    );
    expect(repos.gift.update).toHaveBeenCalledWith(
      'g1',
      expect.objectContaining({
        linkedMemberId: 'm1',
        linkedRecordId: 'r1',
        linkedBy: 'admin1',
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      'PUBLIC_GIFT_LINKED',
      expect.anything(),
    );

    repos.gift.findOneBy.mockResolvedValue({
      ...gift,
      linkedRecordId: 'r1',
      linkedMemberId: 'm1',
    });
    await expect(svc.link('g1', 'm1', 'admin1')).rejects.toThrow(
      BadRequestException,
    );
    expect(await svc.unlink('g1', 'admin1')).toEqual({ linkedMember: null });
    expect(repos.record.delete).toHaveBeenCalledWith({ id: 'r1' });
    expect(audit.log).toHaveBeenCalledWith(
      'PUBLIC_GIFT_UNLINKED',
      expect.anything(),
    );
  });

  it('only handles paid gifts', async () => {
    repos.gift.findOneBy.mockResolvedValue({
      ...gift,
      status: PublicGiftStatus.PENDING,
    });
    await expect(svc.link('g1', 'm1', 'admin1')).rejects.toThrow(
      'Gift not found.',
    );
  });

  it('asks for the Discover terms before the public giving page is switched on', async () => {
    repos.settings.findOneBy.mockResolvedValue({ id: 1, isOn: false });
    terms.require.mockRejectedValue(new ConflictException('Accept'));
    await expect(svc.updateSettings({ isOn: true }, 'a1')).rejects.toThrow(
      ConflictException,
    );
    expect(repos.settings.save).not.toHaveBeenCalled();
  });

  it('shows or hides an option on the page and refreshes the page cache', async () => {
    await svc.showOption('opt1', true, 'admin1');
    expect(repos.option.update).toHaveBeenCalledWith('opt1', {
      showPublic: true,
    });
    expect(cache.delGlobal).toHaveBeenCalledWith('public-giving:settings:t1');
  });
});

describe('monthRange', () => {
  it("runs from midnight to midnight in the church's timezone", () => {
    const { from, to } = monthRange('2026-12', 'Africa/Lagos');
    expect(from.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(to.toISOString()).toBe('2026-12-31T23:00:00.000Z');
  });

  it('rolls December over into January', () => {
    expect(monthRange('2026-12', 'UTC').to.toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });
});
