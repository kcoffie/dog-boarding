import { useState, useRef, useEffect } from 'react';
import { useData } from '../context/DataContext';
import { getDateRange, formatDateShort, getDayOfWeek, isOvernight, isDayPresent, formatName, businessToday } from '../utils/dateUtils';
import { DEFAULT_MATRIX_DAYS } from '../utils/constants';
import EmployeeDropdown from './EmployeeDropdown';
import BoardingFormModal from './BoardingFormModal';
import { useBoardingForms, isBoardingUpcoming } from '../hooks/useBoardingForms';
import { calculateGross, calculateNet, countOvernightDogs as countStays, nightRate, nightStays } from '../utils/calculations';
import { countedBoardings, countsForPay } from '../utils/bookingStatus';

function getFormLinkColor(relevantBoarding, formData) {
  if (!relevantBoarding) return 'text-slate-900';
  if (!formData) return 'text-red-600';
  if (!formData.form_data?.priorityFields?.length) return 'text-amber-600';
  return 'text-indigo-700';
}

function getFormLinkTitle(relevantBoarding, formData) {
  if (!relevantBoarding) return undefined;
  if (!formData) return 'No boarding form found';
  if (!formData.form_data?.priorityFields?.length) return 'Form found — no key fields';
  return 'View boarding form';
}

export default function BoardingMatrix({ startDate, days = DEFAULT_MATRIX_DAYS }) {
  const { dogs, boardings, settings, getNetPercentageForDate, getNightAssignment } = useData();
  const { formsByBoardingId } = useBoardingForms();
  const [dogSortDirection, setDogSortDirection] = useState('asc');
  const [presenceSortDate, setPresenceSortDate] = useState(null);
  const [presenceSortDirection, setPresenceSortDirection] = useState('desc'); // desc = present first
  const [mobileSelectedDate, setMobileSelectedDate] = useState(null);
  const [modalState, setModalState] = useState({ isOpen: false, dog: null, formData: null, boarding: null });
  const dateScrollRef = useRef(null);

  const openFormModal = (dog, relevantBoarding, formData) => {
    setModalState({ isOpen: true, dog, formData: formData || null, boarding: relevantBoarding || null });
  };

  // Find the most imminent current/upcoming boarding for a dog
  const getRelevantBoarding = (dog) => {
    return boardings
      .filter(b => b.dogId === dog.id && isBoardingUpcoming(b))
      .sort((a, b) => new Date(a.arrivalDateTime) - new Date(b.arrivalDateTime))[0] || null;
  };

  const dates = getDateRange(startDate, days);

  // Initialize mobile selected date to today or first date in range
  useEffect(() => {
    if (!mobileSelectedDate || !dates.includes(mobileSelectedDate)) {
      const today = businessToday();
      if (dates.includes(today)) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setMobileSelectedDate(today);
      } else {
         
        setMobileSelectedDate(dates[0]);
      }
    }
  }, [dates, mobileSelectedDate]);

  const toggleDogSort = () => {
    setDogSortDirection(dogSortDirection === 'asc' ? 'desc' : 'asc');
    setPresenceSortDate(null); // Clear presence sort when sorting by name
  };

  const handleDateColumnClick = (dateStr) => {
    if (presenceSortDate === dateStr) {
      // Toggle direction if clicking same date
      setPresenceSortDirection(presenceSortDirection === 'desc' ? 'asc' : 'desc');
    } else {
      // New date, start with present-first
      setPresenceSortDate(dateStr);
      setPresenceSortDirection('desc');
    }
  };

  // Get presence value for sorting: 0 = empty, 1 = overnight, 2 = day-only
  // This ordering means desc sort gives: day-only, overnight, empty
  const getPresenceValue = (dog, dateStr) => {
    const dogBoardings = boardings.filter(b => b.dogId === dog.id);
    let isDay = false;
    let isNight = false;

    for (const boarding of dogBoardings) {
      if (boarding.cancelledAt) continue;
      if (isDayPresent(boarding, dateStr)) isDay = true;
      if (isOvernight(boarding, dateStr)) isNight = true;
    }

    if (isNight) return 1;
    if (isDay) return 2;
    return 0;
  };

  const isWeekend = (dateStr) => {
    const date = new Date(dateStr + 'T00:00:00');
    const day = date.getDay(); // real-moment: a calendar date, not a booking time
    return day === 0 || day === 6; // Sunday or Saturday
  };

  const needsEmployeeAttention = (dateStr) => {
    // Returns true if dogs are overnight but no employee assigned (and not N/A)
    if (settings.employees.length === 0) return false;
    const overnightCount = countOvernightDogs(dateStr);
    if (overnightCount === 0) return false;
    const assignment = getNightAssignment(dateStr);
    return !assignment; // Empty string means unassigned, N/A means covered by owner
  };

  const getColumnBg = (dateStr, isFooter = false) => {
    const needsAttention = needsEmployeeAttention(dateStr);
    const weekend = isWeekend(dateStr);
    if (needsAttention) {
      return isFooter ? 'bg-amber-100/80' : 'bg-amber-50/80';
    }
    if (weekend) {
      return isFooter ? 'bg-slate-100/60' : 'bg-slate-50/80';
    }
    return '';
  };

  const getHeaderColumnBg = (dateStr) => {
    const needsAttention = needsEmployeeAttention(dateStr);
    if (needsAttention) return 'bg-amber-100/80';
    if (isWeekend(dateStr)) return 'bg-slate-100/80';
    return '';
  };

  const formatCurrency = (amount) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount);
  };

  const getPresenceIndicator = (dog, dateStr) => {
    const dogBoardings = boardings.filter(b => b.dogId === dog.id);
    const active = dogBoardings.filter(b => !b.cancelledAt);
    const cancelled = dogBoardings.filter(b => b.cancelledAt);

    let isDay = false;
    let isNight = false;
    let isPending = false;

    for (const boarding of active) {
      if (isDayPresent(boarding, dateStr)) {
        isDay = true;
        if (!countsForPay(boarding.bookingStatus)) isPending = true;
      }
      if (isOvernight(boarding, dateStr)) {
        isNight = true;
        if (!countsForPay(boarding.bookingStatus)) isPending = true;
      }
    }

    if (isNight) {
      return isPending
        ? <div className="w-7 h-7 mx-auto rounded-lg border-2 border-indigo-400 bg-indigo-50" title="Not confirmed: not counted in pay" />
        : <div className="w-7 h-7 mx-auto rounded-lg bg-gradient-to-br from-indigo-500 to-indigo-600 shadow-sm" title="Overnight" />;
    } else if (isDay) {
      return isPending
        ? <div className="w-7 h-7 mx-auto rounded-lg border-2 border-amber-400 bg-amber-50" title="Not confirmed: not counted in pay" />
        : <div className="w-7 h-7 mx-auto rounded-lg bg-gradient-to-br from-amber-400 to-amber-500 shadow-sm" title="Day only" />;
    }

    const hasCancelledPresence = cancelled.some(b =>
      isDayPresent(b, dateStr) || isOvernight(b, dateStr)
    );
    if (hasCancelledPresence) {
      return (
        <div className="w-7 h-7 mx-auto rounded-lg border border-slate-300 bg-slate-100 flex items-center justify-center" title="Cancelled">
          <span className="text-slate-400 text-xs leading-none">✕</span>
        </div>
      );
    }

    return <span className="text-slate-300">—</span>;
  };

  // Nights and money come from the shared calculation, as on Payroll (#342)
  const calculateDayGross = (dateStr) => calculateGross(dogs, boardings, dateStr);

  const calculateDayNet = (dateStr) => calculateNet(calculateDayGross(dateStr), getNetPercentageForDate(dateStr));

  const countOvernightDogs = (dateStr) => countStays(dogs, boardings, dateStr);

  // The night rate(s) this dog's stays in range count at: the booking's price first (#342)
  const nightRateLabel = (dog) => {
    const rates = [...new Set(countedBoardings(boardings)
      .filter(b => b.dogId === dog.id && dates.some(d => isOvernight(b, d)))
      .map(b => nightRate(b, dog)))].sort((a, b) => a - b);
    if (rates.length === 0) return `$${dog.nightRate ?? 0}`;
    if (rates.length === 1) return `$${rates[0]}`;
    return `$${rates[0]}–${rates[rates.length - 1]}`;
  };

  const dogHasPresenceInRange = (dog) => {
    const dogBoardings = boardings.filter(b => b.dogId === dog.id);
    for (const dateStr of dates) {
      for (const boarding of dogBoardings) {
        if (isDayPresent(boarding, dateStr) || isOvernight(boarding, dateStr)) {
          return true;
        }
      }
    }
    return false;
  };

  const dogsWithBoardings = dogs
    .filter(dogHasPresenceInRange)
    .sort((a, b) => {
      // If sorting by presence on a specific date
      if (presenceSortDate) {
        const presenceA = getPresenceValue(a, presenceSortDate);
        const presenceB = getPresenceValue(b, presenceSortDate);
        if (presenceA !== presenceB) {
          // desc = present first (day-only, overnight, empty)
          // asc = empty first (empty, overnight, day-only)
          return presenceSortDirection === 'desc'
            ? presenceB - presenceA
            : presenceA - presenceB;
        }
        // Fall through to name sort for ties
      }
      // Sort by dog name using dogSortDirection
      const nameA = formatName(a.name).toLowerCase();
      const nameB = formatName(b.name).toLowerCase();
      const comparison = nameA.localeCompare(nameB);
      return dogSortDirection === 'asc' ? comparison : -comparison;
    });

  if (dogs.length === 0) {
    return (
      <div className="bg-white rounded-xl border border-slate-200/60 shadow-sm p-12 text-center">
        <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-slate-100 flex items-center justify-center">
          <svg className="w-8 h-8 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
          </svg>
        </div>
        <h3 className="text-lg font-medium text-slate-900 mb-1">No dogs yet</h3>
        <p className="text-slate-500">Go to the Dogs page to add some dogs first.</p>
      </div>
    );
  }

  if (dogsWithBoardings.length === 0) {
    return (
      <div className="bg-white rounded-xl border border-slate-200/60 shadow-sm p-12 text-center">
        <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-slate-100 flex items-center justify-center">
          <svg className="w-8 h-8 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
        </div>
        <h3 className="text-lg font-medium text-slate-900 mb-1">No boardings in range</h3>
        <p className="text-slate-500">No dogs are boarding during the selected dates.</p>
      </div>
    );
  }

  // Get dogs present on a specific date for mobile view
  const getDogsForMobileDate = (dateStr) => {
    if (!dateStr) return { overnight: [], dayOnly: [] };
    // The same list the count and the money come from, each with the rate its night counts at
    const overnight = nightStays(dogs, boardings, dateStr);
    const staying = new Set(overnight.map(s => s.dog.id));
    const dayOnly = dogs.filter(dog => !staying.has(dog.id) && boardings.some(b =>
      !b.cancelledAt && b.dogId === dog.id && isDayPresent(b, dateStr)
    ));

    return { overnight, dayOnly };
  };

  const mobileDogsData = getDogsForMobileDate(mobileSelectedDate);
  const todayStr = businessToday();
  const mobileGross = calculateDayGross(mobileSelectedDate || dates[0]);
  const mobileNet = calculateDayNet(mobileSelectedDate || dates[0]);
  const mobileOvernightCount = countOvernightDogs(mobileSelectedDate || dates[0]);

  return (
    <>
    <div className="bg-white rounded-xl border border-slate-200/60 shadow-sm overflow-hidden">
      {/* Mobile View */}
      <div className="md:hidden">
        {/* Date Scroller */}
        <div
          ref={dateScrollRef}
          className="flex overflow-x-auto gap-2 p-4 pb-3 -mx-0 snap-x snap-mandatory scrollbar-hide"
          style={{ scrollbarWidth: 'none', msOverflowStyle: 'none', WebkitOverflowScrolling: 'touch' }}
        >
          {dates.map((dateStr) => {
            const isSelected = dateStr === mobileSelectedDate;
            const isToday = dateStr === todayStr;
            const overnightCount = countOvernightDogs(dateStr);
            const weekend = isWeekend(dateStr);
            const needsAttention = needsEmployeeAttention(dateStr);

            return (
              <button
                key={dateStr}
                onClick={() => setMobileSelectedDate(dateStr)}
                className={`
                  flex-shrink-0 min-w-[56px] py-2 px-1 rounded-xl text-center snap-start
                  transition-all select-none min-h-[44px]
                  ${isSelected
                    ? 'bg-indigo-600 text-white shadow-md'
                    : needsAttention
                    ? 'bg-amber-50 border-2 border-amber-300'
                    : weekend
                    ? 'bg-slate-100 border border-slate-200'
                    : 'bg-white border border-slate-200'
                  }
                  ${!isSelected ? 'active:scale-[0.95]' : ''}
                `}
              >
                <div className={`text-[10px] uppercase tracking-wide ${isSelected ? 'text-indigo-200' : 'text-slate-400'}`}>
                  {getDayOfWeek(dateStr)}
                </div>
                <div className={`text-lg font-semibold ${isSelected ? 'text-white' : isToday ? 'text-indigo-600' : 'text-slate-700'}`}>
                  {formatDateShort(dateStr)}
                </div>
                {overnightCount > 0 && (
                  <div className={`mt-1 text-[10px] font-medium ${isSelected ? 'text-indigo-200' : 'text-slate-500'}`}>
                    {overnightCount} dog{overnightCount !== 1 ? 's' : ''}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Daily Summary */}
        <div className="px-4 py-3 bg-slate-50 border-y border-slate-100">
          <div className="flex justify-between items-center text-sm">
            <div className="flex gap-4">
              <div>
                <span className="text-slate-500">Overnight:</span>
                <span className="ml-1 font-semibold text-slate-700">{mobileOvernightCount}</span>
              </div>
              <div>
                <span className="text-slate-500">Gross:</span>
                <span className="ml-1 font-semibold text-slate-700">{formatCurrency(mobileGross)}</span>
              </div>
            </div>
            <div>
              <span className="text-slate-500">Net:</span>
              <span className="ml-1 font-semibold text-emerald-600">{formatCurrency(mobileNet)}</span>
            </div>
          </div>
        </div>

        {/* Dogs List */}
        <div className="divide-y divide-slate-100">
          {mobileDogsData.overnight.length === 0 && mobileDogsData.dayOnly.length === 0 ? (
            <div className="p-8 text-center text-slate-400">
              No dogs booked for this date
            </div>
          ) : (
            <>
              {/* Overnight Dogs */}
              {mobileDogsData.overnight.length > 0 && (
                <div>
                  <div className="px-4 py-2 bg-indigo-50/50 text-xs font-semibold text-indigo-600 uppercase tracking-wide flex items-center gap-2">
                    <div className="w-3 h-3 rounded bg-gradient-to-br from-indigo-500 to-indigo-600" />
                    Overnight ({mobileDogsData.overnight.length})
                  </div>
                  {mobileDogsData.overnight.map(({ dog, rate }) => {
                    const rb = getRelevantBoarding(dog);
                    const fd = rb ? formsByBoardingId[rb.id] : null;
                    return (
                    <div key={dog.id} className="px-4 py-3 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-indigo-100 flex items-center justify-center">
                          <span className="text-xs font-semibold text-indigo-600">
                            {formatName(dog.name).charAt(0).toUpperCase()}
                          </span>
                        </div>
                        <button
                          onClick={() => openFormModal(dog, rb, fd)}
                          className={`font-medium text-left hover:underline ${getFormLinkColor(rb, fd)}`}
                          title={getFormLinkTitle(rb, fd)}
                        >
                          {formatName(dog.name)}
                        </button>
                      </div>
                      <span className="text-sm text-slate-600">${rate}</span>
                    </div>
                    );
                  })}
                </div>
              )}

              {/* Day Only Dogs */}
              {mobileDogsData.dayOnly.length > 0 && (
                <div>
                  <div className="px-4 py-2 bg-amber-50/50 text-xs font-semibold text-amber-600 uppercase tracking-wide flex items-center gap-2">
                    <div className="w-3 h-3 rounded bg-gradient-to-br from-amber-400 to-amber-500" />
                    Day Only ({mobileDogsData.dayOnly.length})
                  </div>
                  {mobileDogsData.dayOnly.map((dog) => {
                    const rb = getRelevantBoarding(dog);
                    const fd = rb ? formsByBoardingId[rb.id] : null;
                    return (
                    <div key={dog.id} className="px-4 py-3 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-amber-100 flex items-center justify-center">
                          <span className="text-xs font-semibold text-amber-600">
                            {formatName(dog.name).charAt(0).toUpperCase()}
                          </span>
                        </div>
                        <button
                          onClick={() => openFormModal(dog, rb, fd)}
                          className={`font-medium text-left hover:underline ${getFormLinkColor(rb, fd)}`}
                          title={getFormLinkTitle(rb, fd)}
                        >
                          {formatName(dog.name)}
                        </button>
                      </div>
                      <span className="text-sm text-slate-600">${dog.dayRate}</span>
                    </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Employee Assignment (Mobile) */}
        {settings.employees.length > 0 && mobileSelectedDate && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-slate-700">Employee:</span>
              <div className="w-40">
                <EmployeeDropdown date={mobileSelectedDate} />
              </div>
            </div>
          </div>
        )}

        {/* Legend */}
        <div className="px-4 py-3 border-t border-slate-100 flex items-center gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-1.5">
            <div className="w-3 h-3 rounded bg-gradient-to-br from-indigo-500 to-indigo-600" />
            <span>Overnight</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="w-3 h-3 rounded bg-gradient-to-br from-amber-400 to-amber-500" />
            <span>Day only</span>
          </div>
        </div>
      </div>

      {/* Desktop Table View */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full min-w-max">
          <thead>
            <tr className="border-b border-slate-200">
              <th
                className="text-left px-5 py-4 text-xs font-semibold text-slate-500 uppercase tracking-wider sticky left-0 bg-white min-w-[140px] cursor-pointer hover:bg-slate-50 transition-colors"
                onClick={toggleDogSort}
                title={presenceSortDate ? 'Click to sort alphabetically and clear date sort' : 'Click to toggle alphabetical sort'}
              >
                Dog
                {!presenceSortDate && (
                  <span className="ml-1 text-indigo-600">{dogSortDirection === 'asc' ? '↑' : '↓'}</span>
                )}
                {presenceSortDate && (
                  <span className="ml-1 text-slate-400">A-Z</span>
                )}
              </th>
              <th className="text-right px-3 py-4 text-xs font-semibold text-slate-500 uppercase tracking-wider min-w-[70px]">
                Day
              </th>
              <th className="text-right px-3 py-4 text-xs font-semibold text-slate-500 uppercase tracking-wider min-w-[70px]">
                Night
              </th>
              {dates.map((dateStr) => {
                const isActiveSortColumn = presenceSortDate === dateStr;
                return (
                  <th
                    key={dateStr}
                    className={`text-center px-2 py-2 text-xs font-medium text-slate-500 min-w-[52px] cursor-pointer hover:bg-slate-100 transition-colors ${getHeaderColumnBg(dateStr)} ${isActiveSortColumn ? 'ring-2 ring-inset ring-indigo-400' : ''}`}
                    onClick={() => handleDateColumnClick(dateStr)}
                    title="Click to sort dogs by presence on this date"
                  >
                    <div className={isWeekend(dateStr) ? 'text-slate-500' : 'text-slate-400'}>{getDayOfWeek(dateStr)}</div>
                    <div className="text-slate-600 font-semibold">{formatDateShort(dateStr)}</div>
                    {isActiveSortColumn && (
                      <div className="mt-1 text-[10px] font-medium text-indigo-600">
                        {presenceSortDirection === 'desc' ? '▲ Present' : '▼ Empty'}
                      </div>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {dogsWithBoardings.map((dog) => {
              const relevantBoarding = getRelevantBoarding(dog);
              const formData = relevantBoarding ? formsByBoardingId[relevantBoarding.id] : null;
              const dogBoardingsInRange = boardings.filter(b =>
                b.dogId === dog.id && dates.some(d => isDayPresent(b, d) || isOvernight(b, d))
              );
              const isCancelledOnly = dogBoardingsInRange.length > 0 && dogBoardingsInRange.every(b => b.cancelledAt);
              return (
              <tr key={dog.id} className="group hover:bg-indigo-50/50 transition-colors">
                <td className="px-5 py-4 text-sm font-medium text-slate-900 sticky left-0 bg-white group-hover:bg-indigo-50/50 transition-colors">
                  <div className="flex items-center gap-2">
                    <div className={`w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 ${isCancelledOnly ? 'bg-slate-100' : 'bg-indigo-100'}`}>
                      <span className={`text-xs font-semibold ${isCancelledOnly ? 'text-slate-400' : 'text-indigo-600'}`}>
                        {formatName(dog.name).charAt(0).toUpperCase()}
                      </span>
                    </div>
                    <button
                      onClick={() => openFormModal(dog, relevantBoarding, formData)}
                      className={`text-left hover:underline ${isCancelledOnly ? 'line-through text-slate-400' : getFormLinkColor(relevantBoarding, formData)}`}
                      title={isCancelledOnly ? 'Boarding cancelled' : getFormLinkTitle(relevantBoarding, formData)}
                    >
                      {formatName(dog.name)}
                    </button>
                  </div>
                </td>
                <td className="px-3 py-4 text-sm text-slate-500 text-right tabular-nums">
                  ${dog.dayRate}
                </td>
                <td className="px-3 py-4 text-sm text-slate-500 text-right tabular-nums">
                  {nightRateLabel(dog)}
                </td>
                {dates.map((dateStr) => (
                  <td key={dateStr} className={`px-2 py-4 text-center ${getColumnBg(dateStr)}`}>
                    {getPresenceIndicator(dog, dateStr)}
                  </td>
                ))}
              </tr>
              );
            })}
          </tbody>
          <tfoot className="bg-slate-50/50">
            {/* Dogs Overnight Row */}
            <tr className="border-t-2 border-slate-200">
              <td className="px-5 py-4 text-sm font-semibold text-slate-700 sticky left-0 bg-slate-50/50">
                Dogs Overnight
              </td>
              <td colSpan={2}></td>
              {dates.map((dateStr) => {
                const count = countOvernightDogs(dateStr);
                return (
                  <td key={dateStr} className={`px-2 py-4 text-center text-sm font-medium text-slate-700 tabular-nums ${getColumnBg(dateStr, true)}`}>
                    {count > 0 ? count : '—'}
                  </td>
                );
              })}
            </tr>
            {/* Gross Row */}
            <tr>
              <td className="px-5 py-4 text-sm font-semibold text-slate-700 sticky left-0 bg-slate-50/50">
                Gross
              </td>
              <td colSpan={2}></td>
              {dates.map((dateStr) => {
                const gross = calculateDayGross(dateStr);
                return (
                  <td key={dateStr} className={`px-2 py-4 text-center text-sm font-medium text-slate-700 tabular-nums ${getColumnBg(dateStr, true)}`}>
                    {gross > 0 ? formatCurrency(gross) : '—'}
                  </td>
                );
              })}
            </tr>
            {/* Net Row */}
            <tr>
              <td className="px-5 py-4 text-sm font-semibold text-slate-700 sticky left-0 bg-slate-50/50">
                Net <span className="font-normal text-slate-500">({settings.netPercentage}%)</span>
              </td>
              <td colSpan={2}></td>
              {dates.map((dateStr) => {
                const net = calculateDayNet(dateStr);
                return (
                  <td key={dateStr} className={`px-2 py-4 text-center text-sm font-semibold text-emerald-600 tabular-nums ${getColumnBg(dateStr, true)}`}>
                    {net > 0 ? formatCurrency(net) : '—'}
                  </td>
                );
              })}
            </tr>
            {/* Date Row (above Employee) */}
            {settings.employees.length > 0 && (
              <tr className="border-t border-slate-200">
                <td className="px-5 py-3 text-sm font-semibold text-slate-700 sticky left-0 bg-slate-50/50">
                  Date
                </td>
                <td colSpan={2}></td>
                {dates.map((dateStr) => (
                  <td key={dateStr} className={`px-2 py-3 text-center text-xs font-medium text-slate-500 ${getColumnBg(dateStr, true)}`}>
                    <div className={isWeekend(dateStr) ? 'text-slate-500' : 'text-slate-400'}>{getDayOfWeek(dateStr)}</div>
                    <div className="text-slate-600 font-semibold">{formatDateShort(dateStr)}</div>
                  </td>
                ))}
              </tr>
            )}
            {/* Employee Row */}
            {settings.employees.length > 0 && (
              <tr>
                <td className="px-5 py-4 text-sm font-semibold text-slate-700 sticky left-0 bg-slate-50/50">
                  Employee
                </td>
                <td colSpan={2}></td>
                {dates.map((dateStr) => (
                  <td key={dateStr} className={`px-1 py-3 ${getColumnBg(dateStr, true)}`}>
                    <EmployeeDropdown date={dateStr} />
                  </td>
                ))}
              </tr>
            )}
          </tfoot>
        </table>
      </div>

      {/* Legend (Desktop only) */}
      <div className="hidden md:flex px-5 py-4 border-t border-slate-200 bg-slate-50/50 items-center gap-6 text-sm text-slate-600">
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 rounded-md bg-gradient-to-br from-indigo-500 to-indigo-600 shadow-sm" />
          <span>Overnight</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 rounded-md bg-gradient-to-br from-amber-400 to-amber-500 shadow-sm" />
          <span>Day only</span>
        </div>
      </div>
    </div>

    {/* Boarding form modal */}
    <BoardingFormModal
      isOpen={modalState.isOpen}
      onClose={() => setModalState(s => ({ ...s, isOpen: false }))}
      dogName={modalState.dog ? formatName(modalState.dog.name) : ''}
      formData={modalState.formData}
      boarding={modalState.boarding}
    />
    </>
  );
}
