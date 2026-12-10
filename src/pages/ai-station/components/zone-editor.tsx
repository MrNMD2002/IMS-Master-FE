import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Input, Modal, Select, Tooltip } from "antd";
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { AiCommand, AiStation, CameraZone, LineCross, StationCamera, ZoneKind } from "#/vigil";
import aiStationService from "@/api/services/aiStationService";
import EmptyState from "@/components/cmc/empty-state";
import { Icon } from "@/components/icon";
import { Button } from "@/ui/button";
import { useEventImage } from "../../ai-event/components/event-image";

type Pt = { x: number; y: number };

/** Cùng bảng màu với trình vẽ của Vigil — vùng thứ i có cùng màu ở hai nơi. */
export const ZONE_COLORS = ["#4ADE80", "#38BDF8", "#FBBF24", "#F472B6", "#A78BFA", "#FB923C"];
/** Bề rộng hệ toạ độ vẽ (SVG viewBox); chiều cao theo tỉ lệ khung hình. */
const VW = 1000;
const KIND_ICON: Record<ZoneKind, string> = {
	area: "mdi:vector-polygon",
	stop_line: "mdi:minus",
	direction: "mdi:arrow-top-right",
	traffic_light: "mdi:traffic-light",
};
const KINDS: ZoneKind[] = ["area", "stop_line", "direction", "traffic_light"];

export const kindOf = (z: CameraZone): ZoneKind => z.kind ?? "area";
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;
export const isLine = (k: ZoneKind) => k === "stop_line" || k === "direction";
/** Số điểm cần bấm: vùng ≥ 3; vạch / mũi tên / khung đèn (2 góc chéo) là 2. */
const pointsNeeded = (k: ZoneKind) => (k === "area" ? 3 : 2);

function rectFrom(a: Pt, b: Pt): Pt[] {
	const [x1, x2] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
	const [y1, y2] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
	return [
		{ x: x1, y: y1 },
		{ x: x2, y: y1 },
		{ x: x2, y: y2 },
		{ x: x1, y: y2 },
	];
}

function polyPath(pts: Pt[], h: number, closed: boolean) {
	if (pts.length === 0) return "";
	const d = pts.map((p, i) => `${i ? "L" : "M"} ${(p.x * VW).toFixed(1)} ${(p.y * h).toFixed(1)}`).join(" ");
	return closed && pts.length > 2 ? `${d} Z` : d;
}

/** Đường vẽ theo loại vùng — mũi tên có đầu mũi; vạch dừng một chiều có mũi tên chỉ chiều bị tính. */
export function zonePath(z: CameraZone, h: number) {
	const k = kindOf(z);
	const [a, b] = z.polygon;
	if (k === "direction" && a && b) {
		const [ax, ay, bx, by] = [a.x * VW, a.y * h, b.x * VW, b.y * h];
		const ang = Math.atan2(by - ay, bx - ax);
		const wing = (d: number) =>
			`${(bx - 22 * Math.cos(ang + d)).toFixed(1)} ${(by - 22 * Math.sin(ang + d)).toFixed(1)}`;
		return `M ${ax} ${ay} L ${bx} ${by} M ${wing(0.45)} L ${bx} ${by} L ${wing(-0.45)}`;
	}
	if (k === "stop_line" && a && b && z.cross && z.cross !== "both") {
		const [ax, ay, bx, by] = [a.x * VW, a.y * h, b.x * VW, b.y * h];
		const len = Math.max(1, Math.hypot(bx - ax, by - ay));
		// Pháp tuyến về bên phải người nhìn từ điểm đầu tới điểm cuối vạch (giống Vigil).
		const side = z.cross === "to_right" ? 1 : -1;
		const [nx, ny] = [(-(by - ay) / len) * side, ((bx - ax) / len) * side];
		const [mx, my] = [(ax + bx) / 2, (ay + by) / 2];
		const [tx, ty] = [mx + nx * 34, my + ny * 34];
		const ang = Math.atan2(ny, nx);
		const wing = (d: number) =>
			`${(tx - 16 * Math.cos(ang + d)).toFixed(1)} ${(ty - 16 * Math.sin(ang + d)).toFixed(1)}`;
		return `${polyPath(z.polygon, h, false)} M ${mx - nx * 22} ${my - ny * 22} L ${tx} ${ty} M ${wing(0.5)} L ${tx} ${ty} L ${wing(-0.5)}`;
	}
	return polyPath(z.polygon, h, !isLine(k));
}

function nextCross(c: LineCross | undefined): LineCross {
	if (!c || c === "both") return "to_left";
	return c === "to_left" ? "to_right" : "both";
}

type Drag = { zone: number; vertex: number | null; start: Pt; orig: Pt[] };

/**
 * Trình vẽ / sửa vùng của một camera, làm được như trình vẽ trên Vigil: vẽ vùng giám sát, vạch dừng,
 * mũi tên hướng đi, khung đèn; bấm "Sửa" rồi kéo đỉnh hoặc kéo cả hình. Lưu = lệnh `camera_zones`
 * (thay cả danh sách); trường lạ trạm gửi được giữ nguyên.
 */
export function ZoneEditorModal({
	station,
	camera,
	open,
	onClose,
}: {
	station: AiStation;
	camera: StationCamera;
	open: boolean;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const { modal } = App.useApp();
	const qc = useQueryClient();
	const settings = useQuery({
		queryKey: ["ai-station", "settings", station.id],
		queryFn: () => aiStationService.getSettings(station.id),
		enabled: open,
		staleTime: 0,
	});
	const remote = settings.data?.cameras.find((c) => c.id === camera.id);

	const [zones, setZones] = useState<CameraZone[]>([]);
	const [dirty, setDirty] = useState(false);
	const [drawing, setDrawing] = useState<{ kind: ZoneKind; points: Pt[] } | null>(null);
	const [editing, setEditing] = useState<number | null>(null);
	const [hover, setHover] = useState<Pt | null>(null);
	const drag = useRef<Drag | null>(null);
	const svg = useRef<SVGSVGElement>(null);

	// Nạp vùng của trạm mỗi lần mở (không đè lên thay đổi chưa lưu).
	useEffect(() => {
		if (!open) {
			setDirty(false);
			setDrawing(null);
			setEditing(null);
			return;
		}
		if (remote && !dirty) setZones(structuredClone(remote.zones ?? []));
	}, [open, remote, dirty]);

	// Ảnh nền: chụp một khung mới từ camera.
	const [shot, setShot] = useState<AiCommand | null>(null);
	const snap = useMutation({
		mutationFn: () => aiStationService.sendCommand(station.id, { cmd: "snapshot", camera_id: camera.id }),
		onSuccess: (c) => {
			if (c.status === "ok" && c.image_url) setShot(c);
			else toast.error(t("aiStation.zone.noSnapshot", { error: c.error ?? "" }));
		},
		onError: () => toast.error(t("aiStation.zone.noSnapshot", { error: "" })),
	});
	const { mutate: takeSnap } = snap;
	useEffect(() => {
		if (open && camera.enabled) takeSnap();
		if (!open) setShot(null);
	}, [open, camera.enabled, takeSnap]);
	const img = useEventImage(shot?.image_url ?? null);
	const res = shot?.result as { width?: number; height?: number } | undefined;
	const aspect = res?.width && res?.height ? res.height / res.width : 9 / 16;
	const VH = VW * aspect;

	const change = (fn: (zs: CameraZone[]) => CameraZone[]) => {
		setZones((zs) => fn(structuredClone(zs)));
		setDirty(true);
	};

	const toPoint = useCallback((e: { clientX: number; clientY: number }): Pt => {
		const r = svg.current?.getBoundingClientRect();
		if (!r || r.width === 0) return { x: 0, y: 0 };
		return { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height) };
	}, []);

	const finish = useCallback(
		(d: { kind: ZoneKind; points: Pt[] }) => {
			if (d.points.length < pointsNeeded(d.kind)) return;
			let polygon = d.points.map((p) => ({ x: round4(p.x), y: round4(p.y) }));
			if (d.kind === "traffic_light") polygon = rectFrom(polygon[0], polygon[1]);
			else if (isLine(d.kind)) polygon = polygon.slice(0, 2);
			setZones((zs) => {
				const id = zs.reduce((m, z) => Math.max(m, z.id), 0) + 1;
				const n = zs.filter((z) => kindOf(z) === d.kind).length + 1;
				const z: CameraZone = { id, name: `${t(`aiStation.zone.kind.${d.kind}`)} ${n}`, polygon };
				if (d.kind !== "area") z.kind = d.kind;
				return [...zs, z];
			});
			setDirty(true);
			setDrawing(null);
		},
		[t],
	);

	// Phím tắt khi đang vẽ: Enter xong, Backspace bỏ điểm cuối, Esc huỷ.
	useEffect(() => {
		if (!drawing) return;
		const onKey = (e: KeyboardEvent) => {
			if ((e.target as HTMLElement | null)?.tagName === "INPUT") return;
			if (e.key === "Escape") {
				e.stopPropagation();
				setDrawing(null);
			} else if (e.key === "Backspace") setDrawing((d) => d && { ...d, points: d.points.slice(0, -1) });
			else if (e.key === "Enter") finish(drawing);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [drawing, finish]);

	const onCanvasClick = (e: React.MouseEvent) => {
		if (!drawing || e.detail > 1) return;
		const p = toPoint(e);
		const points = [...drawing.points, p];
		const next = { ...drawing, points };
		if (drawing.kind !== "area" && points.length >= 2) finish(next);
		else setDrawing(next);
	};

	const startDrag = (e: ReactPointerEvent, zone: number, vertex: number | null) => {
		if (editing !== zone || drawing) return;
		e.stopPropagation();
		e.preventDefault();
		svg.current?.setPointerCapture(e.pointerId);
		drag.current = { zone, vertex, start: toPoint(e), orig: zones[zone].polygon.map((p) => ({ ...p })) };
	};
	const onMove = (e: ReactPointerEvent) => {
		if (drawing) setHover(toPoint(e));
		const d = drag.current;
		if (!d) return;
		const p = toPoint(e);
		const z = zones[d.zone];
		let polygon: Pt[];
		if (d.vertex === null) {
			// Kéo cả hình: dời mọi đỉnh, không cho trượt ra ngoài khung.
			const xs = d.orig.map((q) => q.x);
			const ys = d.orig.map((q) => q.y);
			const dx = Math.min(Math.max(p.x - d.start.x, -Math.min(...xs)), 1 - Math.max(...xs));
			const dy = Math.min(Math.max(p.y - d.start.y, -Math.min(...ys)), 1 - Math.max(...ys));
			polygon = d.orig.map((q) => ({ x: round4(q.x + dx), y: round4(q.y + dy) }));
		} else if (kindOf(z) === "traffic_light" && d.orig.length === 4) {
			// Khung đèn giữ hình chữ nhật: góc đối diện đứng yên.
			polygon = rectFrom(d.orig[(d.vertex + 2) % 4], { x: round4(p.x), y: round4(p.y) });
		} else {
			polygon = d.orig.map((q, i) => (i === d.vertex ? { x: round4(p.x), y: round4(p.y) } : q));
		}
		setZones((zs) => zs.map((q, i) => (i === d.zone ? { ...q, polygon } : q)));
		setDirty(true);
	};
	const endDrag = (e: ReactPointerEvent) => {
		if (!drag.current) return;
		svg.current?.releasePointerCapture(e.pointerId);
		const d = drag.current;
		drag.current = null;
		// Khung đèn kéo qua góc đối diện: đỉnh 0 luôn là góc trên-trái.
		const z = zones[d.zone];
		if (kindOf(z) === "traffic_light" && z.polygon.length === 4) {
			const polygon = rectFrom(z.polygon[0], z.polygon[2]);
			setZones((zs) => zs.map((q, i) => (i === d.zone ? { ...q, polygon } : q)));
		}
	};

	/** Xoá một đỉnh của vùng (nhấp đúp vào đỉnh khi đang sửa) — vùng cần ít nhất 3 đỉnh. */
	const dropVertex = (zone: number, vertex: number) => {
		const z = zones[zone];
		if (kindOf(z) !== "area" || z.polygon.length <= 3) return;
		change((zs) => {
			zs[zone].polygon.splice(vertex, 1);
			return zs;
		});
	};
	/** Thêm đỉnh giữa hai đỉnh kề (nhấp vào chấm giữa cạnh khi đang sửa vùng). */
	const addVertex = (zone: number, after: number) => {
		change((zs) => {
			const p = zs[zone].polygon;
			const a = p[after];
			const b = p[(after + 1) % p.length];
			p.splice(after + 1, 0, { x: round4((a.x + b.x) / 2), y: round4((a.y + b.y) / 2) });
			return zs;
		});
	};

	const lights = zones.filter((z) => kindOf(z) === "traffic_light");
	const warning = useMemo(() => {
		const stops = zones.filter((z) => kindOf(z) === "stop_line");
		if (stops.length === 0) return null;
		if (lights.length === 0) return t("aiStation.zone.warnNoLight");
		if (lights.length > 1 && stops.some((z) => z.light_id == null)) return t("aiStation.zone.warnPickLight");
		return null;
	}, [zones, lights.length, t]);

	const save = useMutation({
		mutationFn: () =>
			aiStationService.sendCommand(station.id, { cmd: "camera_zones", camera_id: camera.id, args: { zones } }),
		onSuccess: (c) => {
			const what = t("aiStation.command.name.camera_zones");
			if (c.status === "ok") {
				toast.success(t("aiStation.command.done", { what, camera: camera.name }));
				setDirty(false);
				onClose();
				// Trạm gửi lại `settings` sau khi lưu — tải lại vài nhịp.
				for (const ms of [0, 1500, 4000])
					setTimeout(() => qc.invalidateQueries({ queryKey: ["ai-station", "settings", station.id] }), ms);
			} else if (c.status === "timeout") {
				toast.warning(t("aiStation.command.timeout", { what, camera: camera.name }));
			} else {
				toast.error(t("aiStation.command.failed", { what, error: c.error ?? "" }));
			}
			qc.invalidateQueries({ queryKey: ["ai-station", "commands", station.id] });
		},
		onError: (e: Error) =>
			toast.error(t("aiStation.command.failed", { what: t("aiStation.command.name.camera_zones"), error: e.message })),
	});

	const close = () => {
		if (!dirty) return onClose();
		modal.confirm({
			title: t("aiStation.zone.discardTitle"),
			content: t("aiStation.zone.discardDesc"),
			okText: t("aiStation.zone.discard"),
			okButtonProps: { danger: true },
			onOk: () => {
				setDirty(false);
				onClose();
			},
		});
	};

	const draft = drawing ? [...drawing.points, ...(hover && drawing.points.length ? [hover] : [])] : [];
	const draftRect = drawing?.kind === "traffic_light" && draft.length === 2 ? rectFrom(draft[0], draft[1]) : null;

	return (
		<Modal
			open={open}
			onCancel={close}
			width={1180}
			maskClosable={false}
			keyboard={!drawing}
			destroyOnHidden
			title={
				<span className="flex items-center gap-2">
					<Icon icon="mdi:vector-polygon" size={22} className="text-primary" />
					{t("aiStation.zone.title", { camera: camera.name })}
				</span>
			}
			footer={
				<div className="flex items-center justify-end gap-2">
					{dirty && <span className="mr-auto text-xs text-warning">{t("aiStation.zone.unsaved")}</span>}
					<Button variant="outline" onClick={close}>
						{t("common.cancelText")}
					</Button>
					<Button disabled={!dirty || !!drawing || save.isPending || !remote} onClick={() => save.mutate()}>
						{save.isPending && <Icon icon="svg-spinners:180-ring" size={16} />}
						{t("aiStation.zone.save")}
					</Button>
				</div>
			}
		>
			{settings.isError || (settings.isSuccess && !remote) ? (
				<EmptyState text={t("aiStation.zone.noSettings")} />
			) : (
				<div className="flex flex-col gap-4 pt-2 lg:flex-row">
					{/* Khung vẽ: ảnh chụp camera + lớp SVG cùng toạ độ chuẩn hoá. */}
					<div className="min-w-0 flex-1">
						<div
							className="relative w-full overflow-hidden rounded-md bg-black select-none"
							style={{ aspectRatio: `${1 / aspect}` }}
						>
							{img.url && <img src={img.url} alt="" className="absolute inset-0 h-full w-full" draggable={false} />}
							{(snap.isPending || img.loading) && (
								<div className="absolute inset-0 flex items-center justify-center text-sm text-white/70">
									<Icon icon="svg-spinners:180-ring" size={20} className="mr-2" />
									{t("aiStation.zone.snapping")}
								</div>
							)}
							{!camera.enabled && !img.url && (
								<div className="absolute inset-0 flex items-center justify-center text-sm text-white/70">
									{t("aiStation.live.cameraOff")}
								</div>
							)}
							<svg
								ref={svg}
								viewBox={`0 0 ${VW} ${VH}`}
								preserveAspectRatio="none"
								className={`absolute inset-0 h-full w-full ${drawing ? "cursor-crosshair" : ""}`}
								onClick={onCanvasClick}
								onDoubleClick={() => drawing?.kind === "area" && finish(drawing)}
								onPointerMove={onMove}
								onPointerUp={endDrag}
								onPointerCancel={endDrag}
								onPointerLeave={() => setHover(null)}
							>
								<title>{t("aiStation.zone.title", { camera: camera.name })}</title>
								{zones.map((z, i) => {
									const color = ZONE_COLORS[i % ZONE_COLORS.length];
									const k = kindOf(z);
									const active = editing === i;
									return (
										<g key={z.id} opacity={editing !== null && !active ? 0.45 : 1}>
											<path
												d={zonePath(z, VH)}
												fill={isLine(k) ? "none" : `${color}33`}
												stroke={color}
												strokeWidth={k === "stop_line" ? 4 : 2.5}
												strokeLinecap="round"
												strokeLinejoin="round"
												vectorEffect="non-scaling-stroke"
												className={active ? "cursor-move" : undefined}
												onPointerDown={(e) => startDrag(e, i, null)}
											/>
											{/* Vạch/mũi tên mảnh: thêm nét trong suốt dày để dễ bấm kéo. */}
											{active && isLine(k) && (
												<path
													d={polyPath(z.polygon, VH, false)}
													stroke="transparent"
													strokeWidth={18}
													vectorEffect="non-scaling-stroke"
													className="cursor-move"
													onPointerDown={(e) => startDrag(e, i, null)}
												/>
											)}
										</g>
									);
								})}
								{drawing && draft.length > 0 && (
									<g pointerEvents="none">
										<path
											d={draftRect ? polyPath(draftRect, VH, true) : polyPath(draft, VH, drawing.kind === "area")}
											fill={drawing.kind === "area" || draftRect ? "#ffffff22" : "none"}
											stroke="#fff"
											strokeDasharray="6 4"
											strokeWidth={2}
											vectorEffect="non-scaling-stroke"
										/>
										{drawing.points.map((p, j) => (
											<circle
												key={j}
												cx={p.x * VW}
												cy={p.y * VH}
												r={5}
												fill={j === 0 ? "#facc15" : "#fff"}
												stroke="#000"
												strokeWidth={1}
											/>
										))}
									</g>
								)}
							</svg>
							{/* Tay nắm đỉnh: HTML để giữ cỡ cố định khi khung co giãn. */}
							{editing !== null && zones[editing] && !drawing && (
								<div className="pointer-events-none absolute inset-0">
									{kindOf(zones[editing]) === "area" &&
										zones[editing].polygon.map((a, j, p) => {
											const b = p[(j + 1) % p.length];
											return (
												<button
													type="button"
													key={`m${j}`}
													title={t("aiStation.zone.addVertex")}
													className="pointer-events-auto absolute size-3 -translate-x-1/2 -translate-y-1/2 cursor-copy rounded-full border border-black/60 bg-white/60 hover:bg-white"
													style={{ left: `${((a.x + b.x) / 2) * 100}%`, top: `${((a.y + b.y) / 2) * 100}%` }}
													onClick={() => addVertex(editing, j)}
												/>
											);
										})}
									{zones[editing].polygon.map((p, j) => (
										<button
											type="button"
											key={j}
											title={kindOf(zones[editing]) === "area" ? t("aiStation.zone.vertexHint") : undefined}
											className="pointer-events-auto absolute size-4 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none rounded-sm border-2 border-black bg-white shadow active:cursor-grabbing"
											style={{
												left: `${p.x * 100}%`,
												top: `${p.y * 100}%`,
												borderColor: ZONE_COLORS[editing % ZONE_COLORS.length],
											}}
											onPointerDown={(e) => startDrag(e, editing, j)}
											onPointerMove={onMove}
											onPointerUp={endDrag}
											onDoubleClick={() => dropVertex(editing, j)}
										/>
									))}
								</div>
							)}
						</div>
						<div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
							<span>
								{drawing
									? t(`aiStation.zone.hint.${drawing.kind}`)
									: editing !== null
										? t("aiStation.zone.editHint")
										: t("aiStation.zone.idleHint")}
							</span>
							<Button variant="ghost" size="sm" disabled={snap.isPending || !camera.enabled} onClick={() => takeSnap()}>
								<Icon icon="solar:camera-linear" size={16} />
								{t("aiStation.zone.resnap")}
							</Button>
						</div>
					</div>

					{/* Cột phải: công cụ + danh sách vùng. */}
					<div className="flex w-full shrink-0 flex-col gap-3 lg:w-[340px]">
						{drawing ? (
							<div className="flex flex-col gap-2 rounded-md border border-dashed p-3">
								<span className="text-sm font-medium">
									{t("aiStation.zone.drawing", { kind: t(`aiStation.zone.kind.${drawing.kind}`) })}
								</span>
								<div className="flex flex-wrap gap-2">
									{drawing.kind === "area" && (
										<Button size="sm" disabled={drawing.points.length < 3} onClick={() => finish(drawing)}>
											<Icon icon="solar:check-circle-bold" size={16} />
											{t("aiStation.zone.done")}
										</Button>
									)}
									<Button
										size="sm"
										variant="outline"
										disabled={drawing.points.length === 0}
										onClick={() => setDrawing({ ...drawing, points: drawing.points.slice(0, -1) })}
									>
										<Icon icon="solar:undo-left-linear" size={16} />
										{t("aiStation.zone.undo")}
									</Button>
									<Button size="sm" variant="ghost" onClick={() => setDrawing(null)}>
										{t("aiStation.zone.cancelDraw")}
									</Button>
								</div>
							</div>
						) : (
							<div className="grid grid-cols-2 gap-2">
								{KINDS.map((k) => (
									<Button
										key={k}
										size="sm"
										variant={k === "area" ? "default" : "outline"}
										disabled={!remote}
										onClick={() => {
											setEditing(null);
											setDrawing({ kind: k, points: [] });
										}}
									>
										<Icon icon={KIND_ICON[k]} size={16} />
										{t(`aiStation.zone.new.${k}`)}
									</Button>
								))}
							</div>
						)}
						<p className="text-xs text-text-secondary">{t("aiStation.zone.areaNote")}</p>
						{warning && !drawing && <p className="text-xs text-warning">{warning}</p>}

						<div className="flex max-h-[52vh] flex-col gap-2 overflow-y-auto pr-1">
							{settings.isLoading && <div className="h-24 animate-pulse rounded-md bg-muted" />}
							{settings.isSuccess && zones.length === 0 && (
								<p className="py-4 text-center text-sm text-text-secondary">{t("aiStation.zone.empty")}</p>
							)}
							{zones.map((z, i) => {
								const k = kindOf(z);
								const active = editing === i;
								return (
									<div
										key={z.id}
										className={`flex flex-col gap-2 rounded-md border p-2 ${active ? "border-primary bg-primary/5" : ""}`}
									>
										<div className="flex items-center gap-2">
											<span
												className="size-3 shrink-0 rounded-full"
												style={{ background: ZONE_COLORS[i % ZONE_COLORS.length] }}
											/>
											{k !== "area" && (
												<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px]">
													{t(`aiStation.zone.kind.${k}`)}
												</span>
											)}
											<Input
												size="small"
												value={z.name}
												maxLength={80}
												onChange={(e) =>
													change((zs) => {
														zs[i].name = e.target.value;
														return zs;
													})
												}
											/>
											<Tooltip title={active ? t("aiStation.zone.editDone") : t("aiStation.zone.edit")}>
												<Button
													variant={active ? "default" : "ghost"}
													size="icon"
													className="size-7 shrink-0"
													disabled={!!drawing}
													aria-label={t("aiStation.zone.edit")}
													onClick={() => setEditing(active ? null : i)}
												>
													<Icon icon={active ? "solar:check-circle-bold" : "solar:pen-linear"} size={16} />
												</Button>
											</Tooltip>
											<Tooltip title={t("aiStation.zone.delete")}>
												<Button
													variant="ghost"
													size="icon"
													className="size-7 shrink-0 text-destructive"
													disabled={!!drawing}
													aria-label={t("aiStation.zone.delete")}
													onClick={() => {
														setEditing(null);
														change((zs) => {
															const [gone] = zs.splice(i, 1);
															// Vạch đang dùng khung đèn vừa xoá → về "đèn nào đỏ cũng tính".
															if (kindOf(gone) === "traffic_light")
																for (const q of zs) if (q.light_id === gone.id) delete q.light_id;
															return zs;
														});
													}}
												>
													<Icon icon="solar:trash-bin-trash-linear" size={16} />
												</Button>
											</Tooltip>
										</div>
										{k === "stop_line" && (
											<div className="flex items-center gap-2 pl-5">
												<Select
													size="small"
													className="min-w-0 flex-1"
													value={lights.some((l) => l.id === z.light_id) ? (z.light_id as number) : 0}
													options={[
														{ value: 0, label: t("aiStation.zone.anyLight") },
														...lights.map((l) => ({ value: l.id, label: l.name })),
													]}
													onChange={(v: number) =>
														change((zs) => {
															if (v === 0) delete zs[i].light_id;
															else zs[i].light_id = v;
															return zs;
														})
													}
												/>
												<Tooltip title={t("aiStation.zone.crossHint")}>
													<Button
														variant="outline"
														size="sm"
														className="h-6 shrink-0 px-2"
														onClick={() =>
															change((zs) => {
																const c = nextCross(zs[i].cross);
																if (c === "both") delete zs[i].cross;
																else zs[i].cross = c;
																return zs;
															})
														}
													>
														{t(`aiStation.zone.cross.${z.cross ?? "both"}`)}
													</Button>
												</Tooltip>
											</div>
										)}
									</div>
								);
							})}
						</div>
					</div>
				</div>
			)}
		</Modal>
	);
}
