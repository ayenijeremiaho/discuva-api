import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateDiscoverSettingsDto } from './update-discover-settings.dto';

describe('UpdateDiscoverSettingsDto.posterStyle', () => {
  const errors = (posterStyle: unknown) =>
    validate(plainToInstance(UpdateDiscoverSettingsDto, { posterStyle }));

  it('takes one of the eight colours, or null for Mixed', async () => {
    expect(await errors('midnight')).toHaveLength(0);
    expect(await errors(null)).toHaveLength(0);
  });

  it('refuses any other colour', async () => {
    expect(await errors('#ffffff')).toHaveLength(1);
  });
});
