// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

/**
 * #7755: opening a Premium cloud-sync row while signed out went to /user,
 * which showed "Loading profile..." for a second before bouncing to /auth.
 * A signed-out reader now goes straight to sign-in; a signed-in free one
 * still gets the plans page.
 */

const push = vi.fn();
const auth = vi.hoisted(() => ({
  user: null as { id: string } | null,
  token: null as string | null,
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
// One object for every render, as in the app: the panel's loads run when it changes.
vi.mock('@/context/EnvContext', () => {
  const env = { envConfig: {}, appService: { isDesktopApp: true, isMacOSApp: true } };
  return { useEnv: () => env };
});
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: auth.user, token: auth.token }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, o?: Record<string, unknown>) =>
    s.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? '')),
}));
vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: 'free', customizationPurchased: false }),
}));
vi.mock('@/store/settingsStore', () => {
  const store = () => ({
    settings: {},
    requestedSubPage: null,
    setRequestedSubPage: vi.fn(),
  });
  return { useSettingsStore: Object.assign(store, { getState: store }) };
});
vi.mock('@/services/sync/dataFlow/connectors', () => ({ getFlowConnectors: () => [] }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
  isWebAppPlatform: () => false,
}));
vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'macos' }));
vi.mock('@/app/opds/components/CatalogManager', () => ({ CatalogManager: () => null }));

import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import IntegrationsPanel from '@/components/settings/IntegrationsPanel';

const premiumRows = ['Google Drive', 'WebDAV', 'S3 Storage', 'OneDrive', 'iCloud'];

afterEach(() => {
  cleanup();
  push.mockClear();
  auth.user = null;
  auth.token = null;
});

describe('IntegrationsPanel cloud-sync rows (unlocked locally)', () => {
  it.each(
    premiumRows,
  )('opens %s config directly without sign-in redirect when signed out', (title) => {
    render(<IntegrationsPanel />);
    expect(screen.queryByText('Premium')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: title }));
    expect(push).not.toHaveBeenCalled();
  });

  it.each(
    premiumRows,
  )('opens %s config directly without upgrade redirect on a free plan', (title) => {
    auth.user = { id: 'u1' };
    render(<IntegrationsPanel />);
    expect(screen.queryByText('Premium')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: title }));
    expect(push).not.toHaveBeenCalled();
  });
});

// Readest Cloud's AI and the reader's own services, which are premium as custom translators are.
describe('IntegrationsPanel AI Services', () => {
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
  const open = (plan?: string) => {
    if (plan) {
      auth.user = { id: 'u1' };
      auth.token = `${encode({ alg: 'none' })}.${encode({ plan })}.sig`;
    }
    useCustomTranslatorStore.setState({ translators: [], loaded: true });
    render(<IntegrationsPanel />);
    fireEvent.click(screen.getByRole('button', { name: /^AI Services/ }));
  };

  const cloud = () => screen.getByRole('button', { name: /^Readest Cloud AI/ });
  const add = () => screen.getByRole('button', { name: /^Add AI Service/ });

  it('lists Readest Cloud AI for everyone, asks signed-out readers to sign in for cloud, and unlocks custom AI services', () => {
    open();
    expect(push).not.toHaveBeenCalled();
    expect(cloud().textContent).toContain('Sign in to use it.');
    expect(add().textContent).not.toContain('Premium');
    fireEvent.click(cloud());
    expect(push.mock.calls.map(([url]) => url)).toEqual([
      expect.stringMatching(/^\/auth\?redirect=/),
    ]);
    fireEvent.click(add());
    expect(screen.getByLabelText('Base URL')).toBeTruthy();
  });

  it('includes Readest Cloud AI on a free plan and unlocks custom AI services directly', () => {
    open('free');
    expect(cloud().textContent).toContain('Included with your account');
    expect(add().textContent).not.toContain('Premium');
    fireEvent.click(add());
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Base URL')).toBeTruthy();
  });

  it('has no Readest Cloud AI on a self-hosted server', () => {
    vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', 'true');
    onTestFinished(() => void vi.unstubAllEnvs());
    open();
    expect(screen.queryByRole('button', { name: /^Readest Cloud AI/ })).toBeNull();
    expect(screen.queryByText(/Readest Cloud AI/)).toBeNull();
    expect(add().textContent).not.toContain('Premium');
  });

  it('adds a service for a subscriber, asking nothing about DeepL', () => {
    open('plus');
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Add AI Service' }));
    expect(screen.getByLabelText('Base URL')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Type' })).toBeNull();
  });
});
