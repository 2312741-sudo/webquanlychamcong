'use client';
/**
 * LỊCH SỬ THAO TÁC LỊCH LÀM (Chủ / Quản lý): mọi lần nhân viên tự đăng ký, Chủ / Quản lý xếp / sửa lịch, xóa toàn bộ lịch
 * — từng ngày của từng nhân viên đổi từ ca gì sang ca gì, ai làm, lúc nào, từ web hay app. Lọc + xuất Excel.
 * Dữ liệu: stores/{id}/schedule_logs (lib/scheduleLog.ts). Thao tác trước khi có nhật ký: lấy từ thông báo
 * "đăng ký / cập nhật lịch" (chỉ biết ai, tuần nào — không có chi tiết ca).
 */
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../layout';
import { getRoleLabel, normalizeRole } from '@/lib/types';
import {
  ACTION_LABELS, DAY_LABELS, fetchLegacyScheduleEvents, fetchScheduleLogs, shiftEntriesLabel,
  type LegacyScheduleEvent, type ScheduleLog,
} from '@/lib/scheduleLog';
import { sanitize } from '@/lib/exportExcel';

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmt = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const weekLabel = (w: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(w);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : w;
};

interface Row {
  at: number;
  actor: string;
  role: string;
  source: string;
  action: string;
  week: string;
  employee: string;
  employeeId: string;
  actorId: string;
  day: string;
  before: string;
  after: string;
}

export default function ScheduleHistoryPage() {
  const { storeId, store, role, members } = useApp();
  const norm = normalizeRole(role);
  const allowed = norm === 'owner' || norm === 'manager1' || norm === 'manager2';

  const today = new Date();
  const [from, setFrom] = useState(ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 30)));
  const [to, setTo] = useState(ymd(today));
  const [logs, setLogs] = useState<ScheduleLog[]>([]);
  const [legacy, setLegacy] = useState<LegacyScheduleEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [employee, setEmployee] = useState('ALL');
  const [actor, setActor] = useState('ALL');
  const [action, setAction] = useState('ALL');
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    if (!storeId || !allowed) return;
    setLoading(true);
    setError('');
    const fromMs = new Date(`${from}T00:00:00`).getTime();
    const toMs = new Date(`${to}T23:59:59.999`).getTime();
    try {
      // Nhật ký chi tiết cần luật Firestore mới (schedule_logs); chưa deploy → vẫn hiện ghi nhận cũ từ thông báo
      const [l, old] = await Promise.all([
        fetchScheduleLogs(storeId, fromMs, toMs).catch((e) => {
          setError(`Chưa đọc được nhật ký chi tiết (${e instanceof Error ? e.message : String(e)}) — cần deploy luật Firestore mới. Ghi nhận cũ bên dưới vẫn xem / xuất được.`);
          return [] as ScheduleLog[];
        }),
        fetchLegacyScheduleEvents(storeId, fromMs, toMs).catch(() => [] as LegacyScheduleEvent[]),
      ]);
      setLogs(l);
      // Thông báo cũ chỉ hiện cho khoảng thời gian TRƯỚC bản nhật ký đầu tiên (tránh trùng)
      const firstLog = l.length ? Math.min(...l.map((x) => x.atMs)) : Infinity;
      setLegacy(old.filter((e) => e.atMs < firstLog));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [storeId, allowed, from, to]);

  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => {
      if (alive) void load();
    });
    return () => {
      alive = false;
    };
  }, [load]);

  const nameOf = useCallback((uid: string, fallback: string) => members.find((m) => m.userId === uid)?.name || fallback || uid, [members]);

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    for (const l of logs) {
      const base = {
        at: l.atMs,
        actor: nameOf(l.actorUid, l.actorName),
        actorId: l.actorUid,
        role: l.actorRole ? getRoleLabel(l.actorRole) : '',
        source: l.source === 'app' ? 'App' : 'Web',
        action: ACTION_LABELS[l.action] || l.action,
        week: l.action === 'clear_all' ? l.weekStart : weekLabel(l.weekStart),
      };
      if (l.changes.length === 0) {
        out.push({ ...base, employee: 'Tất cả nhân viên', employeeId: '', day: '—', before: '—', after: '—' });
        continue;
      }
      for (const c of l.changes) {
        out.push({
          ...base,
          employee: nameOf(c.userId, c.userName),
          employeeId: c.userId,
          day: DAY_LABELS[c.day] || c.day,
          before: shiftEntriesLabel(c.before, store),
          after: shiftEntriesLabel(c.after, store),
        });
      }
    }
    return out;
  }, [logs, nameOf, store]);

  const employees = useMemo(() => Array.from(new Map(rows.filter((r) => r.employeeId).map((r) => [r.employeeId, r.employee])).entries()).sort((a, b) => a[1].localeCompare(b[1], 'vi')), [rows]);
  const actors = useMemo(() => Array.from(new Map(rows.map((r) => [r.actorId, r.actor])).entries()).sort((a, b) => a[1].localeCompare(b[1], 'vi')), [rows]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (employee === 'ALL' || r.employeeId === employee) &&
        (actor === 'ALL' || r.actorId === actor) &&
        (action === 'ALL' || r.action === action) &&
        (!q || [r.employee, r.actor, r.before, r.after, r.week, r.day].some((x) => x.toLowerCase().includes(q))),
    );
  }, [rows, employee, actor, action, search]);

  const exportExcel = async () => {
    const [excelModule, fileSaverModule] = await Promise.all([import('exceljs'), import('file-saver')]);
    const ExcelJS = ((excelModule as unknown as { default?: typeof import('exceljs') }).default || excelModule) as typeof import('exceljs');
    const saveAs = ((fileSaverModule as unknown as { saveAs?: (b: Blob, n: string) => void }).saveAs ||
      (fileSaverModule as unknown as { default: (b: Blob, n: string) => void }).default) as (b: Blob, n: string) => void;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Lịch sử lịch làm');
    ws.addRow([`LỊCH SỬ THAO TÁC LỊCH LÀM — ${store?.name || ''}`]).font = { bold: true, size: 14 };
    ws.addRow([`Từ ${weekLabel(from)} đến ${weekLabel(to)} • ${shown.length} dòng`]);
    ws.addRow([]);
    const header = ws.addRow(['Thời gian', 'Người thao tác', 'Vai trò', 'Từ', 'Loại thao tác', 'Tuần (thứ 2)', 'Nhân viên', 'Ngày', 'Lịch trước', 'Lịch sau']);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7B2A33' } }));
    for (const r of shown) ws.addRow([fmt(r.at), r.actor, r.role, r.source, r.action, r.week, r.employee, r.day, r.before, r.after]);
    [18, 22, 12, 7, 18, 13, 22, 10, 30, 30].forEach((w, i) => (ws.getColumn(i + 1).width = w));
    ws.views = [{ state: 'frozen', ySplit: 4 }];
    if (legacy.length > 0) {
      const ws2 = wb.addWorksheet('Ghi nhận cũ');
      ws2.addRow(['Thao tác trước khi có nhật ký chi tiết (lấy từ thông báo — không có chi tiết ca)']).font = { bold: true };
      ws2.addRow([]);
      const h2 = ws2.addRow(['Thời gian', 'Người thao tác', 'Nhân viên', 'Tuần (thứ 2)', 'Nội dung']);
      h2.font = { bold: true };
      for (const e of legacy) ws2.addRow([fmt(e.atMs), e.actorUid ? nameOf(e.actorUid, '') : '', e.targetUid ? nameOf(e.targetUid, '') : '', weekLabel(e.weekStart), `${e.title}: ${e.body}`]);
      [18, 22, 22, 13, 80].forEach((w, i) => (ws2.getColumn(i + 1).width = w));
    }
    const buf = await wb.xlsx.writeBuffer();
    saveAs(new Blob([buf]), `LichSu_LichLam_${sanitize(store?.name || 'CuaHang')}_${from}_${to}.xlsx`);
  };

  if (!storeId) return null;
  if (!allowed) return <div className="card" style={{ padding: 24 }}>Chỉ Chủ và Quản lý xem được lịch sử lịch làm.</div>;

  const sel = { width: 'auto', minWidth: 150 } as const;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 800 }}>Lịch sử thao tác lịch làm</h2>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              Nhân viên tự đăng ký, Chủ / Quản lý xếp — sửa lịch (web và app): từng ngày đổi từ ca gì sang ca gì.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Link href="/dashboard/schedule" className="btn btn-secondary btn-sm">← Lịch làm</Link>
            <button className="btn btn-primary btn-sm" style={{ background: 'var(--success)' }} onClick={exportExcel} disabled={shown.length === 0 && legacy.length === 0}>
              Xuất Excel
            </button>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="date" className="input" style={{ width: 'auto' }} value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          <span style={{ fontSize: 13 }}>đến</span>
          <input type="date" className="input" style={{ width: 'auto' }} value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          <select className="input" style={sel} value={employee} onChange={(e) => setEmployee(e.target.value)}>
            <option value="ALL">Tất cả nhân viên</option>
            {employees.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
          <select className="input" style={sel} value={actor} onChange={(e) => setActor(e.target.value)}>
            <option value="ALL">Mọi người thao tác</option>
            {actors.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
          <select className="input" style={sel} value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="ALL">Mọi loại thao tác</option>
            {Object.values(ACTION_LABELS).map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          <input className="input" style={{ width: 'auto', minWidth: 180 }} placeholder="Tìm tên, ca…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <button className="btn btn-ghost btn-sm" onClick={() => { setFrom('2020-01-01'); setTo(ymd(new Date())); }} disabled={loading}>
            Toàn bộ thời gian
          </button>
          <button className="btn btn-ghost btn-sm" onClick={load} disabled={loading}>{loading ? 'Đang tải…' : 'Tải lại'}</button>
        </div>
        {error && <p style={{ fontSize: 13, color: 'var(--danger)' }}>{error}</p>}
      </div>

      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="table" style={{ width: '100%', fontSize: 13 }}>
          <thead>
            <tr>
              <th>Thời gian</th><th>Người thao tác</th><th>Từ</th><th>Loại</th><th>Tuần</th><th>Nhân viên</th><th>Ngày</th><th>Lịch trước</th><th>Lịch sau</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr><td colSpan={9} style={{ textAlign: 'center', padding: 24, color: 'var(--text-secondary)' }}>{loading ? 'Đang tải…' : 'Không có thao tác nào trong khoảng thời gian này.'}</td></tr>
            ) : (
              shown.map((r, i) => (
                <tr key={i}>
                  <td style={{ whiteSpace: 'nowrap' }}>{fmt(r.at)}</td>
                  <td>{r.actor}{r.role ? <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{r.role}</div> : null}</td>
                  <td>{r.source}</td>
                  <td>{r.action}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{r.week}</td>
                  <td>{r.employee}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{r.day}</td>
                  <td style={{ color: 'var(--danger, #c0392b)' }}>{r.before}</td>
                  <td style={{ color: 'var(--success, #1a7f5a)', fontWeight: 600 }}>{r.after}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {legacy.length > 0 && (
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ fontSize: 15, fontWeight: 700 }}>Ghi nhận cũ (trước khi có nhật ký chi tiết)</h3>
          <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '4px 0 8px' }}>
            Lấy từ thông báo đăng ký / cập nhật lịch (không cần deploy luật): biết ai thao tác, lúc nào, tuần nào — không có
            chi tiết từng ca vì trước đây hệ thống không lưu.
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table className="table" style={{ width: '100%', fontSize: 13 }}>
              <thead><tr><th>Thời gian</th><th>Người thao tác</th><th>Nhân viên</th><th>Tuần</th><th>Nội dung</th></tr></thead>
              <tbody>
                {legacy.map((e) => (
                  <tr key={e.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmt(e.atMs)}</td>
                    <td>{e.actorUid ? nameOf(e.actorUid, '') : '—'}</td>
                    <td>{e.targetUid ? nameOf(e.targetUid, '') : 'Cả cửa hàng'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{weekLabel(e.weekStart)}</td>
                    <td>{e.title}: {e.body}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
