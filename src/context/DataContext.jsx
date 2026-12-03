import { createContext, useContext, useMemo } from 'react';
import { useSettings as useSupabaseSettings } from '../hooks/useSettings';
import { useEmployees as useSupabaseEmployees } from '../hooks/useEmployees';
import { useDogs as useSupabaseDogs } from '../hooks/useDogs';
import { useBoardings as useSupabaseBoardings } from '../hooks/useBoardings';
import { useNightAssignments as useSupabaseNightAssignments } from '../hooks/useNightAssignments';
import { usePayments as useSupabasePayments } from '../hooks/usePayments';
import { logger } from '../utils/logger';
import {
  paidNightsByDate,
  employeeHasPayments as hasPayments,
  nightWriteMessage,
  paymentSaveMessage,
  employeeDeleteMessage,
  NIGHT_PAID_CODE,
  NIGHT_GONE_CODE,
  NIGHT_CHANGED_CODE,
} from '../utils/paidNights';
import { supabase } from '../lib/supabase';

const DataContext = createContext(null);

export function DataProvider({ children }) {
  // Auth context is used by the hooks internally

  // Use Supabase for net percentage settings when logged in
  const {
    settings: supabaseSettings,
    loading: settingsLoading,
    updateNetPercentage: updateSupabaseNetPercentage,
    getNetPercentageForDate: getSupabaseNetPercentageForDate,
  } = useSupabaseSettings();

  // Use Supabase for employees
  const {
    employees: supabaseEmployees,
    loading: employeesLoading,
    addEmployee: addSupabaseEmployee,
    deleteEmployee: deleteSupabaseEmployee,
    toggleEmployeeActive: toggleSupabaseEmployeeActive,
    reorderEmployees: reorderSupabaseEmployees,
    sortEmployeesBy: sortSupabaseEmployeesBy,
  } = useSupabaseEmployees();

  // Use Supabase for dogs
  const {
    dogs,
    loading: dogsLoading,
  } = useSupabaseDogs();

  // Use Supabase for boardings
  const {
    boardings,
    loading: boardingsLoading,
  } = useSupabaseBoardings();

  // Use Supabase for night assignments (needs employees for name<->ID conversion)
  const {
    nightAssignments,
    loading: nightAssignmentsLoading,
    setNightAssignment: setSupabaseNightAssignment,
    getNightAssignment: getSupabaseNightAssignment,
    getWorkedFollowingDay: getSupabaseWorkedFollowingDay,
    setWorkedFollowingDay: setSupabaseWorkedFollowingDay,
    refresh: refreshNightAssignments,
  } = useSupabaseNightAssignments(supabaseEmployees);

  // Use Supabase for payments (needs employees for name<->ID conversion)
  const {
    payments,
    deletedPayments,
    loading: paymentsLoading,
    addPayment: addSupabasePayment,
    deletePayment: deleteSupabasePayment,
    refresh: refreshPayments,
  } = useSupabasePayments(supabaseEmployees);

  // A refused write means this page's picture is stale: reload nights and payments (#389).
  const refreshNightsAndPayments = async () => {
    await Promise.allSettled([refreshNightAssignments(), refreshPayments()]);
  };

  // Combine Supabase settings with employees into unified settings object
  const settings = useMemo(() => ({
    netPercentage: supabaseSettings?.netPercentage ?? 65,
    netPercentageHistory: supabaseSettings?.netPercentageHistory ?? [],
    employees: supabaseEmployees ?? [],
  }), [supabaseSettings, supabaseEmployees]);

  // Settings operations - employee sorting is now handled locally in SettingsPage
  const updateSettings = () => {
    // This function is deprecated - employee operations are handled by dedicated functions
    // Keep this stub for backwards compatibility but it's a no-op
  };

  const getNetPercentageForDate = (dateStr) => {
    // Use Supabase function if available
    if (getSupabaseNetPercentageForDate) {
      return getSupabaseNetPercentageForDate(dateStr);
    }
    // Fallback for when not logged in
    return 65;
  };

  const setNetPercentage = async (percentage, effectiveDate = null) => {
    try {
      await updateSupabaseNetPercentage(percentage, effectiveDate);
      if (effectiveDate) {
        logger.settings('Net percentage', `${percentage}% from ${effectiveDate}`);
      } else {
        logger.settings('Net percentage', `${percentage}% (all dates)`);
      }
    } catch (err) {
      console.error('Failed to update net percentage:', err);
      throw err;
    }
  };

  const addEmployee = async (name) => {
    try {
      await addSupabaseEmployee(name);
      logger.settings('Added employee', name);
    } catch (err) {
      console.error('Failed to add employee:', err);
      throw err;
    }
  };

  // One delete: the database removes their (unpaid) nights with them, or refuses the whole thing
  // when they have any payment (#389, Q1, Q4).
  const deleteEmployee = async (name) => {
    try {
      await deleteSupabaseEmployee(name);
      logger.settings('Deleted employee', name);
    } catch (err) {
      console.error('Failed to delete employee:', err);
      await refreshNightsAndPayments();
      throw new Error(employeeDeleteMessage(err), { cause: err });
    }
    await refreshNightAssignments();
  };

  const employeeHasPayments = (name) => {
    const employee = supabaseEmployees.find((e) => e.name === name);
    return hasPayments(employee?.id, payments, deletedPayments);
  };

  const toggleEmployeeActive = async (name) => {
    try {
      await toggleSupabaseEmployeeActive(name);
    } catch (err) {
      console.error('Failed to toggle employee:', err);
      throw err;
    }
  };

  const reorderEmployees = (fromIndex, toIndex) => {
    reorderSupabaseEmployees(fromIndex, toIndex);
  };

  const sortEmployees = (direction) => {
    sortSupabaseEmployeesBy(direction);
  };

  // Night assignment operations (using Supabase)
  const setNightAssignment = async (date, employeeName) => {
    try {
      await setSupabaseNightAssignment(date, employeeName);
      if (employeeName) {
        logger.settings('Assigned', `${date} → ${employeeName}`);
      } else {
        logger.settings('Unassigned', date);
      }
    } catch (err) {
      console.error('Failed to set night assignment:', err);
      throw await nightWriteError(err);
    }
  };

  const setWorkedFollowingDay = async (date, value) => {
    try {
      await setSupabaseWorkedFollowingDay(date, value);
    } catch (err) {
      console.error('Failed to set worked_following_day:', err);
      throw await nightWriteError(err);
    }
  };

  // A paid night (QB001), a night another tab just set (23505) or one that changed since the page
  // loaded (NIGHT_GONE, #396): refresh, then say so in words.
  const nightWriteError = async (err) => {
    if (err?.code === NIGHT_PAID_CODE || err?.code === '23505' || err?.code === NIGHT_GONE_CODE) await refreshNightsAndPayments();
    return new Error(nightWriteMessage(err), { cause: err });
  };

  const getNightAssignment = (date) => {
    return getSupabaseNightAssignment(date);
  };

  const paidNights = useMemo(() => paidNightsByDate(payments), [payments]);
  /** Who a live payment paid for this night, and when; null when the night isn't paid (#389). */
  const getNightPayment = (date) => paidNights[date] ?? null;

  // Payment operations (using Supabase)
  const addPayment = async (payment) => {
    try {
      const newPayment = await addSupabasePayment(payment);
      logger.settings('Payment recorded', `${payment.employeeName}: $${payment.amount.toFixed(2)}`);
      return newPayment;
    } catch (err) {
      console.error('Failed to add payment:', err);
      if (err?.code === NIGHT_CHANGED_CODE) {
        await refreshNightsAndPayments();
        throw new Error(paymentSaveMessage(err), { cause: err });
      }
      throw err;
    }
  };

  // Soft delete with an optional note (#389).
  const deletePayment = async (id, note = '') => {
    const payment = payments.find(p => p.id === id);
    try {
      await deleteSupabasePayment(id, note);
      if (payment) {
        logger.settings('Payment deleted', `${payment.employeeName}: $${payment.amount.toFixed(2)}`);
      }
    } catch (err) {
      console.error('Failed to delete payment:', err);
      throw err;
    }
  };

  // Returns a map of { [dateStr]: string[] } of unique DC/PG pet names for each requested date.
  const queryDaytimePetNames = async (datesToQuery) => {
    if (!datesToQuery || datesToQuery.length === 0) return {};
    const { data, error } = await supabase
      .from('daytime_appointments')
      .select('appointment_date, pet_names')
      .in('appointment_date', datesToQuery)
      .in('service_category', ['DC', 'PG']);
    if (error) {
      console.error('[DataContext] queryDaytimePetNames error:', error);
      return {};
    }
    const result = {};
    for (const row of data ?? []) {
      const d = row.appointment_date;
      if (!result[d]) result[d] = new Set();
      for (const name of row.pet_names ?? []) result[d].add(name);
    }
    for (const d of Object.keys(result)) result[d] = [...result[d]];
    return result;
  };

  const value = {
    // Data
    dogs,
    boardings,
    settings,
    settingsLoading,
    employeesLoading,
    dogsLoading,
    boardingsLoading,
    nightAssignmentsLoading,
    paymentsLoading,
    nightAssignments,
    payments,
    deletedPayments,
    // Dogs and boardings come only from the booking site's sync: no add, edit, delete or deactivate here (#342, #351)
    // Settings operations
    updateSettings,
    getNetPercentageForDate,
    setNetPercentage,
    addEmployee,
    deleteEmployee,
    employeeHasPayments,
    toggleEmployeeActive,
    reorderEmployees,
    sortEmployees,
    // Night assignment operations
    setNightAssignment,
    getNightAssignment,
    getNightPayment,
    getWorkedFollowingDay: getSupabaseWorkedFollowingDay,
    setWorkedFollowingDay,
    queryDaytimePetNames,
    // Payment operations
    addPayment,
    deletePayment,
  };

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useData() {
  const context = useContext(DataContext);
  if (!context) {
    throw new Error('useData must be used within a DataProvider');
  }
  return context;
}
