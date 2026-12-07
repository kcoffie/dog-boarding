// @vitest-environment node
/**
 * The breakdown reads the payment as the signed-in caller (RLS applies), never as the service role,
 * and keeps no session on the server (#314).
 * @requirements REQ-046
 */
import { describe, it, expect, vi } from 'vitest';

const createClient = vi.fn(() => ({}));
vi.mock('@supabase/supabase-js', () => ({ createClient }));
const { callerDb } = await import('../lib/payBreakdown.js');

describe('REQ-046: the payment is read with the caller\'s own token', () => {
  it('uses the anon key with the caller\'s token, and keeps no session', () => {
    callerDb('jwt-abc', { VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon-key', SUPABASE_SERVICE_ROLE_KEY: 'service-key' });
    expect(createClient).toHaveBeenCalledWith('https://example.supabase.co', 'anon-key', {
      global: { headers: { Authorization: 'Bearer jwt-abc' } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    expect(JSON.stringify(createClient.mock.calls)).not.toContain('service-key');
  });
});
