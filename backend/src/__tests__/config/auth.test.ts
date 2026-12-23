import { getAuthConfig, resetAuthConfig } from '../../config/auth';

describe('the AUTH_DEV_BYPASS production guard', () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedBypass = process.env.AUTH_DEV_BYPASS;

  const restore = (key: 'NODE_ENV' | 'AUTH_DEV_BYPASS', value: string | undefined): void => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };

  beforeEach(() => {
    resetAuthConfig();
  });

  afterAll(() => {
    restore('NODE_ENV', savedNodeEnv);
    restore('AUTH_DEV_BYPASS', savedBypass);
    resetAuthConfig();
  });

  it.each(['true', '1', 'yes', ' TRUE '])(
    'refuses to load in production with AUTH_DEV_BYPASS=%p',
    (value) => {
      process.env.NODE_ENV = 'production';
      process.env.AUTH_DEV_BYPASS = value;

      expect(() => getAuthConfig()).toThrow(/AUTH_DEV_BYPASS must not be enabled in production/);
      // The failed load is not cached, so a later call refuses too.
      expect(() => getAuthConfig()).toThrow(/AUTH_DEV_BYPASS/);
    },
  );

  it('allows the bypass outside production', () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_DEV_BYPASS = 'true';

    expect(getAuthConfig().devBypass).toBe(true);
  });
});
