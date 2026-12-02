import { ValidateBy, ValidationOptions } from 'class-validator';
import { isOwnUrl } from '../../tenant/utility/cors-origin-validator';

// Payment return links may only lead back to our own apps, never to another site.
export function IsOwnUrl(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isOwnUrl',
      validator: {
        validate: (value) => isOwnUrl(value),
        defaultMessage: () => 'That return link must lead back to Discuva.',
      },
    },
    options,
  );
}
