export type RoomCategory = 'Category A (Nizaam)' | 'Category B (Standard)' | 'B to A' | 'Executive Suite';

export type AccommodationCategory = 'Category B (Standard)' | 'Category A (Nizaam)';

export type RoomStatus = 'available' | 'occupied' | 'blocked' | 'cleaning';

export type MoneyGivenStatus = 'Yes' | 'No';

export type PaymentStatus = 'Paid' | 'Pending';

export const DEFAULT_ZAEREEN_CATEGORIES = [
  'Mumineen',
  'Muntasbeen',
  'Qasreali',
  'Baitezainy',
];

export type UserRole = 'admin' | 'receptionist';

export interface UserRoleSettings {
  role: UserRole;
  adminPin: string; // PIN required to switch from receptionist back to admin
  allowReceptionistPrinting: boolean;
}

export interface RoomChangeRecord {
  fromRoom: string;
  fromBuilding?: string;
  toRoom: string;
  toBuilding?: string;
  changedAt: string;
  changedBy?: string;
  reason?: string;
  /** The nights the change was for: from `nightsFrom` up to, not including, `nightsTo`. */
  nightsFrom?: string;
  nightsTo?: string;
}

/** One room of a stay that changes room: from the night of `from` until the next period starts, or departure. */
export interface RoomPeriod {
  from: string;
  building: string;
  roomNumber: string;
}

export interface RoomOccupancyDetail {
  room: Room;
  currentOccupancy: number;
  baseCapacity: number;
  bufferCapacity: number;
  maxCapacity: number;
  remainingSlots: number;
  isFull: boolean;
  isBufferUtilized: boolean;
  occupants: Reservation[];
}

export interface RoomAllotmentCheck {
  allowed: boolean;
  reason?: string;
  room?: Room;
  maxCapacity: number;
  currentOccupancy: number;
  remainingSlots: number;
  occupants: Reservation[];
  // Turnover timing conflict fields (When departure and arrival on same date and dep time is later than arr time)
  hasTimingConflict?: boolean;
  isSevereConflict?: boolean;
  canForceAllocate?: boolean; // false if departure is later than arrival by > 15 hours
  timingConflictDiffHours?: number;
  timingConflictMessage?: string;
  depTime?: string;
  arrTime?: string;
  conflictingGuestName?: string;
  isOverPaxLimit?: boolean;
}

export interface Room {
  id: string;
  roomNumber: string;
  building: string; // 'Burhani' or 'Saifee' (also matches 'BURHANI' / 'SAIFEE')
  floor: number;
  floorLabel?: string; // e.g. 'Ground', 'Mezzanine', 'Floor 1'
  capacity: number; // Pax (guests the room sleeps; drives allocation)
  pax?: number;
  buffer?: number; // Buffer count (extra guests allowed over capacity)
  beds?: number; // Number of physical beds in the room (a double bed counts as 1)
  toiletType?: string; // 'WESTERN' | 'INDIAN' | 'Both WESTERN & INDIAN'
  bedType?: string; // 'Single Beds' | 'Double Bed' | 'Both Single Bed & double Bed'
  category: RoomCategory;
  status: RoomStatus;
  blockedReason?: string;
  blockedSince?: string;
  expectedUnblockDate?: string;
  amenities: string[];
  notes?: string;
}

export interface ZaereenGuest {
  id: string;
  fullName: string;
  passportOrId: string;
  phone: string;
  gender: 'Male' | 'Female';
  nationality: string;
  isLeader?: boolean;
}

export interface TravelLeg {
  kind: 'subvenue' | 'flight' | 'saffan' | 'land';
  serviceDate: string;
  location: string;
  localTime?: string;
  flightCode?: string;
}

export interface Reservation {
  id: string;
  // Specific sequence from Excel sheet:
  itsId: string;            // ITS Id (e.g. '30318214')
  applicantName: string;    // Applicant Name (e.g. 'Nafisa Abbas Fatehi')
  age: number | string;     // Age (e.g. 65)
  jamaat?: string;          // Jamaat (e.g. 'HATEMI MOHALLA (MUMBAI)')
  rotationId?: string;      // Rotation Id
  category: string;         // Pilgrim Category: 'Mumineen', 'Muntasbeen', 'Qasreali', 'Baitezainy'
  gender: 'Male' | 'Female' | string; // Gender
  family: string;           // Family (e.g. 'F-1')
  idara?: string;           // Idara: stars the zair and asks for Burhani (see utils/idara)
  hofId?: string;           // HOF_ID (e.g. '20304504')
  groupAdmin?: string;      // GroupAdmin
  groupId?: string;         // GROUP_ID (e.g. '1766839506')
  tourRefNo: string;        // Tour Reference No. (e.g. 'NKERP/TOUR/2026/1333')
  officeName: string;       // Office Name (e.g. 'Fayz E Husayni Trust Mumbai')
  groupLeadName: string;    // Group Lead Name (e.g. 'Husain Shaikh Asgar Arsiwala')
  arrivalDate: string;      // Arrival Date (YYYY-MM-DD or formatted)
  departureDate: string;    // Departure Date (YYYY-MM-DD or formatted)
  arrivalTime?: string;     // Arrival Time (e.g. '11:00 AM')
  departureTime?: string;   // Departure Time (e.g. '01:00 AM')
  rawArrivalStr?: string;   // Original raw arrival text (e.g. '01-10-2026 11:00 AM')
  rawDepartureStr?: string; // Original raw departure text (e.g. '06-10-2026 01:00 AM')
  arrivalTravel?: TravelLeg[];
  departureTravel?: TravelLeg[];

  // Accommodation Shift (B to A upgrade OR A to B refund):
  shiftToCategoryA?: boolean;      // True if shifted from B to A (Nizaam)
  shiftDirection?: 'B_TO_A' | 'A_TO_B'; // Explicit shift direction for Accounts slips
  accommodationCategory?: AccommodationCategory; // 'Category B (Standard)' or 'Category A (Nizaam)'
  requestSlipNo?: string;          // Request slip generated for Accounts department
  requestSlipDate?: string;
  refundSlipNo?: string;           // A to B refund receipt slip number
  refundSlipDate?: string;         // A to B refund receipt date

  // Money Given / Refund Given for Accounts:
  moneyGiven: MoneyGivenStatus;    // 'Yes' | 'No'
  moneyGivenDate?: string;
  moneyNotes?: string;
  refundGiven?: MoneyGivenStatus;  // 'Yes' | 'No' for A to B refund
  refundGivenDate?: string;
  refundAmountNotes?: string;

  // Building & Room Allotment:
  building: string;         // 'Burhani', 'Saifee', 'Mohammedi' or 'Badri'
  roomNumber: string;       // e.g. '101'
  roomId?: string;
  /** Set only when the stay changes room (see services/roomPeriods); building and roomNumber are then today's room. */
  roomPeriods?: RoomPeriod[];
  /** Only on byRoom's entries, never saved: the room they came from, and the room they go to next. */
  movesFrom?: string;
  movesTo?: string;

  // Room Change History (User requirement: mark changed rooms with color & history bubble on tour hover)
  isRoomChanged?: boolean;
  roomChangeHistory?: RoomChangeRecord[];

  // Special Guest Requirements & Star Badge:
  isSpecialGuest?: boolean;        // True if starred as special guest / VIP / specific lodging requirement
  specialRemarks?: string;         // Special requirements (e.g. 'Ground floor only, wheelchair user, western toilet')

  // Tick button in the end to note if room allocation is uploaded on main portal:
  isUploadedToPortal: boolean; // true = uploaded / ticked, false = pending

  // Where the entry comes from (set by the server only, see entryMark):
  nkerpBaseline?: { building: string; roomNumber: string }; // The room NKERP last reported; absent = made in this portal
  nkerpDeletedAt?: string;  // When NKERP stopped listing a stay that came from it

  // Backwards compatibility helpers:
  familyNumber?: string;    // synced with family
  familyNo?: string;        // synced with family
  tourId?: string;          // synced with tourRefNo
  tourName?: string;
  paxCount?: number;        // guest count (defaults to 1 or family size)
  pax?: number;             // synced with paxCount
  totalGuests?: number;     // synced with paxCount
  arrivalDateTime?: string; // synced with arrivalDate
  departureDateTime?: string; // synced with departureDate
  entryPort?: string;       // optional legacy
  exitPort?: string;        // optional legacy
  guestLeaderName?: string; // synced with groupLeadName or applicantName
  guestContact?: string;
  zaereenGuests?: ZaereenGuest[];
  isUpgradedFromBToA?: boolean; // synced with shiftToCategoryA
  upgradeReason?: string;
  upgradeApprovalBy?: string;
  specialRequests?: string;
  remarks?: string;
  notes?: string;
  paymentHistory?: any[];
  assignedCategory?: RoomCategory;
  baseCost?: number;
  upgradeFee?: number;
  totalCost?: number;
  amountPaid?: number;
  balanceDue?: number;
  paymentStatus?: PaymentStatus;

  createdAt: string;
  updatedAt: string;
}
