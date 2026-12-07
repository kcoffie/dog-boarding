import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAllRows';
import { useAuth } from '../context/AuthContext';

/**
 * Newest arrival first (times compared as moments: Supabase writes "+00:00"). The rows come in id
 * order and the sort is stable, so the same arrival stays in id order.
 */
export function sortNewestArrivalFirst(rows) {
  return [...rows].sort((a, b) => Date.parse(b.arrival_datetime) - Date.parse(a.arrival_datetime));
}

export function useBoardings() {
  const { user } = useAuth();
  const [boardings, setBoardings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchBoardings = useCallback(async () => {
    if (!user) {
      setBoardings([]);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);

      // Every row, in pages keyed by id: one query stops at Supabase's 1,000 rows (#314)
      const rows = await fetchAllRows((afterId, limit) => {
        const query = supabase.from('boardings').select('*').order('id').limit(limit);
        return afterId === null ? query : query.gt('id', afterId);
      });
      const data = sortNewestArrivalFirst(rows);

      // Transform from DB format to app format
      setBoardings(data.map(b => ({
        id: b.id,
        dogId: b.dog_id,
        arrivalDateTime: b.arrival_datetime,
        departureDateTime: b.departure_datetime,
        arrivalAmPm: b.arrival_ampm ?? null,
        departureAmPm: b.departure_ampm ?? null,
        nightRate: b.night_rate != null ? parseFloat(b.night_rate) : null,
        billedAmount: b.billed_amount != null ? parseFloat(b.billed_amount) : null,
        source: b.source ?? null,
        bookingStatus: b.booking_status ?? 'confirmed',
        cancelledAt: b.cancelled_at ?? null,
      })));
    } catch (err) {
      console.error('Error fetching boardings:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchBoardings();
  }, [fetchBoardings]);

  return {
    boardings,
    loading,
    error,
    refresh: fetchBoardings,
  };
}
