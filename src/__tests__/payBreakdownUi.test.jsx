// @vitest-environment jsdom
/**
 * Pay breakdown in the app (#314): the Breakdown button, the viewer (Print, Share, Download) and
 * fetching the image as the signed-in user.
 * @requirements REQ-046
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const getSession = vi.fn(async () => ({ data: { session: { access_token: 'jwt-1' } } }));
vi.mock('../lib/supabase', () => ({ supabase: { auth: { getSession } } }));
vi.mock('../context/DataContext', () => ({ useData: vi.fn() }));

const { useData } = await import('../context/DataContext');
const { default: PayrollPage } = await import('../pages/PayrollPage');
const { default: PayBreakdownDialog } = await import('../components/PayBreakdownDialog');
const { loadBreakdownImage, breakdownFileName, printImage, PRINT_ID } = await import('../lib/payBreakdownClient');

// A plain fake: a real Response with a jsdom Blob fails on some Node versions (CI).
const okPng = () => ({ ok: true, status: 200, blob: async () => new Blob(['png'], { type: 'image/png' }) });
const ID = '3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f';
const LINES = { '2099-06-15': { percentage: 65, dogs: [], gross: 0, share: 0, dayDogs: [], dayGross: 0, credit: 0 } };
const pay = (over = {}) => ({
  id: ID, employeeName: 'Alex Sample', amount: 65, nights: 1, dates: ['2099-06-15'], startDate: '2099-06-15',
  endDate: '2099-06-15', paidDate: '2099-06-20', nightLines: LINES, ...over,
});

beforeEach(() => {
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:breakdown-1');
  globalThis.URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  delete navigator.canShare;
  delete navigator.share;
  vi.unstubAllGlobals();
});

describe('REQ-046: the Breakdown button in Payment History', () => {
  const pageData = (payments) => ({
    dogs: [], boardings: [], payments, nightAssignments: [], getNetPercentageForDate: () => 65,
    getNightAssignment: () => '', addPayment: vi.fn(), deletePayment: vi.fn(),
  });

  it('a payment with a stored breakdown has the button (phone and desktop layouts)', () => {
    useData.mockReturnValue(pageData([pay()]));
    render(<PayrollPage />);
    expect(screen.getAllByRole('button', { name: 'Breakdown' })).toHaveLength(2);
  });

  it('a payment from before breakdowns were stored has none', () => {
    useData.mockReturnValue(pageData([pay({ nightLines: null })]));
    render(<PayrollPage />);
    expect(screen.queryByRole('button', { name: 'Breakdown' })).not.toBeInTheDocument();
  });

  it('pressing it opens the viewer for that payment', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okPng()));
    useData.mockReturnValue(pageData([pay()]));
    render(<PayrollPage />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Breakdown' })[0]);
    expect(screen.getByRole('dialog', { name: 'Pay breakdown: Alex Sample' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('img', { name: 'Pay breakdown for Alex Sample' })).toBeInTheDocument());
  });
});

describe('REQ-046: the viewer', () => {
  const blob = new Blob(['png-bytes'], { type: 'image/png' });

  it('shows the image, and Download saves it under the employee\'s name and first night', async () => {
    render(<PayBreakdownDialog payment={pay()} onClose={vi.fn()} loadImage={async () => blob} />);
    const img = await screen.findByRole('img', { name: 'Pay breakdown for Alex Sample' });
    expect(img.getAttribute('src')).toBe('blob:breakdown-1');
    const link = screen.getByRole('link', { name: 'Download' });
    expect(link.getAttribute('download')).toBe('pay-breakdown-alex-sample-2099-06-15.png');
    expect(link.getAttribute('href')).toBe('blob:breakdown-1');
    expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument();
  });

  it('asks for the image of this payment, once, when it opens', async () => {
    const loadImage = vi.fn(async () => blob);
    render(<PayBreakdownDialog payment={pay()} onClose={vi.fn()} loadImage={loadImage} />);
    await screen.findByRole('img');
    expect(loadImage).toHaveBeenCalledTimes(1);
    expect(loadImage).toHaveBeenCalledWith(ID);
  });

  it('the server\'s reason shows when there is no image, and no buttons', async () => {
    render(<PayBreakdownDialog payment={pay()} onClose={vi.fn()} loadImage={async () => { throw new Error('This payment was made before breakdowns were saved, so it has none'); }} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('This payment was made before breakdowns were saved, so it has none');
    expect(screen.queryByRole('link', { name: 'Download' })).not.toBeInTheDocument();
  });

  it('no Share button where the browser can\'t share files', async () => {
    render(<PayBreakdownDialog payment={pay()} onClose={vi.fn()} loadImage={async () => blob} />);
    await screen.findByRole('img');
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
  });

  it('Share hands the phone the PNG file, named as Download names it', async () => {
    navigator.canShare = vi.fn(() => true);
    navigator.share = vi.fn(async () => {});
    render(<PayBreakdownDialog payment={pay()} onClose={vi.fn()} loadImage={async () => blob} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Share' }));
    expect(navigator.share).toHaveBeenCalledTimes(1);
    const [shared] = navigator.share.mock.calls[0];
    expect(Object.keys(shared)).toEqual(['files']);
    const { files } = shared;
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('pay-breakdown-alex-sample-2099-06-15.png');
    expect(files[0].type).toBe('image/png');
  });

  it('a failed share says to use Download; a cancelled one says nothing', async () => {
    navigator.canShare = () => true;
    navigator.share = vi.fn().mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'AbortError' }))
      .mockRejectedValueOnce(new Error('denied'));
    render(<PayBreakdownDialog payment={pay()} onClose={vi.fn()} loadImage={async () => blob} />);
    const share = await screen.findByRole('button', { name: 'Share' });
    fireEvent.click(share);
    await waitFor(() => expect(navigator.share).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(share);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sharing didn’t work. Use Download instead.');
  });

  it('closing lets go of the image', async () => {
    const { unmount } = render(<PayBreakdownDialog payment={pay()} onClose={vi.fn()} loadImage={async () => blob} />);
    await screen.findByRole('img');
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:breakdown-1');
  });
});

describe('REQ-046: Print prints only the picture', () => {
  const fakeWindow = () => {
    const listeners = {};
    const win = {
      document,
      seen: undefined,
      print: vi.fn(() => {
        // While the print sheet is up, the page holds a print-only copy of the picture.
        win.seen = document.getElementById(PRINT_ID)?.querySelector('img')?.getAttribute('src');
      }),
      addEventListener: vi.fn((name, fn) => { listeners[name] = fn; }),
      fire: (name) => listeners[name]?.(),
    };
    return win;
  };

  it('adds a print-only copy of the image, hides the rest of the page when printing, and prints at once', () => {
    const win = fakeWindow();
    printImage('blob:breakdown-1', win);
    expect(win.print).toHaveBeenCalledTimes(1);
    expect(win.seen).toBe('blob:breakdown-1');
    const css = document.getElementById(PRINT_ID).querySelector('style').textContent;
    expect(css).toContain('@media print');
    // The rest of the page leaves the layout, so no blank pages follow the picture.
    expect(css).toContain(`body > :not(#${PRINT_ID}) { display: none !important; }`);
    expect(css).toContain('body * { visibility: hidden !important; }');
    expect(css).toContain(`#${PRINT_ID}, #${PRINT_ID} * { visibility: visible !important; }`);
    expect(document.getElementById(PRINT_ID).querySelector('img').alt).toBe('Pay breakdown');
    expect(win.addEventListener).toHaveBeenCalledWith('afterprint', expect.any(Function), { once: true });
    win.fire('afterprint');
  });

  it('the copy is removed after printing, and a second print never leaves two', () => {
    const win = fakeWindow();
    printImage('blob:a', win);
    printImage('blob:b', win);
    expect(document.querySelectorAll(`#${PRINT_ID}`)).toHaveLength(1);
    win.fire('afterprint');
    expect(document.getElementById(PRINT_ID)).toBeNull();
  });

  it('the Print button prints straight from the tap, and closing the viewer removes any copy left', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    const { unmount } = render(<PayBreakdownDialog payment={pay()} onClose={vi.fn()} loadImage={async () => new Blob(['x'])} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Print' }));
    expect(print).toHaveBeenCalledTimes(1);
    expect(document.getElementById(PRINT_ID).querySelector('img').getAttribute('src')).toBe('blob:breakdown-1');
    unmount();
    expect(document.getElementById(PRINT_ID)).toBeNull();
    print.mockRestore();
  });
});

describe('REQ-046: fetching the image', () => {
  it('asks as the signed-in user, never from a cache', async () => {
    const fetchSpy = vi.fn(async () => okPng());
    vi.stubGlobal('fetch', fetchSpy);
    await loadBreakdownImage(ID);
    expect(fetchSpy).toHaveBeenCalledWith(`/api/roster-image?kind=pay&payment=${ID}`, {
      headers: { Authorization: 'Bearer jwt-1' }, cache: 'no-store',
    });
  });

  it('with no session it still asks, with an empty token, and the server refuses it', async () => {
    getSession.mockResolvedValueOnce({ data: { session: null } });
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }));
    vi.stubGlobal('fetch', fetchSpy);
    await expect(loadBreakdownImage(ID)).rejects.toThrow('Unauthorized');
    expect(fetchSpy.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer ' });
  });

  it('a refusal throws the server\'s reason', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'No such payment (or it was deleted)' }), { status: 404 })));
    await expect(loadBreakdownImage(ID)).rejects.toThrow('No such payment (or it was deleted)');
  });

  it('a refusal with no reason names the status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('gateway', { status: 502 })));
    await expect(loadBreakdownImage(ID)).rejects.toThrow('The image could not be loaded (HTTP 502)');
  });

  it('file names are lower case with dashes, and a missing name says "employee"', () => {
    expect(breakdownFileName('Alex  Sample-Jr.', '2099-06-15')).toBe('pay-breakdown-alex-sample-jr-2099-06-15.png');
    expect(breakdownFileName('', '2099-06-15')).toBe('pay-breakdown-employee-2099-06-15.png');
    expect(breakdownFileName('!!!', '2099-06-15')).toBe('pay-breakdown-employee-2099-06-15.png');
  });
});
