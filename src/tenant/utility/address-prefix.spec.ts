import { OrganisationTypeEnum } from '../enum/organisation-type.enum';
import {
  addressFitsType,
  SIGNUP_ADDRESS,
  withoutPrefix,
} from './address-prefix';

describe('address prefixes', () => {
  it.each([
    ['grace', OrganisationTypeEnum.CHURCH, true],
    ['ngo-grace', OrganisationTypeEnum.CHURCH, false],
    ['grace-lekki', OrganisationTypeEnum.CHURCH, false],
    ['ngo-hopecare', OrganisationTypeEnum.MINISTRY, true],
    ['hopecare', OrganisationTypeEnum.MINISTRY, false],
    ['grp-hopecare', OrganisationTypeEnum.MINISTRY, false],
    ['ngo-', OrganisationTypeEnum.MINISTRY, false],
    ['grp-biblecircle', OrganisationTypeEnum.GROUP, true],
    ['grp-bible-circle', OrganisationTypeEnum.GROUP, false],
  ])('%s fits %s: %s', (address, type, fits) => {
    expect(addressFitsType(address, type)).toBe(fits);
  });

  it('lets sign-up send a prefixed address but no other hyphen', () => {
    expect(SIGNUP_ADDRESS.test('ngo-hopecare')).toBe(true);
    expect(SIGNUP_ADDRESS.test('grace')).toBe(true);
    expect(SIGNUP_ADDRESS.test('grace-lekki')).toBe(false);
  });

  it('strips only a leading prefix', () => {
    expect(withoutPrefix('ngo-hopecare')).toBe('hopecare');
    expect(withoutPrefix('grace-ngo-x')).toBe('grace-ngo-x');
  });
});
