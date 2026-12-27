/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ReceptionSlipTab } from './components/ReceptionDailySlipModal';
import React, { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { 
  Building2, 
  BedDouble, 
  CalendarDays, 
  ArrowUpRight, 
  BarChart3, 
  FileSpreadsheet, 
  FileText, 
  CheckCircle2, 
  AlertCircle,
  X,
  Upload,
  Printer,
  Download,
  Clock,
  RefreshCw
} from 'lucide-react';

import { 
  Reservation, 
  Room, 
  PaymentStatus, 
  MoneyGivenStatus, 
  RoomStatus,
  DEFAULT_ZAEREEN_CATEGORIES,
  UserRole
} from './types';
import { 
  getStoredCategories,
  isRoomBookedForDuration,
  getStoredUserRole,
  saveStoredUserRole,
  getStoredAdminPin,
  checkRoomAllotmentAvailability,
  isInfant,
  countEffectivePax,
  getRoomBookingsForDuration,
  deduplicateRooms,
  getCanonicalRoomKey,
  mergeRoomsIntoInventory,
  normalizeBuildingName,
  normalizeRoomNumber
} from './services/storage';
import { downloadSampleExcelTemplate } from './services/excelService';
import { 
  deduplicateForAppend, 
  deduplicateReservationList, 
  isDuplicateReservation 
} from './utils/deduplication';
import { subscribeToMultiWindowSync } from './utils/multiWindowSync';

import { Navbar, RECEPTIONIST_TABS, type AppTab } from './components/Navbar';
import { btn, modalScrim, modalCard, modalHeader, modalTitle, modalClose, modalFooter } from './components/ui';
import { NkerpSyncView } from './components/NkerpSyncView';
import { NajafEmailsView } from './components/NajafEmailsView';
import { useNajafEmails } from './hooks/useNajafEmails';
import { SyncAccessKeyModal } from './components/SyncAccessKeyModal';
import { useNkerpSync } from './hooks/useNkerpSync';
import { Dashboard } from './components/Dashboard';
import { ReservationsView } from './components/ReservationsView';
import { CategoryUpgradeView } from './components/CategoryUpgradeView';
import { RoomsManagementView } from './components/RoomsManagementView';
import { AllocationPlannerView, type ConfirmOverride, type PlanAllocationItem } from './components/AllocationPlannerView';
import { ApprovalsView } from './components/ApprovalsView';
import { SlipRecordsPanel } from './components/SlipRecordsPanel';
import { ExcelUploadModal } from './components/ExcelUploadModal';
import { ReceptionDailySlipModal } from './components/ReceptionDailySlipModal';
import { AccountsRequestSlipModal } from './components/AccountsRequestSlipModal';
import { CategoriesModal } from './components/CategoriesModal';
import { PdfExportModal } from './components/PdfExportModal';
import { PdfExportOptions } from './services/pdfExport';
import { roomLeaveTime } from './services/stayTimes';
import { RoleManagementModal } from './components/RoleManagementModal';
import { QuickRoomAllotModal } from './components/QuickRoomAllotModal';
import { SwitchRoomModal, SwitchRoomTarget } from './components/SwitchRoomModal';
import { AddZaerModal } from './components/AddZaerModal';
import { AddTourGroupModal } from './components/AddTourGroupModal';
import { AddBuildingAndRoomsModal } from './components/AddBuildingAndRoomsModal';
import { availabilityWarnings, checkManualRoomRules, normalizeRules, type PlannerRules, type RuleWarning } from './services/allocationRules';
import { loadAccommodation, saveChanges, fetchBackendStatus, pullNkerp, recordOverrides, resetBackendRooms, saveBackendSettings, type OverrideRecord, type PullStatus } from './services/api';
import { OverridePrompt, OverrideLogPanel, type OverrideMove } from './components/OverridePrompt';
import { exportRoomAllocation } from './services/excelService';
/**
 * The Reshuffle tab carries its own optimiser: it loads only when the tab is opened. A page left open across a
 * deploy asks for a file the new build no longer has; it then offers a reload instead of failing.
 */
const ReshuffleView = lazy(() => import('./components/ReshuffleView').then(m => ({ default: m.ReshuffleView }), () => ({
  default: () => (
    <div className="rounded-2xl border border-stone-200 bg-white shadow-xs p-8 text-center">
      <p className="text-sm text-stone-700">The app was updated since this page opened. Reload to open Reshuffle.</p>
      <button type="button" onClick={() => window.location.reload()}
        className="mt-3 inline-flex items-center justify-center h-10 px-4 rounded-lg text-sm font-semibold bg-brand-700 hover:bg-brand-600 text-white shadow-sm cursor-pointer">Reload</button>
    </div>
  ),
})));

export default function App() {
  // Navigation tabs: dashboard | reservations | upgrades | rooms
  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');

  // Core Data
  const [rooms, setRooms] = useState<Room[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [categories, setCategories] = useState<string[]>(DEFAULT_ZAEREEN_CATEGORIES);

  // Live Backend Connection Status
  const [isLiveBackendConnected, setIsLiveBackendConnected] = useState<boolean>(false);

  // User Role & Permissions (Admin: editable, Receptionist: view-only)
  const [userRole, setUserRole] = useState<UserRole>(() => getStoredUserRole());
  /** Receptionist access is view only: Overview, Rooms, the arrival/departure slips and the tour manifest. */
  const isReceptionist = userRole === 'receptionist';
  const roleRef = useRef<UserRole>(userRole);
  roleRef.current = userRole;
  // A receptionist only ever lands on their own screens; any other screen is hidden from them.
  const visibleTab: AppTab = isReceptionist && !RECEPTIONIST_TABS.includes(activeTab) ? 'dashboard' : activeTab;
  const navigateTab = useCallback((tab: AppTab) => {
    setActiveTab(roleRef.current === 'receptionist' && !RECEPTIONIST_TABS.includes(tab) ? 'dashboard' : tab);
  }, []);
  const [adminPin, setAdminPin] = useState<string>(() => getStoredAdminPin());
  const [isRoleModalOpen, setIsRoleModalOpen] = useState(false);
  const [quickAllotTarget, setQuickAllotTarget] = useState<Reservation | null>(null);
  const [switchRoomTarget, setSwitchRoomTarget] = useState<SwitchRoomTarget | null>(null);

  const [pullStatus, setPullStatus] = useState<PullStatus | null>(null);
  /** NKERP stays the app hides because they were deleted here. */
  const [hiddenStays, setHiddenStays] = useState(0);
  const [manualPullRunning, setManualPullRunning] = useState(false);
  const saveQueue = useRef(Promise.resolve());
  const pendingSaves = useRef(0);
  const [isSaving, setIsSaving] = useState(false);
  const dataVersion = useRef(0);
  const reservationsRef = useRef<Reservation[]>([]);
  const roomsRef = useRef<Room[]>([]);

  // Modals state
  const [isExcelUploadOpen, setIsExcelUploadOpen] = useState(false);
  const [isReceptionSlipOpen, setIsReceptionSlipOpen] = useState(false);
  const [receptionSlipInitialTab, setReceptionSlipInitialTab] = useState<
    ReceptionSlipTab
  >('arrival_slip');

  const handleOpenReceptionSlip = (
    tab: ReceptionSlipTab = 'arrival_slip'
  ) => {
    setReceptionSlipInitialTab(tab);
    setIsReceptionSlipOpen(true);
  };
  const [activeAccountsSlipReservation, setActiveAccountsSlipReservation] = useState<Reservation | null>(null);
  const [isAccountsSlipOpen, setIsAccountsSlipOpen] = useState(false);
  const [accountsSlipDirection, setAccountsSlipDirection] = useState<'B_TO_A' | 'A_TO_B'>('B_TO_A');
  const [accountsSlipInitialIds, setAccountsSlipInitialIds] = useState<string[] | undefined>(undefined);

  const handleOpenAccountsSlipModal = (
    res: Reservation | null,
    direction: 'B_TO_A' | 'A_TO_B' = 'B_TO_A',
    selectedIds?: string[]
  ) => {
    setActiveAccountsSlipReservation(res);
    setAccountsSlipDirection(direction);
    setAccountsSlipInitialIds(selectedIds);
    setIsAccountsSlipOpen(true);
  };
  const [isCategoriesModalOpen, setIsCategoriesModalOpen] = useState(false);
  const [isPdfModalOpen, setIsPdfModalOpen] = useState(false);
  const [pdfModalInitialReportType, setPdfModalInitialReportType] = useState<PdfExportOptions['reportType']>('all_reservations');
  const [pdfModalInitialTourId, setPdfModalInitialTourId] = useState<string>('ALL');

  const handleOpenPdfModal = (
    reportType: PdfExportOptions['reportType'] = 'all_reservations',
    tourId: string = 'ALL'
  ) => {
    setPdfModalInitialReportType(reportType);
    setPdfModalInitialTourId(tourId);
    setIsPdfModalOpen(true);
  };
  const [isAddZaerOpen, setIsAddZaerOpen] = useState(false);
  const [isAddTourGroupOpen, setIsAddTourGroupOpen] = useState(false);
  const [isAddBuildingRoomsOpen, setIsAddBuildingRoomsOpen] = useState(false);
  /**
   * Manual allotment by the Admin. The AI Planner keeps every allocation rule; the Admin may override any of them.
   * A manual allotment that breaks a rule (venue priority, reserved rooms, gender separation, room capacity,
   * surname grouping …) opens this warning, which names each rule and why it was flagged. The Admin can go ahead,
   * and the override is written to the allocation log with the room, Tour ID, Admin and time.
   */
  const [overridePrompt, setOverridePrompt] = useState<{
    action: OverrideRecord['action'];
    moves: OverrideMove[];
    guestName: string;
    /** Carries the allotment out; `note` goes into the room change history. */
    onProceed: (note: string, admin: string) => void;
    /** The planner logs its overrides when the plan is allocated, not when a room is chosen. */
    logNow: boolean;
  } | null>(null);
  const [overrideLogVersion, setOverrideLogVersion] = useState(0);

  // AI Planner rules and chat-box instructions, saved with the app settings so everyone shares them.
  const [plannerRules, setPlannerRules] = useState<PlannerRules>(() => normalizeRules(null));
  const plannerRulesRef = useRef(plannerRules);
  plannerRulesRef.current = plannerRules;
  const handleSavePlannerRules = async (next: PlannerRules) => {
    setPlannerRules(next);
    const ok = await saveBackendSettings({ plannerRules: next });
    if (!ok) showToast('The planner rules could not be saved to the app. They apply on this screen until you reload.', 'error');
    return ok;
  };


  const findRoom = (building: string, roomNumber: string) =>
    rooms.find((r) => r.building.toLowerCase() === String(building).toLowerCase() && r.roomNumber.toLowerCase() === String(roomNumber).toLowerCase());

  /**
   * Every allocation rule a manual allotment of `members` to a room breaks: the standing rules and planner
   * instructions, plus capacity (buffer beds included) and same-day turnover. `others` is who else is in the app.
   */
  const manualWarnings = (members: Reservation[], building: string, roomNumber: string, others: Reservation[] = reservations): RuleWarning[] => {
    const room = findRoom(building, roomNumber);
    if (!room || !members.length || !roomNumber) return [];
    // Re-choosing the room they already have changes nothing.
    if (members.every((m) => (m.building || '').toLowerCase() === room.building.toLowerCase() && (m.roomNumber || '').toLowerCase() === room.roomNumber.toLowerCase())) return [];
    const ids = new Set(members.map((m) => m.id));
    const pool = others.filter((r) => !ids.has(r.id));
    const first = members[0];
    const pax = countEffectivePax(members);
    const check = checkRoomAllotmentAvailability(room.building, room.roomNumber, first.arrivalDate, first.departureDate, rooms, pool, pax,
      undefined, true, first.arrivalTime, roomLeaveTime(first), first.applicantName, first.family, first.tourRefNo);
    return [...checkManualRoomRules(room, members, pool, rooms, plannerRulesRef.current), ...availabilityWarnings(check, `${room.building} ${room.roomNumber}`, pax)];
  };

  const overrideNote = (moves: OverrideMove[], admin: string) =>
    `Admin override by ${admin}: ${[...new Set(moves.flatMap((m) => m.warnings.map((w) => w.title)))].join(', ')}`;

  const logOverrides = (action: OverrideRecord['action'], moves: OverrideMove[], admin: string) => {
    const records = moves.filter((m) => m.warnings.length && m.members.length).map((m) => ({
      action, building: m.building, roomNumber: m.roomNumber, fromRoom: m.fromRoom,
      pax: m.members.map((r) => ({ reservationId: r.id, name: r.applicantName || '', its: String(r.itsId ?? ''), tour: r.tourRefNo || r.tourId || '',
        family: r.family || '', office: r.officeName || '' })),
      rules: m.warnings,
      admin: { name: admin, role: roleRef.current },
    }));
    if (!records.length) return;
    recordOverrides(records).then(
      () => setOverrideLogVersion((v) => v + 1),
      (error) => showToast(`The allotment was saved, but the override could not be written to the allocation log: ${(error as Error).message}`, 'error'),
    );
  };

  /** Goes ahead at once when no rule is broken; otherwise asks the Admin to confirm the override first. */
  const confirmManualAllot = (action: OverrideRecord['action'], moves: OverrideMove[], guestName: string, onProceed: (note?: string) => void) => {
    const flagged = moves.filter((m) => m.warnings.length);
    if (!flagged.length) { onProceed(); return; }
    setOverridePrompt({ action, moves: flagged, guestName, logNow: true, onProceed: (note) => onProceed(note) });
  };

  const acceptOverride = (admin: string) => {
    const prompt = overridePrompt;
    if (!prompt) return;
    setOverridePrompt(null);
    prompt.onProceed(overrideNote(prompt.moves, admin), admin);
    if (prompt.logNow) logOverrides(prompt.action, prompt.moves, admin);
  };

  /** A room the Admin picked in the AI Planner against the rules. Logged when the plan is allocated. */
  const confirmPlannerOverride: ConfirmOverride = ({ guestName, building, roomNumber, warnings, onProceed }) => {
    setOverridePrompt({ action: 'planner', guestName, logNow: false, moves: [{ members: [], building, roomNumber, warnings }],
      onProceed: (_note, admin) => onProceed(admin) });
  };

  const roomLabel = (r: Pick<Reservation, 'building' | 'roomNumber'>) => (r.roomNumber ? `${r.building || ''} ${r.roomNumber}`.trim() : undefined);

  // Toast notifications
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'info' | 'error' } | null>(null);

  const showToast = (message: string, type: 'success' | 'info' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, type === 'error' ? 6500 : 4000);
  };

  // Sync to NKERP: one live connection to the server-side sync engine, shared by the top-bar button and the Sync tab
  const nkerpSync = useNkerpSync(showToast);
  const najafEmails = useNajafEmails(nkerpSync, showToast);
  const syncWithSavedData = isSaving ? {...nkerpSync, busy:true} : nkerpSync;

  const handleSaveRoleSettings = (newRole: UserRole, newPin: string) => {
    setUserRole(newRole);
    setAdminPin(newPin);
    saveStoredUserRole(newRole);
    void saveBackendSettings({ adminPin: newPin }).then(ok => { if (!ok) showToast('The admin PIN could not be saved.', 'error'); });
    showToast(
      `Access rights set to ${
        newRole === 'admin' ? 'Administrator (Full Editable Rights)' : 'Receptionist (View-Only Rights)'
      }`
    );
  };

  const handleRefreshLiveComputerData = useCallback(async (showFeedback = true) => {
    const version = dataVersion.current;
    try {
      const data = await loadAccommodation();
      if (version !== dataVersion.current || pendingSaves.current) return;
      reservationsRef.current = data.reservations;
      roomsRef.current = data.rooms;
      setReservations(data.reservations);
      setRooms(data.rooms);
      setPhotos(data.photos);
      setCategories(data.settings.categories);
      setAdminPin(data.settings.adminPin);
      setPlannerRules(normalizeRules(data.settings.plannerRules));
      setIsLiveBackendConnected(true);
      if (showFeedback) showToast('Loaded the latest saved accommodation data.');
    } catch {
      setIsLiveBackendConnected(false);
      if (showFeedback) showToast('Could not reach the app database.', 'error');
    }
  }, []);

  useEffect(() => {
    for (const key of Object.keys(localStorage)) {
      if (/^zaereen_accommodation_(reservations|sheets|rooms)/.test(key) ||
          ['nkerp-sync-last-run','nkerp-sync-messages','faize_google_session_v1'].includes(key)) localStorage.removeItem(key);
    }
    const refresh = () => void handleRefreshLiveComputerData(false);
    let active = true;
    let lastRevision: number | undefined;
    let unsubscribe = () => {};
    const status = () => fetchBackendStatus().then(result => {
      if (!active) return;
      setPullStatus(result.pull);
      setHiddenStays(result.hiddenStays ?? 0);
      if (lastRevision === undefined) unsubscribe = subscribeToMultiWindowSync(refresh, result.events);
      if (lastRevision !== result.revision) refresh();
      lastRevision = result.revision;
    }).catch(() => { if (active) setPullStatus(null); });
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (pendingSaves.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    refresh();
    void status();
    const timer = window.setInterval(status, 5000);
    return () => {
      active = false;
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener('beforeunload',beforeUnload);
    };
  }, [handleRefreshLiveComputerData]);

  function persist<T extends Reservation | Room>(collection: 'reservations' | 'rooms', next: T[]) {
    // Every app edit goes through here; a receptionist's device never writes.
    if (roleRef.current === 'receptionist') {
      showToast('Receptionist access is view only. Switch to admin to make changes.', 'error');
      return;
    }
    const ref = collection === 'reservations' ? reservationsRef : roomsRef;
    const before = ref.current as T[];
    if (collection === 'reservations') {
      reservationsRef.current = next as Reservation[];
      setReservations(reservationsRef.current);
    } else {
      roomsRef.current = next as Room[];
      setRooms(roomsRef.current);
    }
    dataVersion.current++;
    pendingSaves.current++;
    setIsSaving(true);
    saveQueue.current = saveQueue.current.then(async () => {
      try { await saveChanges(collection, before, next); }
      catch (error) { showToast((error as Error).message, 'error'); }
      finally {
        pendingSaves.current--;
        if (!pendingSaves.current) {
          setIsSaving(false);
          await handleRefreshLiveComputerData(false);
        }
      }
    });
  }

  const handlePullNkerp = async () => {
    setManualPullRunning(true);
    try {
      const result = await pullNkerp();
      await handleRefreshLiveComputerData(false);
      const travel = result.travel;
      const transport = travel ? ` Travel updated for ${travel.changed} stays.` : '';
      const pending = travel?.pending ? ` ${travel.pending} travel checks are pending.` :
        travel?.failed ? ` ${travel.failed} travel checks will retry.` : '';
      showToast(`Pulled ${result.received} NKERP stays · ${result.changed} saved changes.${transport}${pending}`);
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setManualPullRunning(false);
      fetchBackendStatus().then(status => setPullStatus(status.pull)).catch(() => setPullStatus(null));
    }
  };

  const handleSaveCategories = async (next: string[]) => {
    if (await saveBackendSettings({categories:next})) {
      setCategories(next);
      showToast('Categories saved.');
    } else showToast('Categories could not be saved.', 'error');
  };

  // Add Reservation (ensures unique zaereen only)
  const handleAddReservation = (newReservation: Reservation) => {
    const existing = reservations.find((r) => isDuplicateReservation(r, newReservation));
    if (existing) {
      showToast(
        `Zair already in list: ${existing.applicantName} (${existing.itsId ? `ITS ${existing.itsId}` : existing.tourRefNo})`,
        'error'
      );
      return false;
    }
    const updated = [newReservation, ...reservations];
    persist('reservations', updated);

    showToast(`Added Zair record for ${newReservation.applicantName}`);


    return true;
  };

  // Add Tour Batch (Multiple individuals sharing same Tour ID & dates, with distinct Family IDs)
  const handleAddTourBatch = (newBatch: Reservation[]) => {
    if (!newBatch || newBatch.length === 0) return false;
    const { finalReservations, uniqueToAppend, totalDuplicatesSkipped } = deduplicateForAppend(
      reservationsRef.current,
      newBatch
    );

    if (uniqueToAppend.length === 0) {
      showToast('All entered individuals are duplicates of existing records.', 'error');
      return false;
    }

    persist('reservations', finalReservations);


    const tourId = newBatch[0]?.tourRefNo || 'Tour Group';
    const famCount = new Set(uniqueToAppend.map((r) => r.family.trim()).filter(Boolean)).size;

    if (totalDuplicatesSkipped > 0) {
      showToast(
        `Added Tour ${tourId}: ${uniqueToAppend.length} zaereen across ${famCount} families (${totalDuplicatesSkipped} duplicates skipped).`,
        'info'
      );
    } else {
      showToast(
        `Added Tour ${tourId}: ${uniqueToAppend.length} zaereen across ${famCount} families successfully!`
      );
    }


    return true;
  };

  // Update Reservation
  const handleUpdateReservation = (updatedReservation: Reservation) => {
    persist('reservations', reservationsRef.current.map(r => r.id === updatedReservation.id ? updatedReservation : r));
  };

  const handleBatchUpdateReservations = (updatedList: Reservation[]) => {
    if (!updatedList.length) return;
    const updates = new Map(updatedList.map(r => [r.id, r]));
    persist('reservations', reservationsRef.current.map(r => updates.get(r.id) || r));
  };

  // Helper: check if a reservation is a B to A record
  const isBToAEntry = (r?: Reservation | null): boolean => {
    if (!r) return false;
    return Boolean(
      r.shiftToCategoryA ||
      r.category === 'B to A' ||
      (r.category && r.category.toLowerCase().includes('b to a')) ||
      r.id.startsWith('b2a-')
    );
  };

  // Delete Reservation (Single) - Protected: B to A can only be deleted by Admin
  const handleDeleteReservation = (id: string) => {
    const target = reservations.find((r) => r.id === id);
    if (!target) return;

    if (isBToAEntry(target) && userRole !== 'admin') {
      showToast(
        'Action Blocked: This pax is added in B to A. It cannot be deleted at any cost until deleted by the admin.',
        'error'
      );
      return;
    }

    const updated = reservations.filter((r) => r.id !== id);
    persist('reservations', updated);

    showToast(`Deleted zaer record for ${target.applicantName} (${target.itsId || target.tourRefNo})`);


  };

  // Delete Multiple Reservations (Batch) - Protected: B to A records require Admin role
  const handleBatchDeleteReservations = (ids: string[]) => {
    if (!ids || ids.length === 0) return;
    const targetReservations = reservations.filter((r) => ids.includes(r.id));
    const bToACount = targetReservations.filter((r) => isBToAEntry(r)).length;

    if (bToACount > 0 && userRole !== 'admin') {
      showToast(
        `Action Blocked: ${bToACount} of the selected zaereen are in B to A. A pax added in B to A cannot be deleted at any cost until deleted by the admin.`,
        'error'
      );
      return;
    }

    const idSet = new Set(ids);
    const count = ids.length;
    const updated = reservations.filter((r) => !idSet.has(r.id));
    persist('reservations', updated);

    showToast(`Deleted ${count} zaer record${count > 1 ? 's' : ''}`);


  };

  // Toggle Money Given for accounts
  const handleToggleMoneyGiven = (reservationId: string, status: MoneyGivenStatus) => {
    const target = reservations.find((r) => r.id === reservationId);
    if (!target) return;

    const updated: Reservation = {
      ...target,
      moneyGiven: status,
      moneyGivenDate: status === 'Yes' ? new Date().toISOString().slice(0, 10) : undefined,
      updatedAt: new Date().toISOString(),
    };

    handleUpdateReservation(updated);
    showToast(`Money Given status updated to "${status}" for ${target.applicantName}`);
  };

  // Toggle Shift to Category A (Nizaam) - Reverting or removing requires Admin role
  const handleToggleShiftToCategoryA = (reservationId: string, willShift: boolean) => {
    const target = reservations.find((r) => r.id === reservationId);
    if (!target) return;

    if (!willShift && userRole !== 'admin') {
      showToast(
        'Action Blocked: A pax added in B to A cannot be deleted or reverted at any cost until deleted by the admin.',
        'error'
      );
      return;
    }

    const slipNo = willShift ? (target.requestSlipNo || `REQ-SLIP-${Math.floor(1000 + Math.random() * 9000)}`) : undefined;
    const updated: Reservation = {
      ...target,
      shiftToCategoryA: willShift,
      accommodationCategory: willShift ? 'Category A (Nizaam)' : 'Category B (Standard)',
      requestSlipNo: slipNo,
      requestSlipDate: willShift ? new Date().toISOString().slice(0, 10) : undefined,
      moneyGiven: willShift ? target.moneyGiven || 'No' : 'No',
      updatedAt: new Date().toISOString(),
    };

    handleUpdateReservation(updated);
    showToast(
      willShift
        ? `Shifted ${target.applicantName} to Category A (Nizaam). Request Slip: ${slipNo}`
        : `Reverted ${target.applicantName} to Standard (B)`
    );
  };

  // Direct allotment executor
  const executeDirectAllot = (
    reservationId: string,
    building: string,
    roomNumber: string,
    forceReason?: string
  ) => {
    const target = reservations.find((r) => r.id === reservationId);
    if (!target) return;

    const hadPreviousRoom = !!target.roomNumber && String(target.roomNumber).trim() !== '';
    const isChanged = hadPreviousRoom && String(target.roomNumber) !== String(roomNumber) && roomNumber !== '';
    const newHistory = target.roomChangeHistory ? [...target.roomChangeHistory] : [];
    if (isChanged) {
      newHistory.push({
        fromRoom: target.roomNumber,
        fromBuilding: target.building,
        toRoom: roomNumber,
        toBuilding: building,
        changedAt: new Date().toISOString(),
        reason: forceReason || 'Room changed via Room Allotment',
      });
    }

    const updatedRes: Reservation = {
      ...target,
      building,
      roomNumber,
      isRoomChanged: target.isRoomChanged || isChanged,
      roomChangeHistory: newHistory,
      updatedAt: new Date().toISOString(),
    };

    handleUpdateReservation(updatedRes);
    showToast(
      roomNumber
        ? `${isChanged ? `Changed room from ${target.roomNumber} to ${roomNumber}` : `Allotted ${building} Hotel Room ${roomNumber}`} for ${target.applicantName}`
        : `Removed room allotment for ${target.applicantName}`
    );
  };

  /**
   * Allot a room to one zair. Nothing is blocked: a room that breaks an allocation rule (including capacity and
   * same-day turnover) opens the override warning, and the Admin decides. `_forceConfirmed` is kept for callers.
   */
  const handleAllotRoom = (
    reservationId: string,
    building: string,
    roomNumber: string,
    _forceConfirmed: boolean = false
  ) => {
    const target = reservations.find((r) => r.id === reservationId);
    if (!target) return;

    if (!roomNumber) {
      executeDirectAllot(reservationId, building, '', 'Room allotment cleared');
      return;
    }

    const warnings = manualWarnings([target], building, roomNumber);
    confirmManualAllot('allot', [{ members: [target], building, roomNumber, warnings, fromRoom: roomLabel(target) }], target.applicantName,
      (note) => executeDirectAllot(reservationId, building, roomNumber, note));
  };

  // Direct batch allotment executor for family
  const executeBatchFamilyAllot = (
    tourRefNo: string,
    family: string,
    building: string,
    roomNumber: string,
    matches: Reservation[],
    matchIds: Set<string>,
    forceReason?: string
  ) => {
    const now = new Date().toISOString();
    const updated = reservations.map((r) => {
      if (matchIds.has(r.id)) {
        const hadPreviousRoom = !!r.roomNumber && String(r.roomNumber).trim() !== '';
        const isChanged = hadPreviousRoom && String(r.roomNumber) !== String(roomNumber) && roomNumber !== '';
        const newHistory = r.roomChangeHistory ? [...r.roomChangeHistory] : [];
        if (isChanged) {
          newHistory.push({
            fromRoom: r.roomNumber,
            fromBuilding: r.building,
            toRoom: roomNumber,
            toBuilding: building,
            changedAt: now,
            reason: forceReason || (family ? `Family ${family} batch reallocation` : 'Batch reallocation'),
          });
        }

        return {
          ...r,
          building,
          roomNumber,
          isRoomChanged: r.isRoomChanged || isChanged,
          roomChangeHistory: newHistory,
          updatedAt: now,
        };
      }
      return r;
    });

    handleBatchUpdateReservations(updated);
    // Zaereen with no family code are allotted by name: there is no family number to speak of.
    const whom = family
      ? `all ${matches.length} members of Family "${family}"`
      : matches.length === 1
      ? matches[0].applicantName
      : `${matches.length} zaereen (no family code)`;
    showToast(
      roomNumber
        ? `Allotted ${building} Room ${roomNumber} to ${whom} (${tourRefNo || 'all tours'})!`
        : `Cleared room allotment for ${family ? `Family "${family}" (${matches.length} members)` : whom}`
    );
  };

  // Batch Allot Room to entire Family on a Tour ID (or whole family in one go, with buffer support & force allotment option)
  const handleBatchAllotFamily = (
    tourRefNo: string,
    family: string,
    building: string,
    roomNumber: string,
    _forceConfirmed: boolean = false,
    memberIds?: string[]
  ) => {
    const safeTour = String(tourRefNo || '').trim().toLowerCase();
    const safeFam = String(family || '').trim().toLowerCase();
    const chosen = memberIds?.length ? new Set(memberIds) : null;

    // The room pop-up names the exact members (the family on this trip, or a household grouped by HOF ID).
    // Without member IDs a family is found by its family code. Zaereen with no family code are never gathered as
    // one "family" this way: the caller names them by ID.
    const matches = chosen ? reservations.filter((r) => chosen.has(r.id)) : !safeFam ? [] : reservations.filter((r) => {
      const rFam = String(r.family || '').trim().toLowerCase();
      const rTour = String(r.tourRefNo || r.tourId || '').trim().toLowerCase();
      const matchFamily = rFam === safeFam;
      const matchTour = !safeTour || rTour === safeTour;
      return matchFamily && matchTour;
    });

    if (matches.length === 0) {
      showToast(
        family
          ? `No zaereen found for Family "${family}"${tourRefNo ? ` in Tour "${tourRefNo}"` : ''}`
          : 'Choose the zaereen to allot: this zair has no family code, so allot them on their own.',
        'error'
      );
      return;
    }

    const matchIds = new Set(matches.map((m) => m.id));

    if (!roomNumber) {
      executeBatchFamilyAllot(tourRefNo, family, building, roomNumber, matches, matchIds);
      return;
    }

    const effectivePax = countEffectivePax(matches);
    const infantCount = matches.length - effectivePax;
    const paxSummary = infantCount > 0
      ? `${matches.length} zaereen (${effectivePax} bed pax, ${infantCount} infant <3y not counted in room pax)`
      : `${matches.length} pax`;
    const warnings = manualWarnings(matches, building, roomNumber);
    confirmManualAllot('family-allot', [{ members: matches, building, roomNumber, warnings, fromRoom: roomLabel(matches[0]) }],
      `${family ? `Family ${family}` : matches.length === 1 ? matches[0].applicantName : `${matches[0].applicantName} and ${matches.length - 1} more (no family code)`} · ${paxSummary}${tourRefNo ? ` · ${tourRefNo}` : ''}`,
      (note) => executeBatchFamilyAllot(tourRefNo, family, building, roomNumber, matches, matchIds, note));
  };

  // AI Planner: allocate a reviewed plan in one save. A zair who got a room meanwhile keeps it.
  const handleApplyPlan = (items: PlanAllocationItem[]) => {
    const byId = new Map(items.map((i) => [i.reservationId, i]));
    const now = new Date().toISOString();
    const people = new Set<string>();
    const savedIds = new Set<string>();
    let records = 0;
    const next = reservationsRef.current.map((r) => {
      const item = byId.get(r.id);
      if (!item || String(r.roomNumber || '').trim()) return r;
      records++;
      savedIds.add(r.id);
      people.add(item.personId);
      return { ...r, building: item.building, roomNumber: item.roomNumber, updatedAt: now };
    });
    const applied = people.size;
    const skipped = new Set(items.map((i) => i.personId)).size - applied;
    if (records) persist('reservations', next);
    // Rooms the Admin chose in the plan against the rules: one log entry per family and room.
    const overridden = new Map<string, { item: PlanAllocationItem; ids: string[] }>();
    for (const item of items) {
      if (!item.override) continue;
      const key = `${item.building}|${item.roomNumber}|${item.override.at}`;
      overridden.set(key, { item, ids: [...(overridden.get(key)?.ids || []), item.reservationId] });
    }
    const byAdmin = new Map<string, OverrideMove[]>();
    for (const { item, ids } of overridden.values()) {
      const members = next.filter((r) => ids.includes(r.id) && savedIds.has(r.id));
      if (!members.length) continue;
      const admin = item.override!.admin;
      byAdmin.set(admin, [...(byAdmin.get(admin) || []), { members, building: item.building, roomNumber: item.roomNumber, warnings: item.override!.rules }]);
    }
    for (const [admin, moves] of byAdmin) logOverrides('planner', moves, admin);
    showToast(
      applied
        ? `Allocated ${applied} zaereen from the AI plan.${skipped ? ` ${skipped} already had a room.` : ''}`
        : 'Nothing allocated: everyone in the plan already has a room.',
      applied ? 'success' : 'info'
    );
    return { applied, skipped };
  };

  // Switch or Atomically Swap Rooms between Guest/Family A and Guest/Family B
  const handleSwapRooms = (
    sourceReservationIds: string[],
    targetBuilding: string,
    targetRoomNumber: string,
    options: {
      swapWithExistingOccupants: boolean;
      reason?: string;
    }
  ) => {
    const sourceIdSet = new Set(sourceReservationIds);
    const sourceList = reservations.filter((r) => sourceIdSet.has(r.id));
    if (sourceList.length === 0) return;

    const primary = sourceList[0];
    const originBuilding = primary.building || 'Saifee';
    const originRoom = primary.roomNumber || '';
    const now = new Date().toISOString();

    // Occupants who move back to the origin room in a swap.
    let targetOccupantIdSet = new Set<string>();
    let overlappingOccupants: Reservation[] = [];
    if (options.swapWithExistingOccupants && originRoom) {
      const arrivalDate = primary.arrivalDate || primary.arrivalDateTime || primary.rawArrivalStr || '';
      const departureDate = primary.departureDate || primary.departureDateTime || primary.rawDepartureStr || '';
      overlappingOccupants = getRoomBookingsForDuration(targetBuilding, targetRoomNumber, arrivalDate, departureDate,
        reservations.filter((r) => !sourceIdSet.has(r.id)));
      targetOccupantIdSet = new Set(overlappingOccupants.map((o) => o.id));
    }

    // Allocation rules for each move. The Admin may override them after the warning.
    const stayers = reservations.filter((r) => !sourceIdSet.has(r.id) && !targetOccupantIdSet.has(r.id));
    const moves: OverrideMove[] = [{ members: sourceList, building: targetBuilding, roomNumber: targetRoomNumber, fromRoom: roomLabel(primary),
      warnings: manualWarnings(sourceList, targetBuilding, targetRoomNumber, stayers) }];
    if (overlappingOccupants.length) moves.push({ members: overlappingOccupants, building: originBuilding, roomNumber: originRoom,
      fromRoom: `${targetBuilding} ${targetRoomNumber}`, warnings: manualWarnings(overlappingOccupants, originBuilding, originRoom, stayers) });
    const applySwap = (note?: string) => {
    const reasonFor = (fallback: string) => [options.reason || fallback, note].filter(Boolean).join(' · ');
    const updated = reservations.map((r) => {
      if (sourceIdSet.has(r.id)) {
        const hadPrev = !!r.roomNumber && String(r.roomNumber).trim() !== '';
        const isChanged =
          hadPrev &&
          (String(r.roomNumber) !== String(targetRoomNumber) ||
            String(r.building || '').toLowerCase() !== String(targetBuilding).toLowerCase());
        const history = r.roomChangeHistory ? [...r.roomChangeHistory] : [];
        if (isChanged) {
          history.push({
            fromRoom: r.roomNumber,
            fromBuilding: r.building,
            toRoom: targetRoomNumber,
            toBuilding: targetBuilding,
            changedAt: now,
            reason: reasonFor(options.swapWithExistingOccupants
              ? `Swapped rooms with ${targetBuilding} Rm ${targetRoomNumber}`
              : 'Switched room'),
          });
        }
        return {
          ...r,
          building: targetBuilding,
          roomNumber: targetRoomNumber,
          isRoomChanged: r.isRoomChanged || isChanged,
          roomChangeHistory: history,
          updatedAt: now,
        };
      }

      if (targetOccupantIdSet.has(r.id)) {
        const history = r.roomChangeHistory ? [...r.roomChangeHistory] : [];
        history.push({
          fromRoom: r.roomNumber,
          fromBuilding: r.building,
          toRoom: originRoom,
          toBuilding: originBuilding,
          changedAt: now,
          reason: reasonFor(`Swapped rooms with ${originBuilding} Rm ${originRoom}`),
        });
        return {
          ...r,
          building: originBuilding,
          roomNumber: originRoom,
          isRoomChanged: true,
          roomChangeHistory: history,
          updatedAt: now,
        };
      }

      return r;
    });

    handleBatchUpdateReservations(updated);
    if (options.swapWithExistingOccupants && targetOccupantIdSet.size > 0) {
      showToast(
        `Swapped ${originBuilding} Rm ${originRoom} (${sourceList.length} pax) ↔ ${targetBuilding} Rm ${targetRoomNumber} (${targetOccupantIdSet.size} pax)`
      );
    } else {
      showToast(
        `Switched ${sourceList.length > 1 ? `${sourceList.length} zaereen` : primary.applicantName} to ${targetBuilding} Rm ${targetRoomNumber}`
      );
    }
    };

    confirmManualAllot(options.swapWithExistingOccupants ? 'swap' : 'switch', moves,
      sourceList.length > 1 ? `${sourceList.length} zaereen` : primary.applicantName, applySwap);
  };

  // Batch shift selected zaereen or entire Tour ID to Category A (Nizaam)
  const handleBatchShiftToCategoryA = (
    reservationIds: string[],
    moneyGiven: MoneyGivenStatus = 'Yes',
    notes?: string,
    roomOverride?: { building: string; roomNumber: string }
  ) => {
    const slipDate = new Date().toISOString().slice(0, 10);
    const idSet = new Set(reservationIds);
    const cleanRoom = roomOverride?.roomNumber?.trim() || '';
    const cleanBuilding = roomOverride?.building?.trim() || '';
    const updated = reservationsRef.current.map((r) => {
      if (idSet.has(r.id)) {
        const slipNo = r.requestSlipNo || `SLIP-${r.tourRefNo?.slice(-4) || 'TOUR'}-${r.family || 'FAM'}-${Date.now().toString().slice(-4)}`;
        return {
          ...r,
          category: 'B to A',
          shiftToCategoryA: true,
          accommodationCategory: 'Category A (Nizaam)' as const,
          moneyGiven,
          moneyGivenDate: moneyGiven === 'Yes' ? slipDate : undefined,
          moneyNotes: notes !== undefined ? notes : r.moneyNotes,
          requestSlipNo: slipNo,
          requestSlipDate: slipDate,
          ...(cleanRoom
            ? {
                building: cleanBuilding || r.building || 'Burhani',
                roomNumber: cleanRoom,
              }
            : {}),
          updatedAt: new Date().toISOString(),
        };
      }
      return r;
    });

    persist('reservations', updated);

    showToast(
      `Shifted ${reservationIds.length} pilgrim(s) to Category A (Payment / Money Given: ${moneyGiven}${cleanRoom ? ` · ${cleanBuilding || ''} Rm ${cleanRoom}` : ''})`
    );
  };

  // Toggle Refund Given for A to B accounts slips
  const handleToggleRefundGiven = (reservationId: string, status: MoneyGivenStatus) => {
    const target = reservations.find((r) => r.id === reservationId);
    if (!target) return;

    const slipDate = new Date().toISOString().slice(0, 10);
    const updated: Reservation = {
      ...target,
      shiftDirection: 'A_TO_B',
      accommodationCategory: 'Category B (Standard)',
      refundGiven: status,
      refundGivenDate: status === 'Yes' ? slipDate : undefined,
      refundSlipNo:
        target.refundSlipNo ||
        `REF-A2B-${target.tourRefNo?.slice(-4) || 'TOUR'}-${target.family || 'FAM'}-${Date.now().toString().slice(-4)}`,
      refundSlipDate: target.refundSlipDate || slipDate,
      updatedAt: new Date().toISOString(),
    };

    handleUpdateReservation(updated);
    showToast(`A to B refund status updated to "${status}" for ${target.applicantName}`);
  };

  // Batch shift selected zaereen or Tour ID to Category B (A to B slip)
  const handleBatchShiftToCategoryB = (
    reservationIds: string[],
    refundGiven: MoneyGivenStatus = 'No',
    notes?: string
  ) => {
    const slipDate = new Date().toISOString().slice(0, 10);
    const idSet = new Set(reservationIds);
    const tourSlipNoMap = new Map<string, string>();
    const updated = reservations.map((r) => {
      if (idSet.has(r.id)) {
        const tourKey = (r.tourRefNo || r.tourId || 'TOUR').trim();
        let slipNo = r.refundSlipNo || tourSlipNoMap.get(tourKey);
        if (!slipNo) {
          slipNo = `REF-A2B-${tourKey.slice(-4) || 'TOUR'}-${Date.now().toString().slice(-4)}`;
          tourSlipNoMap.set(tourKey, slipNo);
        }
        return {
          ...r,
          shiftToCategoryA: false,
          shiftDirection: 'A_TO_B' as const,
          accommodationCategory: 'Category B (Standard)' as const,
          refundGiven,
          refundGivenDate: refundGiven === 'Yes' ? slipDate : undefined,
          refundAmountNotes: notes !== undefined ? notes : r.refundAmountNotes,
          refundSlipNo: slipNo,
          refundSlipDate: r.refundSlipDate || slipDate,
          updatedAt: new Date().toISOString(),
        };
      }
      return r;
    });

    persist('reservations', updated);


    showToast(
      `Saved ${reservationIds.length} pax to A ➔ B Slip (Refund Given: ${refundGiven})`
    );
  };

  // Import from Excel Sheet (User request: "When append dont append duplicates only unique should be added")
  const handleImportFromExcel = (
    imported: Reservation[],
    mode: 'replace' | 'append'
  ) => {
    let finalReservations: Reservation[];
    let feedbackToast = '';

    if (mode === 'replace') {
      const matchedExistingIds = new Set<string>();
      const preservedImports = deduplicateReservationList(imported).map((imp) => {
        const match = reservations.find((ex) => isDuplicateReservation(ex, imp));
        if (!match) return imp;
        matchedExistingIds.add(match.id);
        const existingRoom = normalizeRoomNumber(match.roomNumber);
        const impRoom = normalizeRoomNumber(imp.roomNumber);
        return {
          ...imp,
          id: match.id,
          roomNumber: existingRoom || impRoom || '',
          building: existingRoom ? (match.building || imp.building || '') : (imp.building || match.building || ''),
          roomId: existingRoom ? (match.roomId || imp.roomId) : imp.roomId,
          isRoomChanged: match.isRoomChanged || imp.isRoomChanged,
          roomChangeHistory: match.roomChangeHistory || imp.roomChangeHistory,
          idara: imp.idara || match.idara,
          isSpecialGuest: match.isSpecialGuest !== undefined ? match.isSpecialGuest : imp.isSpecialGuest,
          specialRemarks: match.specialRemarks || imp.specialRemarks,
          shiftToCategoryA: match.shiftToCategoryA || imp.shiftToCategoryA,
          shiftDirection: match.shiftDirection || imp.shiftDirection,
          moneyGiven: match.moneyGiven && match.moneyGiven !== 'No' ? match.moneyGiven : imp.moneyGiven,
          requestSlipNo: match.requestSlipNo || imp.requestSlipNo,
          refundGiven: match.refundGiven || imp.refundGiven,
          refundSlipNo: match.refundSlipNo || imp.refundSlipNo,
        };
      });
      const preservedUnmatchedAllotted = reservations.filter(
        (ex) => !matchedExistingIds.has(ex.id) && !!normalizeRoomNumber(ex.roomNumber)
      );
      finalReservations = deduplicateReservationList([...preservedImports, ...preservedUnmatchedAllotted]);
      feedbackToast = `Imported ${preservedImports.length} records from Excel while preserving ${preservedUnmatchedAllotted.length > 0 ? 'all ' : ''}existing allotted rooms. Saved to backend.`;
    } else {
      const { uniqueToAppend, totalDuplicatesSkipped, updatedExistingCount, finalReservations: merged } = deduplicateForAppend(
        reservations,
        imported
      );
      finalReservations = merged;

      const updateMsg = updatedExistingCount > 0 ? ` (${updatedExistingCount} records updated with new arrival & departure times)` : '';
      if (uniqueToAppend.length === 0) {
        feedbackToast = updatedExistingCount > 0
          ? `Updated ${updatedExistingCount} existing zaereen with new arrival/departure times & dates from Excel. No duplicates added!`
          : `All ${imported.length} zaereen in the sheet are already present. No duplicates were added!`;
      } else if (totalDuplicatesSkipped > 0) {
        feedbackToast = `Appended ${uniqueToAppend.length} unique zaereen${updateMsg} (${totalDuplicatesSkipped} duplicate${totalDuplicatesSkipped > 1 ? 's' : ''} skipped). Saved to backend!`;
      } else {
        feedbackToast = `Appended ${uniqueToAppend.length} unique zaereen to database${updateMsg}. Saved to backend!`;
      }
    }

    // Auto-discover any new categories from the imported sheet
    const importedCats = Array.from(new Set(imported.map((r) => r.category).filter(Boolean)));
    const mergedCats = Array.from(new Set([...categories, ...importedCats]));
    if (mergedCats.length > categories.length) {
      setCategories(mergedCats);
      void handleSaveCategories(mergedCats);
    }

    persist('reservations', finalReservations);

    showToast(feedbackToast);


    setActiveTab('reservations');

  };

  // Room status updater (e.g. block / unblock)
  const handleUpdateRoomStatus = (roomId: string, status: RoomStatus) => {
    const updatedRooms = rooms.map((r) => (r.id === roomId ? { ...r, status } : r));
    persist('rooms', updatedRooms);

  };

  const handleUpdateRoomDetails = (updatedRoom: Room) => {
    const updatedRooms = rooms.map((r) => (r.id === updatedRoom.id ? updatedRoom : r));
    persist('rooms', updatedRooms);

  };

  const handleResetToSaifeeBurhaniRooms = async () => {
    if (!window.confirm('Reset hotel inventory to the official 120 rooms across Burhani (44), Saifee (70), and Badri (6)?')) return;
    await saveQueue.current;
    const freshRooms = await resetBackendRooms();
    if (!freshRooms) return showToast('Could not reset the room inventory.', 'error');
    await handleRefreshLiveComputerData(false);
    showToast('Restored the official 120 rooms.');
  };

  // Add or update rooms in any official or newly added building. Custom rooms and edited specs are kept as entered.
  const handleAddRooms = (newRoomsToAdd: Room[]) => {
    const cleanIncoming = deduplicateRooms(newRoomsToAdd);
    if (cleanIncoming.length === 0) {
      showToast('Enter valid building and room details.', 'error');
      return;
    }

    const existingKeys = new Set(rooms.map((r) => getCanonicalRoomKey(r.building, r.roomNumber)));
    const updated = cleanIncoming.filter((r) => existingKeys.has(getCanonicalRoomKey(r.building, r.roomNumber))).length;
    const added = cleanIncoming.length - updated;
    const finalRooms = mergeRoomsIntoInventory(rooms, cleanIncoming);

    persist('rooms', finalRooms);

    const buildings = Array.from(new Set(cleanIncoming.map((r) => r.building))).join(', ');
    const summary = [added && `added ${added} room${added === 1 ? '' : 's'}`, updated && `updated ${updated}`]
      .filter(Boolean).join(', ');
    showToast(`${summary.charAt(0).toUpperCase()}${summary.slice(1)} in ${buildings}. Inventory: ${finalRooms.length} rooms.`);
  };

  const handleDeleteRoom = (roomId: string) => {
    const targetRoom = rooms.find((r) => r.id === roomId);
    if (targetRoom) {
      const targetNum = normalizeRoomNumber(targetRoom.roomNumber);
      const targetBldg = normalizeBuildingName(targetRoom.building).toLowerCase();
      const hasAllottedGuests = reservations.some(
        (res) =>
          normalizeRoomNumber(res.roomNumber) === targetNum &&
          normalizeBuildingName(res.building).toLowerCase() === targetBldg
      );
      if (hasAllottedGuests) {
        showToast(
          `Cannot delete ${targetRoom.building} Room ${targetRoom.roomNumber} because it has allotted Zaereen. Rooms allotted should not be deleted.`,
          'error'
        );
        return;
      }
    }

    const updated = rooms.filter((r) => r.id !== roomId);
    persist('rooms', updated);

    showToast('Room removed from inventory.');
  };

  return (
    <div className="min-h-screen bg-canvas text-ink font-sans">
      {/* Top Navbar */}
      <Navbar
        activeTab={visibleTab}
        setActiveTab={navigateTab}
        userRole={userRole}
        onOpenRoleModal={() => setIsRoleModalOpen(true)}
        onOpenPdfModal={handleOpenPdfModal}
        onOpenUploadExcel={() => setIsExcelUploadOpen(true)}
        onOpenReceptionSlip={handleOpenReceptionSlip}
        onPullNkerp={handlePullNkerp}
        isPulling={manualPullRunning}
        roomsCount={rooms.length}
        onOpenAddBuildingRooms={() => {

          setIsAddBuildingRoomsOpen(true);
        }}
        nkerpSync={syncWithSavedData}
        emailsRunning={najafEmails.run.running}
        pullStatus={pullStatus}
      />
      <SyncAccessKeyModal sync={nkerpSync} />

      {/* Main Container - Full Screen Width with mobile bottom-bar clearance */}
      <div className="app-content">
      <main key={visibleTab} className="tab-enter mx-auto w-full max-w-[1720px] px-3 sm:px-5 lg:px-8 pt-4 sm:pt-6 lg:pt-9 pb-28 lg:pb-14">
        {visibleTab === 'dashboard' && (
          <Dashboard
            reservations={reservations}
            rooms={rooms}
            onNavigateTab={navigateTab}
            readOnly={isReceptionist}
            onOpenUploadExcel={() => setIsExcelUploadOpen(true)}
            onOpenReceptionSlip={handleOpenReceptionSlip}
            onOpenAddZaer={isReceptionist ? undefined : () => setIsAddZaerOpen(true)}
            onOpenAddTourGroup={isReceptionist ? undefined : () => setIsAddTourGroupOpen(true)}
            onDownloadTemplate={downloadSampleExcelTemplate}
            onAllotRoom={handleAllotRoom}
            onBatchAllotFamily={isReceptionist ? undefined : handleBatchAllotFamily}
            onAddReservation={isReceptionist ? undefined : handleAddReservation}
            onUpdateReservation={isReceptionist ? undefined : handleUpdateReservation}
            onBatchUpdateReservations={isReceptionist ? undefined : handleBatchUpdateReservations}
            onDeleteReservation={isReceptionist ? undefined : handleDeleteReservation}
            onToggleBlockRoom={isReceptionist ? undefined : (roomId) => {
              const r = rooms.find((rm) => rm.id === roomId);
              if (r) {
                handleUpdateRoomStatus(roomId, r.status === 'blocked' ? 'available' : 'blocked');
              }
            }}
            userRole={userRole}
            onOpenQuickAllotModal={isReceptionist ? undefined : (res) => setQuickAllotTarget(res)}
            onOpenSwitchRoomModal={isReceptionist ? undefined : (target) => setSwitchRoomTarget(target)}
            isLiveBackendConnected={isLiveBackendConnected}
            pullStatus={pullStatus}
            isPulling={manualPullRunning}
            onPullNkerp={handlePullNkerp}
            onExportRoomAllocation={() => exportRoomAllocation(reservations, rooms)}
            onRefreshLiveComputerData={() => handleRefreshLiveComputerData(true)}
            onOpenAddBuildingRooms={isReceptionist ? undefined : () => {

              setIsAddBuildingRoomsOpen(true);
            }}
            onOpenPdfModal={handleOpenPdfModal}
          />
        )}

        {visibleTab === 'reservations' && (
          <ReservationsView
            reservations={reservations}
            photos={photos}
            rooms={rooms}
            categories={categories}
            onAddReservation={handleAddReservation}
            onUpdateReservation={handleUpdateReservation}
            onBatchUpdateReservations={handleBatchUpdateReservations}
            onDeleteReservation={handleDeleteReservation}
            onBatchDeleteReservations={handleBatchDeleteReservations}
            onOpenUploadExcel={() => setIsExcelUploadOpen(true)}
            onDownloadTemplate={downloadSampleExcelTemplate}
            onOpenAccountsSlip={(res) => handleOpenAccountsSlipModal(res, 'B_TO_A')}
            onOpenAToBSlip={(res, selectedIds) => handleOpenAccountsSlipModal(res || null, 'A_TO_B', selectedIds)}
            onOpenBToASlip={(res, selectedIds) => handleOpenAccountsSlipModal(res || null, 'B_TO_A', selectedIds)}
            onOpenReceptionSlip={handleOpenReceptionSlip}
            onOpenAddZaer={() => setIsAddZaerOpen(true)}
            onOpenAddTourGroup={() => setIsAddTourGroupOpen(true)}
            onOpenPdfModal={() => setIsPdfModalOpen(true)}
            onOpenCategoriesModal={() => setIsCategoriesModalOpen(true)}
            onNavigateToShifts={() => navigateTab('upgrades')}
            onBatchAllotFamily={handleBatchAllotFamily}
            onAllotRoom={handleAllotRoom}
            userRole={userRole}
            onOpenQuickAllotModal={(res) => setQuickAllotTarget(res)}
            onOpenSwitchRoomModal={(target) => setSwitchRoomTarget(target)}
            hiddenStays={hiddenStays}
            onHiddenStaysRestored={(count) => {
              setHiddenStays((n) => Math.max(0, n - count));
              showToast(`Restored ${count} stay${count === 1 ? '' : 's'}. ${count === 1 ? 'It returns' : 'They return'} with the NKERP pull that has just started.`);
              window.setTimeout(() => void handleRefreshLiveComputerData(false), 4000);
            }}
          />
        )}

        {visibleTab === 'planner' && (
          <AllocationPlannerView
            reservations={reservations}
            rooms={rooms}
            userRole={userRole}
            onApplyPlan={handleApplyPlan}
            onShiftToB={(ids) => handleBatchShiftToCategoryB(ids, 'No')}
            onOpenSync={() => navigateTab('sync')}
            rules={plannerRules}
            onSaveRules={handleSavePlannerRules}
            onConfirmOverride={confirmPlannerOverride}
          />
        )}
        {visibleTab === 'planner' && !isReceptionist && <OverrideLogPanel refreshKey={overrideLogVersion} />}

        {visibleTab === 'approvals' && <ApprovalsView />}

        {visibleTab === 'reshuffle' && (
          <Suspense fallback={<div className="rounded-2xl border border-stone-200 bg-white shadow-xs p-8 text-center text-sm text-stone-600">Loading the reshuffle…</div>}>
            <ReshuffleView />
          </Suspense>
        )}

        {visibleTab === 'upgrades' && (<>
          <CategoryUpgradeView
            reservations={reservations}
            rooms={rooms}
            onToggleMoneyGiven={handleToggleMoneyGiven}
            onOpenAccountsSlip={(res) => handleOpenAccountsSlipModal(res, 'B_TO_A')}
            onOpenAToBSlip={() => handleOpenAccountsSlipModal(null, 'A_TO_B')}
            onOpenBToASlipForIds={(ids) => handleOpenAccountsSlipModal(null, 'B_TO_A', ids)}
            onToggleShiftToCategoryA={handleToggleShiftToCategoryA}
            onBatchShiftToCategoryA={handleBatchShiftToCategoryA}
            onAddZaer={handleAddReservation}
            onAddTourBatch={handleAddTourBatch}
            onDeleteReservation={handleDeleteReservation}
            userRole={userRole}
          />
          <SlipRecordsPanel refreshKey={isAccountsSlipOpen} />
        </>)}

        {visibleTab === 'sync' && <NkerpSyncView sync={syncWithSavedData} />}

        {visibleTab === 'emails' && <NajafEmailsView emails={najafEmails} sync={nkerpSync} />}

        {visibleTab === 'rooms' && (
          <RoomsManagementView
            rooms={rooms}
            reservations={reservations}
            readOnly={isReceptionist}
            onUpdateRoomStatus={handleUpdateRoomStatus}
            onUpdateRoomDetails={handleUpdateRoomDetails}
            onResetRoomsToSaifeeBurhani={handleResetToSaifeeBurhaniRooms}
            onAddRooms={isReceptionist ? undefined : handleAddRooms}
            onDeleteRoom={isReceptionist ? undefined : handleDeleteRoom}
            onOpenSwitchRoomModal={isReceptionist ? undefined : (target) => setSwitchRoomTarget(target)}
          />
        )}
      </main>
      </div>

      {/* Excel Upload Modal */}
      <ExcelUploadModal
        isOpen={isExcelUploadOpen}
        onClose={() => setIsExcelUploadOpen(false)}
        onImportSuccess={handleImportFromExcel}
        existingCount={reservations.length}
        existingReservations={reservations}
      />

      {/* Add Zair Manual Entry Modal */}
      <AddZaerModal
        isOpen={isAddZaerOpen}
        onClose={() => setIsAddZaerOpen(false)}
        onAddZaer={handleAddReservation}
        existingReservations={reservations}
        rooms={rooms}
        categories={categories}
        onSwitchToAddTourGroup={() => {
          setIsAddZaerOpen(false);
          setIsAddTourGroupOpen(true);
        }}
      />

      {/* Add Tour Group (Shared Tour ID, Shared Dates, Different Family IDs & Multiple Individuals) */}
      <AddTourGroupModal
        isOpen={isAddTourGroupOpen}
        onClose={() => setIsAddTourGroupOpen(false)}
        onAddTourBatch={handleAddTourBatch}
        existingReservations={reservations}
        rooms={rooms}
        categories={categories}
      />

      {/* Reception Daily Operational Slip Modal */}
      {isReceptionSlipOpen && (
        <ReceptionDailySlipModal
          isOpen={isReceptionSlipOpen}
          onClose={() => setIsReceptionSlipOpen(false)}
          reservations={reservations}
          rooms={rooms}
          initialTab={receptionSlipInitialTab}
          readOnly={isReceptionist}
          onUpdateReservation={isReceptionist ? undefined : handleUpdateReservation}
          onBatchUpdateReservations={isReceptionist ? undefined : handleBatchUpdateReservations}
        />
      )}

      {/* Category B to A & A to B Accounts Request Slip Modal */}
      <AccountsRequestSlipModal
        isOpen={isAccountsSlipOpen}
        reservation={activeAccountsSlipReservation}
        allReservations={reservations}
        initialDirection={accountsSlipDirection}
        initialSelectedIds={accountsSlipInitialIds}
        onClose={() => {
          setIsAccountsSlipOpen(false);
          setActiveAccountsSlipReservation(null);
          setAccountsSlipInitialIds(undefined);
        }}
        onToggleMoneyGiven={handleToggleMoneyGiven}
        onToggleRefundGiven={handleToggleRefundGiven}
        onBatchShiftToCategoryA={handleBatchShiftToCategoryA}
        onBatchShiftToCategoryB={handleBatchShiftToCategoryB}
      />

      {isCategoriesModalOpen && <CategoriesModal
        isOpen
        onClose={() => setIsCategoriesModalOpen(false)}
        categories={categories}
        onSaveCategories={handleSaveCategories}
      />}

      <AddBuildingAndRoomsModal
        isOpen={isAddBuildingRoomsOpen}
        onClose={() => setIsAddBuildingRoomsOpen(false)}
        existingRooms={rooms}
        onAddRooms={handleAddRooms}
      />

      {/* Administrative PDF Export Modal */}
      <PdfExportModal
        isOpen={isPdfModalOpen}
        onClose={() => setIsPdfModalOpen(false)}
        reservations={reservations}
        rooms={rooms}
        initialReportType={pdfModalInitialReportType}
        initialTourId={pdfModalInitialTourId}
        manifestOnly={isReceptionist}
      />

      {/* Role Management Modal (Admin PIN vs Receptionist View-Only) */}
      <RoleManagementModal
        isOpen={isRoleModalOpen}
        onClose={() => setIsRoleModalOpen(false)}
        currentRole={userRole}
        adminPin={adminPin}
        onSaveRoleSettings={handleSaveRoleSettings}
      />

      {/* Quick Room Allotment Modal (Easy Allotment with capacity and buffer) */}
      {quickAllotTarget && (
        <QuickRoomAllotModal
          isOpen={true}
          onClose={() => setQuickAllotTarget(null)}
          targetReservation={quickAllotTarget}
          rooms={rooms}
          reservations={reservations}
          onAllotRoom={handleAllotRoom}
          onBatchAllotFamily={handleBatchAllotFamily}
          onOpenSwitchRoomModal={(target) => {
            setQuickAllotTarget(null);
            setSwitchRoomTarget(target);
          }}
        />
      )}

      {/* Switch or Swap Rooms Modal */}
      {switchRoomTarget && (
        <SwitchRoomModal
          isOpen={true}
          onClose={() => setSwitchRoomTarget(null)}
          target={switchRoomTarget}
          rooms={rooms}
          allReservations={reservations}
          onConfirmSwitch={handleSwapRooms}
        />
      )}

      {/* Manual allotment that overrides allocation rules: warning, then the Admin decides */}
      {overridePrompt && (
        <OverridePrompt
          moves={overridePrompt.moves}
          guestName={overridePrompt.guestName}
          planner={!overridePrompt.logNow}
          onCancel={() => setOverridePrompt(null)}
          onConfirm={acceptOverride}
        />
      )}

      {/* User request: "when the app is opened first ask to upload excel and then sync the document" */}
      {isSaving && <div role="status" className="fixed bottom-20 lg:bottom-5 left-5 lg:left-[calc(var(--rail-w)+1.25rem)] z-50 rounded-lg bg-stone-900 px-3 py-2 text-[13px] font-medium text-white shadow-lg">Saving to the app…</div>}

      {/* Toast Notification */}
      {toast && (
        <div role="status" className="fixed bottom-20 lg:bottom-6 left-3 right-3 sm:left-auto sm:right-6 sm:max-w-md z-50 flex items-start gap-2.5 px-4 py-3 bg-stone-900 text-white rounded-xl shadow-2xl text-sm leading-snug animate-in fade-in slide-in-from-bottom-2">
          {toast.type === 'error' ? (
            <AlertCircle className="w-4 h-4 mt-px text-rose-300 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 mt-px text-emerald-300 shrink-0" />
          )}
          <span className="flex-1">{toast.message}</span>
          <button
            onClick={() => setToast(null)}
            aria-label="Dismiss"
            className="-mr-1.5 -mt-1 w-8 h-8 shrink-0 flex items-center justify-center rounded-lg text-stone-300 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
