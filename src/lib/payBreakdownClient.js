import { supabase } from './supabase';

/**
 * The browser side of the pay breakdown (#314): fetching the image and naming the file.
 * @requirements REQ-046
 */

/**
 * Fetch a payment's breakdown PNG as the signed-in user (#314, REQ-046). The server checks the
 * sign-in and reads with this token; the image is never cached.
 * @param {string} paymentId
 * @returns {Promise<Blob>}
 */
export async function loadBreakdownImage(paymentId) {
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token ?? '';
  const res = await fetch(`/api/roster-image?kind=pay&payment=${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `The image could not be loaded (HTTP ${res.status})`);
  }
  return res.blob();
}

/** "pay-breakdown-alex-sample-2099-06-15.png" */
export function breakdownFileName(employeeName, startDate) {
  const who = (employeeName || 'employee').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'employee';
  return `pay-breakdown-${who}-${startDate}.png`;
}
