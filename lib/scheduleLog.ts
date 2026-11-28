/**
 * NHẬT KÝ LỊCH LÀM (stores/{storeId}/schedule_logs) — mọi lần đăng ký / sửa / xếp lịch trên web và app đều ghi lại:
 * ai làm, lúc nào, từ đâu (web / app), loại thao tác, và TỪNG NGÀY của TỪNG NHÂN VIÊN đổi từ ca gì sang ca gì.
 * Bản Dart song song: appchamcong lib/features/schedule/repositories/schedule_log.dart (cùng cấu trúc bản ghi).
 *
 * Bản ghi: { atMs, at, weekStart, action, source, actorUid, actorName, actorRole, changes: ScheduleChange[], changeCount }
 *  action: 'register' (nhân viên tự đăng ký lịch của mình) | 'edit' (Chủ / Quản lý xếp, sửa lịch) | 'clear_all' (xóa toàn bộ lịch)
 */
import { db } from './firebase';
import { addDoc, collection, getDocs, orderBy, query, serverTimestamp, Timestamp, where } from 'firebase/firestore';
import type { DaySchedule, ShiftDefinition, Store } from './types';

export const SCHEDULE_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
export type ScheduleDay = (typeof SCHEDULE_DAYS)[number];
export const DAY_LABELS: Record<ScheduleDay, string> = {
  monday: 'Thứ 2', tuesday: 'Thứ 3', wednesday: 'Thứ 4', thursday: 'Thứ 5', friday: 'Thứ 6', saturday: 'Thứ 7', sunday: 'Chủ nhật',
};

export type ScheduleAction = 'register' | 'edit' | 'clear_all';
export const ACTION_LABELS: Record<ScheduleAction, string> = {
  register: 'Tự đăng ký lịch',
  edit: 'Xếp / sửa lịch',
  clear_all: 'Xóa toàn bộ lịch',
};

export interface ScheduleChange {
  userId: string;
  userName: string;
  day: ScheduleDay;
  before: string[];
  after: string[];
}

export interface ScheduleLog {
  id: string;
  atMs: number;
  weekStart: string;
  action: ScheduleAction;
  source: 'web' | 'app';
  actorUid: string;
  actorName: string;
  actorRole: string;
  changes: ScheduleChange[];
}

const norm = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String).filter((s) => s && s !== 'off') : typeof v === 'string' && v && v !== 'off' ? [v] : [];
const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\u0001') === [...b].sort().join('\u0001');

/**
 * So lịch trước / sau của các nhân viên trong [userIds] (mặc định: mọi người có trong trước hoặc sau) → các ngày bị đổi.
 * [nameOf]: tên nhân viên theo uid (lưu kèm để nhật ký đọc được cả khi nhân viên đã nghỉ).
 */
export function diffSchedules(
  before: Record<string, Partial<DaySchedule> | undefined> | undefined,
  after: Record<string, Partial<DaySchedule> | undefined> | undefined,
  nameOf: (uid: string) => string,
  userIds?: Iterable<string>,
): ScheduleChange[] {
  const b = before ?? {};
  const a = after ?? {};
  const ids = userIds ? Array.from(new Set(userIds)) : Array.from(new Set([...Object.keys(b), ...Object.keys(a)]));
  const out: ScheduleChange[] = [];
  for (const uid of ids) {
    for (const day of SCHEDULE_DAYS) {
      const x = norm(b[uid]?.[day]);
      const y = norm(a[uid]?.[day]);
      if (!same(x, y)) out.push({ userId: uid, userName: nameOf(uid) || uid, day, before: x, after: y });
    }
  }
  return out;
}

/** Tên ca để hiển thị: "mãCa|bộPhận" → "[BP] Ca sáng"; delivery / giaohang → Chở hàng / Giao hàng; rỗng → Nghỉ */
export function shiftEntriesLabel(entries: string[], store?: Pick<Store, 'customShifts' | 'departments'> | null, defaults: ShiftDefinition[] = []): string {
  if (!entries || entries.length === 0) return 'Nghỉ';
  const shifts = (store?.customShifts && store.customShifts.length > 0 ? store.customShifts : defaults) as ShiftDefinition[];
  return entries
    .map((e) => {
      if (e === 'delivery') return 'Chở hàng';
      if (e === 'giaohang') return 'Giao hàng';
      const [sid, deptId] = e.split('|');
      const s = shifts.find((x) => x.id === sid);
      const dept = store?.departments?.find((d) => d.id === deptId);
      const name = s ? s.name : sid;
      return dept ? `[${dept.shortName}] ${name}` : name;
    })
    .join(', ');
}

/** Ghi một bản nhật ký (không làm hỏng việc lưu lịch nếu lỗi). Không có thay đổi và không phải xóa toàn bộ → bỏ qua. */
export async function writeScheduleLog(
  storeId: string,
  entry: { weekStart: string; action: ScheduleAction; actorUid: string; actorName: string; actorRole: string; changes: ScheduleChange[] },
): Promise<void> {
  if (entry.changes.length === 0 && entry.action !== 'clear_all') return;
  try {
    await addDoc(collection(db, 'stores', storeId, 'schedule_logs'), {
      ...entry,
      changes: entry.changes.slice(0, 400), // giới hạn kích thước bản ghi
      changeCount: entry.changes.length,
      source: 'web',
      atMs: Date.now(),
      at: serverTimestamp(),
    });
  } catch (e) {
    console.warn('[scheduleLog] Không ghi được nhật ký lịch làm:', e);
  }
}

/** Nhật ký trong khoảng thời gian [fromMs, toMs] (mới nhất trước) */
export async function fetchScheduleLogs(storeId: string, fromMs: number, toMs: number): Promise<ScheduleLog[]> {
  const q = query(
    collection(db, 'stores', storeId, 'schedule_logs'),
    where('atMs', '>=', fromMs),
    where('atMs', '<=', toMs),
    orderBy('atMs', 'desc'),
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => {
    const v = d.data() as Record<string, unknown>;
    return {
      id: d.id,
      atMs: Number(v.atMs) || 0,
      weekStart: String(v.weekStart ?? ''),
      action: (v.action as ScheduleAction) || 'edit',
      source: v.source === 'app' ? 'app' : 'web',
      actorUid: String(v.actorUid ?? ''),
      actorName: String(v.actorName ?? ''),
      actorRole: String(v.actorRole ?? ''),
      changes: Array.isArray(v.changes) ? (v.changes as ScheduleChange[]) : [],
    };
  });
}

/** Ghi nhận CŨ (trước khi có nhật ký): thông báo "đăng ký / cập nhật lịch" — chỉ biết ai / tuần nào, không có chi tiết ca */
export interface LegacyScheduleEvent {
  id: string;
  atMs: number;
  title: string;
  body: string;
  weekStart: string;
  /** Người thao tác: người tạo thông báo luôn tự đánh dấu đã đọc → phần tử đầu của readBy */
  actorUid: string;
  /** Nhân viên được đăng ký / cập nhật lịch (nếu thông báo có ghi) */
  targetUid: string;
}

export async function fetchLegacyScheduleEvents(storeId: string, fromMs: number, toMs: number): Promise<LegacyScheduleEvent[]> {
  const snap = await getDocs(query(collection(db, 'stores', storeId, 'notifications'), where('type', '==', 'schedule_changed')));
  const out: LegacyScheduleEvent[] = [];
  snap.forEach((d) => {
    const v = d.data() as Record<string, unknown>;
    const t = v.createdAt instanceof Timestamp ? v.createdAt.toMillis() : Number(v.createdAt) || 0;
    if (t < fromMs || t > toMs) return;
    const extra = (v.routeExtra ?? {}) as Record<string, unknown>;
    const readBy = Array.isArray(v.readBy) ? (v.readBy as unknown[]) : [];
    out.push({
      id: d.id,
      atMs: t,
      title: String(v.title ?? ''),
      body: String(v.body ?? ''),
      weekStart: String(extra.weekStart ?? ''),
      actorUid: readBy.length ? String(readBy[0]) : '',
      targetUid: String(extra.userId ?? v.targetUserId ?? ''),
    });
  });
  return out.sort((a, b) => b.atMs - a.atMs);
}
