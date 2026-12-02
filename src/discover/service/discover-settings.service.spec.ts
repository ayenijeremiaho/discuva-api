import { ConflictException } from '@nestjs/common';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DiscoverSettingsService } from './discover-settings.service';
import { mockDiscoverTerms } from '../../discover-terms/testing/discover-terms.mock';

let terms: ReturnType<typeof mockDiscoverTerms>;

describe('DiscoverSettingsService', () => {
  const settingsRepo = {
    findOne: jest.fn(),
    create: jest.fn((v) => ({ hiddenSeries: [], seriesNotes: {}, ...v })),
    save: jest.fn(async (v) => v),
  };
  const listingRepo = { findOne: jest.fn() };
  const seriesRepo = { find: jest.fn() };
  const pageRepo = { find: jest.fn(), exists: jest.fn() };
  const listings = { previewHere: jest.fn() };
  const queue = { rebuildNow: jest.fn() };
  let service: DiscoverSettingsService;

  beforeEach(() => {
    jest.clearAllMocks();
    settingsRepo.findOne.mockResolvedValue(null);
    seriesRepo.find.mockResolvedValue([
      {
        id: 's1',
        name: 'Sunday service',
        recurrencePattern: 'weekly',
        recurrenceInterval: 1,
      },
      {
        id: 's2',
        name: 'Midweek',
        recurrencePattern: 'weekly',
        recurrenceInterval: 1,
      },
    ]);
    pageRepo.find.mockResolvedValue([
      { id: 'p1', title: 'Welcome', slug: 'welcome' },
    ]);
    listings.previewHere.mockResolvedValue({
      row: { name: 'Grace' },
      reason: null,
    });
    listingRepo.findOne.mockResolvedValue(null);
    terms = mockDiscoverTerms();
    service = new DiscoverSettingsService(
      settingsRepo as any,
      listingRepo as any,
      seriesRepo as any,
      pageRepo as any,
      listings as any,
      queue as any,
      terms as any,
    );
  });

  it('shows every open service with its tick, the published pages and a live preview', async () => {
    settingsRepo.findOne.mockResolvedValue({
      hiddenSeries: ['s2'],
      seriesNotes: { s1: 'Yoruba' },
    });
    const view = await service.view('t1');
    expect(view).toMatchObject({
      discoverOn: true,
      listed: true,
      notListedReason: null,
      visitExpiryDays: 7,
      posterStyle: null,
      pages: [{ id: 'p1', title: 'Welcome', slug: 'welcome' }],
      preview: { name: 'Grace' },
    });
    expect(view.services.map((s) => [s.id, s.shown, s.note])).toEqual([
      ['s1', true, 'Yoruba'],
      ['s2', false, null],
    ]);
  });

  it('tells the admin when staff hid the listing', async () => {
    listingRepo.findOne.mockResolvedValue({
      hiddenAt: new Date('2026-11-18'),
      hiddenReason: 'Spam',
    });
    expect((await service.view('t1')).hiddenByStaff).toMatchObject({
      reason: 'Spam',
    });
  });

  it('only lets an owner show or hide the listing', async () => {
    await expect(
      service.update('t1', false, { listed: false }),
    ).rejects.toThrow(ForbiddenException);
    await service.update('t1', true, { listed: false });
    expect(settingsRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ listed: false }),
    );
  });

  it('asks for the Discover terms before the listing is switched back on', async () => {
    settingsRepo.findOne.mockResolvedValue({ id: 1, listed: false });
    terms.require.mockRejectedValue(new ConflictException('Accept'));
    await expect(service.update('t1', true, { listed: true })).rejects.toThrow(
      ConflictException,
    );
    expect(settingsRepo.save).not.toHaveBeenCalled();
    terms.require.mockClear();
    await service.update('t1', true, { listed: false });
    expect(terms.require).not.toHaveBeenCalled();
  });

  it('lets any profile editor choose services, notes and the town', async () => {
    await service.update('t1', false, {
      hiddenSeries: [
        '5f0c2c4e-1111-4b8a-9c3d-000000000001',
        '5f0c2c4e-1111-4b8a-9c3d-000000000001',
      ],
      seriesNotes: {
        '5f0c2c4e-1111-4b8a-9c3d-000000000002': '  ' + 'x'.repeat(200),
        bad: 'nope',
      },
      town: '  Opebi ',
    });
    const saved = settingsRepo.save.mock.calls[0][0];
    expect(saved.hiddenSeries).toEqual([
      '5f0c2c4e-1111-4b8a-9c3d-000000000001',
    ]);
    expect(Object.keys(saved.seriesNotes)).toEqual([
      '5f0c2c4e-1111-4b8a-9c3d-000000000002',
    ]);
    expect(
      saved.seriesNotes['5f0c2c4e-1111-4b8a-9c3d-000000000002'],
    ).toHaveLength(120);
    expect(saved.town).toBe('Opebi');
    expect(queue.rebuildNow).toHaveBeenCalledWith('t1');
  });

  it('saves the event poster colour and rebuilds, or Mixed with null', async () => {
    await service.update('t1', false, { posterStyle: 'plum' });
    expect(settingsRepo.save.mock.calls[0][0].posterStyle).toBe('plum');
    expect(queue.rebuildNow).toHaveBeenCalledWith('t1');
    await service.update('t1', false, { posterStyle: null });
    expect(settingsRepo.save.mock.calls[1][0].posterStyle).toBeNull();
  });

  it('refuses a page that is not published', async () => {
    pageRepo.exists.mockResolvedValue(false);
    await expect(service.update('t1', false, { pageId: 'p9' })).rejects.toThrow(
      BadRequestException,
    );
    expect(settingsRepo.save).not.toHaveBeenCalled();
  });
});
