import {
  classifyConnectionError,
  plainReason,
} from './classify-connection-error';

describe('classifyConnectionError', () => {
  it.each([
    ['Invalid login: 535-5.7.8 Username and Password not accepted', 'config'],
    ['401 Unauthorized', 'config'],
    ['Invalid key', 'config'],
    ['The gracechapel.org domain is not verified', 'config'],
    ['Insufficient balance', 'config'],
    ['400 API key not valid. Please pass a valid API key.', 'config'],
    ['ETIMEDOUT connecting to smtp.gmail.com', 'provider'],
    ['503 Service Unavailable', 'provider'],
    ['Invalid recipient address', 'ignore'],
    ['550 5.1.1 mailbox unavailable', 'ignore'],
    ['SMS sending is available from 8:00am to 7:50pm', 'ignore'],
  ])('%s → %s', (message, expected) => {
    expect(classifyConnectionError(new Error(message))).toBe(expected);
  });

  it('reads Nest exception bodies', () => {
    expect(
      classifyConnectionError({ response: { code: 'SMS_SEND_WINDOW_CLOSED' } }),
    ).toBe('ignore');
  });
});

describe('plainReason', () => {
  it('never repeats a key', () => {
    expect(plainReason('Invalid key sk_live_abcdef123456')).toBe(
      'Invalid key [hidden]',
    );
  });
});
