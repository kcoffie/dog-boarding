// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

// Mock dependencies before imports
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'user-123', email: 'test@test.com' } }),
}));

// Create stable mock data reference
const mockData = { boardings: [], error: null, orders: [] };

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => ({
      // Answers order('id').gt('id', after).limit(n) as PostgREST does, cut at 1,000 rows (production's max-rows)
      select: vi.fn(() => {
        const ask = { after: null, limit: Infinity };
        const query = {
          order: vi.fn((column) => { mockData.orders.push(column); return query; }),
          limit: vi.fn((n) => { ask.limit = n; return query; }),
          gt: vi.fn((column, value) => { ask.after = value; return query; }),
          then: (resolve, reject) => Promise.resolve(mockData.error
            ? { data: null, error: mockData.error }
            : {
              data: [...mockData.boardings].sort((a, b) => (a.id < b.id ? -1 : 1))
                .filter((b) => ask.after === null || b.id > ask.after).slice(0, Math.min(ask.limit, 1000)),
              error: null,
            }).then(resolve, reject),
        };
        return query;
      }),
      insert: vi.fn(() => ({
        select: vi.fn(() => ({
          single: vi.fn(() => Promise.resolve({
            data: {
              id: 'new-boarding',
              dog_id: 'dog-1',
              arrival_datetime: '2024-01-15T10:00:00Z',
              departure_datetime: '2024-01-18T14:00:00Z',
            },
            error: null
          })),
        })),
      })),
      update: vi.fn(() => ({
        eq: vi.fn(() => Promise.resolve({ error: null })),
      })),
      delete: vi.fn(() => ({
        eq: vi.fn(() => Promise.resolve({ error: null })),
      })),
    })),
  },
}));

import { useBoardings } from '../../hooks/useBoardings';

/**
 * @requirements REQ-036
 */
describe('REQ-036: useBoardings Hook (boardings come only from the sync)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockData.boardings = [
      {
        id: 'boarding-1',
        dog_id: 'dog-1',
        arrival_datetime: '2024-01-10T10:00:00Z',
        departure_datetime: '2024-01-15T14:00:00Z',
      },
      {
        id: 'boarding-2',
        dog_id: 'dog-2',
        arrival_datetime: '2024-01-12T09:00:00Z',
        departure_datetime: '2024-01-14T16:00:00Z',
      },
    ];
    mockData.error = null;
    mockData.orders = [];
  });

  it('returns initial state with expected properties', () => {
    const { result } = renderHook(() => useBoardings());

    expect(result.current).toHaveProperty('boardings');
    expect(result.current).toHaveProperty('loading');
    expect(result.current).toHaveProperty('error');
  });

  it("can't add, edit or delete a boarding by hand (the booking site is the source of truth)", () => {
    const { result } = renderHook(() => useBoardings());
    for (const write of ['addBoarding', 'addBoardings', 'updateBoarding', 'deleteBoarding', 'deleteBoardingsForDog']) {
      expect(result.current).not.toHaveProperty(write);
    }
  });

  it('provides refresh as a function', () => {
    const { result } = renderHook(() => useBoardings());
    expect(typeof result.current.refresh).toBe('function');
  });

  it('starts with loading state true', () => {
    const { result } = renderHook(() => useBoardings());
    expect(result.current.loading).toBe(true);
  });

  it('initializes with empty boardings array', () => {
    const { result } = renderHook(() => useBoardings());
    expect(Array.isArray(result.current.boardings)).toBe(true);
  });

  it('fetches boardings on mount', async () => {
    const { result } = renderHook(() => useBoardings());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.boardings.length).toBe(2);
  });

  it('loads every boarding past Supabase\'s 1,000 rows per answer (#314)', async () => {
    mockData.boardings = Array.from({ length: 1234 }, (_, i) => ({
      id: `boarding-${String(i + 1).padStart(4, '0')}`, dog_id: 'dog-1',
      arrival_datetime: '2024-01-10T10:00:00Z', departure_datetime: '2024-01-15T14:00:00Z',
    }));
    const { result } = renderHook(() => useBoardings());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.boardings.length).toBe(1234);
    expect(new Set(result.current.boardings.map((b) => b.id)).size).toBe(1234);
  });

  it('pages are keyed by id', async () => {
    const { result } = renderHook(() => useBoardings());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(mockData.orders[0]).toBe('id');
  });

  it('shows the newest arrival first, then by id on the same arrival', async () => {
    mockData.boardings = [
      { id: 'b-a', dog_id: 'd1', arrival_datetime: '2024-01-10T10:00:00+00:00', departure_datetime: '2024-01-12T10:00:00Z' },
      { id: 'b-c', dog_id: 'd2', arrival_datetime: '2024-01-20T10:00:00Z', departure_datetime: '2024-01-22T10:00:00Z' },
      { id: 'b-b', dog_id: 'd3', arrival_datetime: '2024-01-20T10:00:00.000Z', departure_datetime: '2024-01-22T10:00:00Z' },
      { id: 'b-d', dog_id: 'd4', arrival_datetime: '2024-01-15T10:00:00+00:00', departure_datetime: '2024-01-16T10:00:00Z' },
    ];
    const { result } = renderHook(() => useBoardings());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.boardings.map((b) => b.id)).toEqual(['b-b', 'b-c', 'b-d', 'b-a']);
  });

  it('an error while loading shows the error, not a short list', async () => {
    mockData.error = { message: 'canceling statement due to statement timeout' };
    const { result } = renderHook(() => useBoardings());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('canceling statement due to statement timeout');
    expect(result.current.boardings).toEqual([]);
  });

  describe('Boarding Data Structure', () => {
    it('transforms boardings from DB format to app format', async () => {
      const { result } = renderHook(() => useBoardings());

      await waitFor(() => {
        expect(result.current.loading).toBe(false);
      });

      const boarding = result.current.boardings[0];
      expect(boarding).toHaveProperty('id');
      expect(boarding).toHaveProperty('dogId');
      expect(boarding).toHaveProperty('arrivalDateTime');
      expect(boarding).toHaveProperty('departureDateTime');
    });
  });
});
