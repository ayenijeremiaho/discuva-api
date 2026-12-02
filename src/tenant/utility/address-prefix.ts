import { OrganisationTypeEnum } from '../enum/organisation-type.enum';

// NGOs and communities are told apart from churches by their address; churches have none.
export const ADDRESS_PREFIX: Record<OrganisationTypeEnum, string> = {
  [OrganisationTypeEnum.CHURCH]: '',
  [OrganisationTypeEnum.MINISTRY]: 'ngo-',
  [OrganisationTypeEnum.GROUP]: 'grp-',
};

// Never an address on their own, so no church (or its branches) can look like a prefixed one.
export const PREFIX_WORDS = new Set(['ngo', 'grp']);

const NAME = '[a-z0-9]{1,59}';
// Sign-up shape for any type: an optional prefix, then letters and numbers.
export const SIGNUP_ADDRESS = new RegExp(`^(?:(?:ngo|grp)-)?${NAME}$`);

export function addressFitsType(
  address: string,
  orgType: OrganisationTypeEnum,
): boolean {
  const prefix = ADDRESS_PREFIX[orgType] ?? '';
  return new RegExp(`^${prefix}${prefix ? NAME : '[a-z0-9]{1,63}'}$`).test(
    address,
  );
}

export function withoutPrefix(address: string): string {
  return address.replace(/^(?:ngo|grp)-/, '');
}

export function prefixHint(orgType: OrganisationTypeEnum): string {
  const prefix = ADDRESS_PREFIX[orgType];
  return prefix
    ? `Start the address with ${prefix} and use lowercase letters and numbers after it.`
    : 'Use lowercase letters and numbers only. Hyphens are kept for branch addresses.';
}
