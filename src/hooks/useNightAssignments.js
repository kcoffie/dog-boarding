import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { getEmployeeNameById, getEmployeeIdByName } from '../utils/employeeHelpers';
import { NIGHT_GONE_CODE, NIGHT_GONE_MESSAGE } from '../utils/paidNights';

/**
 * A write by a night's id that changed no row means the night was cleared, re-set or removed
 * since the page loaded (#396): Postgres reports that as success, so it is refused here instead of
 * shown as saved. DataContext refreshes the nights and shows the message.
 */
function mustHaveChanged(data) {
  if (!data?.length) throw Object.assign(new Error(NIGHT_GONE_MESSAGE), { code: NIGHT_GONE_CODE });
}

/** The columns a night write asks back: the screen shows the row as saved, both fields (#396). */
const ROW = 'id, employee_id, worked_following_day';

/** A night as the database returned it, in the app's shape. */
const fromRow = (r) => ({ id: r.id, date: r.date, employeeId: r.employee_id, workedFollowingDay: r.worked_following_day ?? null });

export function useNightAssignments(employees = []) {
  const { user } = useAuth();
  const [nightAssignments, setNightAssignments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchNightAssignments = useCallback(async () => {
    if (!user) {
      setNightAssignments([]);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);

      const { data, error } = await supabase
        .from('night_assignments')
        .select('*');

      if (error) throw error;

      // Transform from DB format to app format (using employee names)
      setNightAssignments(data.map(a => ({
        id: a.id,
        date: a.date,
        employeeId: a.employee_id,
        workedFollowingDay: a.worked_following_day ?? null,
      })));
    } catch (err) {
      console.error('Error fetching night assignments:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchNightAssignments();
  }, [fetchNightAssignments]);

  const setNightAssignment = useCallback(async (date, employeeName) => {
    if (!user) {
      console.warn('setNightAssignment: No user logged in');
      return;
    }

    // Handle N/A specially - it means "no employee needed"
    const isNA = employeeName === 'N/A';
    const employeeId = isNA ? null : getEmployeeIdByName(employees, employeeName);

    // Validate: if not N/A and not empty, we should have found an employee
    if (employeeName && !isNA && !employeeId) {
      console.error('setNightAssignment: Employee not found', { employeeName, availableEmployees: employees.map(e => e.name) });
      throw new Error(`Employee "${employeeName}" not found`);
    }

    const existing = nightAssignments.find(a => a.date === date);

    try {
      if (existing) {
        if (employeeName) {
          // Update existing assignment using id
          const { data, error } = await supabase
            .from('night_assignments')
            .update({
              employee_id: employeeId,
            })
            .eq('id', existing.id)
            .select(ROW);

          if (error) throw error;
          mustHaveChanged(data);

          // Both fields as saved: another tab may have ticked "worked following day" meanwhile
          setNightAssignments(prev => prev.map(a =>
            a.id === existing.id ? { ...fromRow(data[0]), date: a.date } : a
          ));
        } else {
          // Delete assignment (empty string means remove)
          const { data, error } = await supabase
            .from('night_assignments')
            .delete()
            .eq('id', existing.id)
            .select('id');

          if (error) throw error;
          mustHaveChanged(data);

          setNightAssignments(prev => prev.filter(a => a.id !== existing.id));
        }
      } else if (employeeName) {
        // Create new assignment
        const { data, error } = await supabase
          .from('night_assignments')
          .insert([{
            date,
            employee_id: employeeId,
          }])
          .select()
          .single();

        if (error) throw error;

        setNightAssignments(prev => [...prev, {
          id: data.id,
          date: data.date,
          employeeId: data.employee_id,
          workedFollowingDay: data.worked_following_day ?? null,
        }]);
      }
    } catch (err) {
      console.error('Error setting night assignment:', err);
      setError(err.message);
      throw err;
    }
  }, [user, nightAssignments, employees]);

  const getNightAssignment = useCallback((date) => {
    const assignment = nightAssignments.find(a => a.date === date);
    if (!assignment) return '';
    if (assignment.employeeId === null) return 'N/A';
    return getEmployeeNameById(employees, assignment.employeeId) || '';
  }, [nightAssignments, employees]);

  const getWorkedFollowingDay = useCallback((date) => {
    const assignment = nightAssignments.find(a => a.date === date);
    return assignment?.workedFollowingDay ?? null;
  }, [nightAssignments]);

  const setWorkedFollowingDay = useCallback(async (date, value) => {
    if (!user) return;
    const existing = nightAssignments.find(a => a.date === date);
    if (!existing) return;

    const { data, error } = await supabase
      .from('night_assignments')
      .update({ worked_following_day: value })
      .eq('id', existing.id)
      .select(ROW);

    if (error) throw error;
    mustHaveChanged(data);

    // Both fields as saved: another tab may have reassigned the night meanwhile
    setNightAssignments(prev => prev.map(a =>
      a.id === existing.id ? { ...fromRow(data[0]), date: a.date } : a
    ));
  }, [user, nightAssignments]);

  return {
    nightAssignments,
    loading,
    error,
    setNightAssignment,
    getNightAssignment,
    getWorkedFollowingDay,
    setWorkedFollowingDay,
    refresh: fetchNightAssignments,
  };
}
