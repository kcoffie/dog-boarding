// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import BoardingMatrix from './BoardingMatrix';
import { useData } from '../context/DataContext';
import { BrowserRouter } from 'react-router-dom';

vi.mock('../hooks/useBoardingForms', () => ({
  useBoardingForms: vi.fn(() => ({ formsByBoardingId: {} })),
  isBoardingUpcoming: vi.fn(() => false),
}));
vi.mock('./EmployeeDropdown', () => ({ default: () => null }));
vi.mock('./BoardingFormModal', () => ({ default: () => null }));

// Mock the useData hook
vi.mock('../context/DataContext', () => ({
  useData: vi.fn(),
}));

const renderWithProviders = (ui) => {
  return render(
    <BrowserRouter>
      {ui}
    </BrowserRouter>
  );
};

/**
 * @requirements REQ-030
 */
describe('REQ-030: BoardingMatrix', () => {
  const mockDogs = [
    { id: '1', name: 'Luna', dayRate: 35, nightRate: 45, active: true },
    { id: '2', name: 'Cooper', dayRate: 35, nightRate: 45, active: true },
  ];

  const mockBoardings = [
    { id: '1', dogId: '1', arrivalDateTime: '2025-01-15T14:00:00Z', departureDateTime: '2025-01-18T10:00:00Z' },
  ];

  const mockSettings = {
    netPercentage: 65,
    employees: ['Kate', 'Nick'],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useData.mockReturnValue({
      dogs: mockDogs,
      boardings: mockBoardings,
      settings: mockSettings,
      getNetPercentageForDate: () => 65,
      getNightAssignment: () => '',
    });
  });

  it('renders dog names', () => {
    renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
    // Dog names may appear in both mobile and desktop views
    expect(screen.getAllByText('Luna').length).toBeGreaterThan(0);
  });

  it('renders date columns', () => {
    renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
    // Should show date column headers - may appear multiple times
    expect(screen.getAllByText('Jan 15').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Jan 16').length).toBeGreaterThan(0);
  });

  it('renders rate columns', () => {
    renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
    // Luna has day rate 35 and night rate 45
    expect(screen.getAllByText('$35').length).toBeGreaterThan(0); // Luna's day rate
    expect(screen.getAllByText('$45').length).toBeGreaterThan(0); // Luna's night rate
  });

  it('renders gross and net labels', () => {
    renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
    // Labels may appear in both mobile and desktop views
    expect(screen.getAllByText('Gross').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Net/).length).toBeGreaterThan(0);
  });

  it('renders employee row when employees exist', () => {
    renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
    // Employee label may appear in both mobile and desktop views
    expect(screen.getAllByText('Employee').length).toBeGreaterThan(0);
  });

  it('renders legend', () => {
    renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
    // Legend appears in both mobile and desktop views
    expect(screen.getAllByText('Overnight').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Day only').length).toBeGreaterThan(0);
  });
});

/**
 * @requirements REQ-030
 */
describe('REQ-030: BoardingMatrix empty states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows message when no dogs', () => {
    useData.mockReturnValue({
      dogs: [],
      boardings: [],
      settings: { netPercentage: 65, employees: [] },
      getNetPercentageForDate: () => 65,
      getNightAssignment: () => '',
    });

    renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
    expect(screen.getByText('No dogs yet')).toBeInTheDocument();
  });
});

/**
 * @requirements REQ-034
 */
describe('REQ-034: BoardingMatrix sorting', () => {
  // Dogs with names that sort differently: A, C, Z
  const mockDogsForSorting = [
    { id: '1', name: 'Charlie', dayRate: 35, nightRate: 45, active: true },
    { id: '2', name: 'Apollo', dayRate: 40, nightRate: 50, active: true },
    { id: '3', name: 'Zeus', dayRate: 30, nightRate: 40, active: true },
  ];

  // All three dogs have boardings in range, but different presence patterns
  // Apollo: overnight on Jan 15, 16
  // Charlie: overnight on Jan 16 only
  // Zeus: day-only on Jan 15, overnight on Jan 17
  const mockBoardingsForSorting = [
    { id: '1', dogId: '2', arrivalDateTime: '2025-01-15T14:00:00Z', departureDateTime: '2025-01-17T10:00:00Z' }, // Apollo: overnight 15, 16
    { id: '2', dogId: '1', arrivalDateTime: '2025-01-16T14:00:00Z', departureDateTime: '2025-01-18T10:00:00Z' }, // Charlie: overnight 16, 17
    { id: '3', dogId: '3', arrivalDateTime: '2025-01-15T08:00:00Z', departureDateTime: '2025-01-15T18:00:00Z' }, // Zeus: day-only Jan 15
    { id: '4', dogId: '3', arrivalDateTime: '2025-01-17T14:00:00Z', departureDateTime: '2025-01-19T10:00:00Z' }, // Zeus: overnight 17, 18
  ];

  const mockSettings = {
    netPercentage: 65,
    employees: [],
  };

  // Helper to get dog names in order from the table body
  const getDogNamesInOrder = () => {
    const table = document.querySelector('table');
    if (!table) return [];
    const tbody = table.querySelector('tbody');
    if (!tbody) return [];
    const rows = tbody.querySelectorAll('tr');
    return Array.from(rows).map(row => {
      const firstTd = row.querySelector('td');
      const btn = firstTd?.querySelector('button');
      return btn?.textContent?.trim() || '';
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useData.mockReturnValue({
      dogs: mockDogsForSorting,
      boardings: mockBoardingsForSorting,
      settings: mockSettings,
      getNetPercentageForDate: () => 65,
      getNightAssignment: () => '',
    });
  });

  describe('Dog name sorting', () => {
    it('renders sortable dog column header', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
      const dogHeader = screen.getByText('Dog');
      expect(dogHeader).toBeInTheDocument();
      expect(dogHeader.closest('th')).toHaveClass('cursor-pointer');
    });

    it('defaults to ascending alphabetical sort (A-Z)', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
      const dogNames = getDogNamesInOrder();
      expect(dogNames).toEqual(['Apollo', 'Charlie', 'Zeus']);
    });

    it('shows ascending arrow indicator by default', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);
      const dogHeader = screen.getByText('Dog').closest('th');
      expect(dogHeader.textContent).toContain('↑');
    });

    it('toggles to descending sort (Z-A) when clicking Dog header', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);

      const dogHeader = screen.getByText('Dog').closest('th');
      fireEvent.click(dogHeader);

      const dogNames = getDogNamesInOrder();
      expect(dogNames).toEqual(['Zeus', 'Charlie', 'Apollo']);
    });

    it('shows descending arrow after clicking Dog header', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);

      const dogHeader = screen.getByText('Dog').closest('th');
      fireEvent.click(dogHeader);

      expect(dogHeader.textContent).toContain('↓');
    });

    it('toggles back to ascending when clicking Dog header twice', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={7} />);

      const dogHeader = screen.getByText('Dog').closest('th');
      fireEvent.click(dogHeader); // Now Z-A
      fireEvent.click(dogHeader); // Back to A-Z

      const dogNames = getDogNamesInOrder();
      expect(dogNames).toEqual(['Apollo', 'Charlie', 'Zeus']);
    });
  });

  describe('Date columns', () => {
    it('displays dates in chronological order', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      // Get all date column headers
      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      // First 3 are Dog, Day, Night, then dates
      const dateHeaders = Array.from(headers).slice(3);
      const dates = dateHeaders.map(th => th.textContent).filter(t => t.includes('Jan'));

      // Should be in chronological order: Jan 15, Jan 16, Jan 17
      expect(dates[0]).toContain('Jan 15');
      expect(dates[1]).toContain('Jan 16');
      expect(dates[2]).toContain('Jan 17');
    });

    it('all date columns behave uniformly - none have special buttons initially', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      const dateHeaders = Array.from(headers).slice(3); // Skip Dog, Day, Night

      // No date column should have Oldest/Newest or Present initially
      dateHeaders.forEach(header => {
        expect(header.textContent).not.toContain('Oldest');
        expect(header.textContent).not.toContain('Newest');
        expect(header.textContent).not.toContain('Present');
      });
    });
  });

  describe('Presence sorting by date column', () => {
    it('all date columns show Present when clicked for presence sort', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      const dateHeaders = Array.from(headers).slice(3); // Skip Dog, Day, Night
      const jan15Header = dateHeaders[0]; // First date column
      const jan16Header = dateHeaders[1]; // Second date column
      const jan17Header = dateHeaders[2]; // Third date column

      // Click the first date column (Jan 15)
      fireEvent.click(jan15Header);
      expect(jan15Header.textContent).toContain('Present');
      expect(jan16Header.textContent).not.toContain('Present');
      expect(jan17Header.textContent).not.toContain('Present');

      // Click the second date column (Jan 16)
      fireEvent.click(jan16Header);
      expect(jan15Header.textContent).not.toContain('Present');
      expect(jan16Header.textContent).toContain('Present');
      expect(jan17Header.textContent).not.toContain('Present');

      // Click the third date column (Jan 17)
      fireEvent.click(jan17Header);
      expect(jan15Header.textContent).not.toContain('Present');
      expect(jan16Header.textContent).not.toContain('Present');
      expect(jan17Header.textContent).toContain('Present');
    });

    it('clicking a date column activates presence sort', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      // Find Jan 15 header (first date column) and click it
      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      const jan15Header = Array.from(headers).find(th => th.textContent.includes('Jan 15'));

      fireEvent.click(jan15Header);

      // Should show active sort indicator
      expect(jan15Header.textContent).toContain('Present');
    });

    it('sorts dogs by presence on clicked date (present first)', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      // On Jan 15: Apollo=overnight, Zeus=day-only, Charlie=empty
      // Presence values: overnight=1, day-only=2, empty=0
      // desc sort (present first) should be: Zeus (2), Apollo (1), Charlie (0)

      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      const jan15Header = Array.from(headers).find(th => th.textContent.includes('Jan 15'));

      fireEvent.click(jan15Header);

      const dogNames = getDogNamesInOrder();
      // desc = present first: day-only (2) > overnight (1) > empty (0)
      expect(dogNames).toEqual(['Zeus', 'Apollo', 'Charlie']);
    });

    it('toggles presence sort direction when clicking same date again', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      const jan15Header = Array.from(headers).find(th => th.textContent.includes('Jan 15'));

      fireEvent.click(jan15Header); // Present first
      fireEvent.click(jan15Header); // Empty first

      // Should show Empty indicator
      expect(jan15Header.textContent).toContain('Empty');

      const dogNames = getDogNamesInOrder();
      // asc = empty first: empty (0) < overnight (1) < day-only (2)
      expect(dogNames).toEqual(['Charlie', 'Apollo', 'Zeus']);
    });

    it('switches to different date when clicking another date column', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      const jan15Header = Array.from(headers).find(th => th.textContent.includes('Jan 15'));
      const jan16Header = Array.from(headers).find(th => th.textContent.includes('Jan 16'));

      fireEvent.click(jan15Header);
      fireEvent.click(jan16Header);

      // Jan 16 should now be active, Jan 15 should not
      expect(jan16Header.textContent).toContain('Present');
      expect(jan15Header.textContent).not.toContain('Present');

      // On Jan 16: Apollo=overnight, Charlie=overnight, Zeus=empty
      // desc (present first): Apollo, Charlie (alphabetically), Zeus
      const dogNames = getDogNamesInOrder();
      expect(dogNames).toEqual(['Apollo', 'Charlie', 'Zeus']);
    });

    it('clears presence sort when clicking Dog header', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      const jan15Header = Array.from(headers).find(th => th.textContent.includes('Jan 15'));
      const dogHeader = screen.getByText('Dog').closest('th');

      fireEvent.click(jan15Header); // Activate presence sort
      fireEvent.click(dogHeader); // Clear presence sort

      // Should no longer show Present indicator
      expect(jan15Header.textContent).not.toContain('Present');

      // Should be back to alphabetical
      const dogNames = getDogNamesInOrder();
      // After clicking Dog header, it toggles - was asc, now desc
      expect(dogNames).toEqual(['Zeus', 'Charlie', 'Apollo']);
    });

    it('shows A-Z hint on Dog header when presence sort is active', () => {
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      const jan15Header = Array.from(headers).find(th => th.textContent.includes('Jan 15'));
      const dogHeader = screen.getByText('Dog').closest('th');

      fireEvent.click(jan15Header); // Activate presence sort

      // Dog header should show A-Z hint instead of arrow
      expect(dogHeader.textContent).toContain('A-Z');
    });
  });

  describe('Sorting with ties', () => {
    it('falls back to alphabetical sort for dogs with same presence', () => {
      // Use days=3 so all dogs are included (Zeus has presence on Jan 15 and 17)
      renderWithProviders(<BoardingMatrix startDate="2025-01-15" days={3} />);

      // On Jan 16: Apollo=overnight, Charlie=overnight (both present equally), Zeus=empty
      // Should fall back to alphabetical within the same presence level

      const table = document.querySelector('table');
      const headers = table.querySelectorAll('thead th');
      const jan16Header = Array.from(headers).find(th => th.textContent.includes('Jan 16'));

      fireEvent.click(jan16Header);

      const dogNames = getDogNamesInOrder();
      // Apollo and Charlie both overnight (1), Zeus empty (0)
      // desc: overnight first, then alphabetically
      expect(dogNames[0]).toBe('Apollo'); // First alphabetically among overnight
      expect(dogNames[1]).toBe('Charlie'); // Second alphabetically among overnight
      expect(dogNames[2]).toBe('Zeus'); // Empty last
    });
  });
});
