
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
  // Loaded on use, so the Payroll page doesn't need the Supabase client just to show a button.
  const { supabase } = await import('./supabase');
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

export const PRINT_ID = 'pay-breakdown-print';

/**
 * Print just the image. A print-only copy is added to this page and everything else is hidden while
 * printing; print() runs straight from the tap. (A hidden iframe prints the whole page on iOS.)
 * The image is already loaded (a blob URL the viewer shows), so nothing waits on a load.
 */
export function printImage(url, win = window) {
  const doc = win.document;
  doc.getElementById(PRINT_ID)?.remove();
  const root = doc.createElement('div');
  root.id = PRINT_ID;
  root.innerHTML = `<style>
    #${PRINT_ID} { display: none; }
    @media print {
      @page { margin: 12mm; }
      body > :not(#${PRINT_ID}) { display: none !important; }
      body * { visibility: hidden !important; }
      #${PRINT_ID}, #${PRINT_ID} * { visibility: visible !important; }
      #${PRINT_ID} { display: block; position: absolute; left: 0; top: 0; width: 100%; }
      #${PRINT_ID} img { width: 100%; }
    }
  </style>`;
  const img = doc.createElement('img');
  img.src = url;
  img.alt = 'Pay breakdown';
  root.appendChild(img);
  doc.body.appendChild(root);
  const done = () => root.remove();
  win.addEventListener('afterprint', done, { once: true });
  win.print();
}
