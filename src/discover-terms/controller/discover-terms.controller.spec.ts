import { ForbiddenException } from '@nestjs/common';
import { DiscoverTermsController } from './discover-terms.controller';
import { mockDiscoverTerms } from '../testing/discover-terms.mock';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';

describe('DiscoverTermsController', () => {
  const terms = mockDiscoverTerms();
  const has = jest.fn();
  const ctrl = new DiscoverTermsController(terms as any, { has } as any);
  const admin = (isOwner: boolean) =>
    ({
      id: 'a1',
      isOwner,
      member: { firstname: 'Ada', lastname: 'Obi' },
    }) as any;

  beforeEach(() => jest.clearAllMocks());

  it('lets whoever may use the switch accept for the church', async () => {
    has.mockResolvedValue(true);
    await ctrl.accept({ version: 2, via: 'tickets' }, admin(false));
    expect(has).toHaveBeenCalledWith(
      expect.anything(),
      AdminPermission.EVENTS_WRITE,
    );
    expect(terms.accept).toHaveBeenCalledWith(
      2,
      { id: 'a1', name: 'Ada Obi' },
      'tickets',
    );
  });

  it('keeps the listing to owners', async () => {
    has.mockResolvedValue(true);
    await expect(
      ctrl.accept({ version: 2, via: 'listing' }, admin(false)),
    ).rejects.toThrow(ForbiddenException);
    await ctrl.accept({ version: 2, via: 'listing' }, admin(true));
    expect(terms.accept).toHaveBeenCalledTimes(1);
  });

  it('refuses someone without the permission', async () => {
    has.mockResolvedValue(false);
    await expect(
      ctrl.accept({ version: 2, via: 'giving' }, admin(false)),
    ).rejects.toThrow(ForbiddenException);
  });
});
