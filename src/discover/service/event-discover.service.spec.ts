import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EventDiscoverService } from './event-discover.service';
import { Event } from '../../event/entity/event.entity';
import {
  EventMinister,
  EventMinisterRole,
} from '../../event/entity/event-minister.entity';

describe('EventDiscoverService', () => {
  const eventRepo = { findOne: jest.fn(), update: jest.fn() };
  const ministerRepo = { find: jest.fn() };
  const cloudinary = { uploadBuffer: jest.fn(), deleteByPublicId: jest.fn() };
  const queue = { isOnFor: jest.fn().mockResolvedValue(true) };
  const cls = { get: () => 't1' };
  const manager = { update: jest.fn(), delete: jest.fn(), insert: jest.fn() };
  let service: EventDiscoverService;
  const event = {
    id: 'e1',
    audience: 'EVERYONE',
    showOnDiscover: false,
    posterUrl: null,
    posterPublicId: 'old-poster',
  };

  const copyRepo = { findOne: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    copyRepo.findOne.mockResolvedValue(null);
    eventRepo.findOne.mockResolvedValue(event);
    ministerRepo.find.mockResolvedValue([]);
    service = new EventDiscoverService(
      eventRepo as any,
      ministerRepo as any,
      copyRepo as any,
      cloudinary as any,
      queue as any,
      cls as any,
      { tx: manager } as any,
    );
  });

  it('says the public page is live only once copied and not hidden', async () => {
    queue.isOnFor.mockResolvedValue(true);
    expect((await service.get('e1')).live).toBe(false);
    copyRepo.findOne.mockResolvedValue({ eventId: 'e1', hiddenAt: null });
    expect((await service.get('e1')).live).toBe(true);
    copyRepo.findOne.mockResolvedValue({ eventId: 'e1', hiddenAt: new Date() });
    expect((await service.get('e1')).live).toBe(false);
  });

  it('switches an event on with its ministers in order', async () => {
    ministerRepo.find.mockResolvedValueOnce([
      { id: 'm0', photoPublicId: 'gone' },
      { id: 'm1', photoPublicId: 'kept' },
    ]);
    await service.update('e1', {
      showOnDiscover: true,
      ministers: [
        {
          name: ' Minister Ada Eze ',
          role: EventMinisterRole.MUSIC_MINISTER,
          link: 'https://youtube.com/@ada',
          photoUrl: 'https://res.cloudinary.com/x.jpg',
          photoPublicId: 'kept',
        },
        { name: 'Pastor Kunle', role: EventMinisterRole.SPEAKER },
      ],
    });
    expect(manager.update).toHaveBeenCalledWith(Event, 'e1', {
      showOnDiscover: true,
    });
    expect(manager.delete).toHaveBeenCalledWith(EventMinister, {
      event: { id: 'e1' },
    });
    expect(manager.insert.mock.calls[0][1]).toEqual([
      {
        event: { id: 'e1' },
        name: 'Minister Ada Eze',
        role: 'MUSIC_MINISTER',
        link: 'https://youtube.com/@ada',
        photoUrl: 'https://res.cloudinary.com/x.jpg',
        photoPublicId: 'kept',
        sortOrder: 0,
      },
      {
        event: { id: 'e1' },
        name: 'Pastor Kunle',
        role: 'SPEAKER',
        link: null,
        photoUrl: null,
        photoPublicId: null,
        sortOrder: 1,
      },
    ]);
    expect(cloudinary.deleteByPublicId).toHaveBeenCalledWith('gone', 'image');
    expect(cloudinary.deleteByPublicId).not.toHaveBeenCalledWith(
      'kept',
      'image',
    );
  });

  it('only shows events open to everyone', async () => {
    eventRepo.findOne.mockResolvedValue({ ...event, audience: 'WORKERS' });
    await expect(
      service.update('e1', { showOnDiscover: true, ministers: [] }),
    ).rejects.toThrow(BadRequestException);
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('replaces the poster and removes the old one', async () => {
    cloudinary.uploadBuffer.mockResolvedValue({
      secureUrl: 'https://res.cloudinary.com/new.jpg',
      publicId: 'new-poster',
    });
    expect(
      await service.setPoster('e1', {
        buffer: Buffer.from('x'),
        mimetype: 'image/jpeg',
      } as any),
    ).toEqual({ posterUrl: 'https://res.cloudinary.com/new.jpg' });
    expect(eventRepo.update).toHaveBeenCalledWith('e1', {
      posterUrl: 'https://res.cloudinary.com/new.jpg',
      posterPublicId: 'new-poster',
    });
    expect(cloudinary.deleteByPublicId).toHaveBeenCalledWith(
      'old-poster',
      'image',
    );
  });

  it('is not found for an unknown event', async () => {
    eventRepo.findOne.mockResolvedValue(null);
    await expect(service.get('nope')).rejects.toThrow(NotFoundException);
  });
});
