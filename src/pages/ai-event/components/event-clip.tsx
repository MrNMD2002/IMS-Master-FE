import { Tooltip, Typography } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type ClipBoxes, eventClipBoxes, eventImageUrl } from "@/api/services/aiStationService";
import EmptyState from "@/components/cmc/empty-state";
import { Icon } from "@/components/icon";
import { classColor, useClassLabel } from "./event-meta";

/** Khung nhận dạng cách thời điểm đang phát quá chừng này (ms) thì không vẽ — trạm mất khung / lag. */
const MAX_GAP_MS = 500;

/**
 * Trạm đóng dấu thời gian khung nhận dạng lúc giải mã xong, muộn hơn lúc camera quay; giây 0 của
 * clip lấy từ luồng ghi thẳng nên gần như không trễ. Đo trên trạm chạy thử (camera 1080p, giải mã
 * NVDEC): khung khớp hình nhất khi lệch +900 ms. Trạm gửi `lag_ms` thì dùng số đó.
 */
export const DEFAULT_LAG_MS = 900;

const pct = (v: number) => `${Math.min(100, Math.max(0, v * 100))}%`;

type Frames = ClipBoxes["frames"];
type Box = Frames[number]["b"][number];
/** Toạ độ góc (x1, y1, x2, y2) chuẩn hoá 0..1. */
type Rect = [number, number, number, number];

/** Khung chứa đối tượng vi phạm (`bbox` của sự kiện) và thời điểm sự kiện (ms epoch). */
export interface ClipTarget {
	atMs: number;
	bbox: { x: number; y: number; w: number; h: number };
}

const iou = (a: Rect, b: Rect) => {
	const ix = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
	const iy = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
	const inter = ix * iy;
	const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
	return union > 0 ? inter / union : 0;
};
const rectOf = (q: Box): Rect => [q[2], q[3], q[4], q[5]];

/** Khung (cùng loại) chồng lên `prev` nhiều nhất trong một khung hình, đủ ngưỡng thì nhận. */
function bestMatch(boxes: Box[], prev: Rect, cls: string | null, min: number) {
	let best: Box | null = null;
	let score = min;
	for (const q of boxes) {
		if (cls !== null && q[0] !== cls) continue;
		const s = iou(prev, rectOf(q));
		if (s >= score) {
			score = s;
			best = q;
		}
	}
	return best;
}

/** Bám đối tượng vi phạm qua các khung (5 khung/giây nên xe dịch ít): mất quá 3 khung liền thì dừng. */
const MAX_MISS = 3;
const FOLLOW_IOU = 0.3;
/** Khung ở thời điểm sự kiện phải trùng gần như hẳn với `bbox` của sự kiện mới coi là cùng đối tượng. */
const ANCHOR_IOU = 0.5;

/**
 * Chỉ giữ khung của đối tượng vi phạm: tìm khung trùng `bbox` của sự kiện tại thời điểm sự kiện
 * (cùng đồng hồ với vệt khung của trạm), rồi bám tiếp hai chiều bằng độ chồng lấn (IoU) giữa các
 * khung liền nhau. Không tìm thấy → `null` (vẽ mọi khung như cũ).
 */
export function followTarget(boxes: ClipBoxes, target: ClipTarget): Map<number, Box> | null {
	const frames = boxes.frames;
	if (boxes.t0_ms === undefined || frames.length === 0) return null;
	const t = target.atMs - boxes.t0_ms;
	let i0 = 0;
	for (let i = 1; i < frames.length; i++) if (Math.abs(frames[i].t - t) < Math.abs(frames[i0].t - t)) i0 = i;
	if (Math.abs(frames[i0].t - t) > MAX_GAP_MS) return null;
	const { x, y, w, h } = target.bbox;
	const anchor = bestMatch(frames[i0].b, [x, y, x + w, y + h], null, ANCHOR_IOU);
	if (!anchor) return null;
	const path = new Map<number, Box>([[i0, anchor]]);
	for (const step of [1, -1]) {
		let prev = rectOf(anchor);
		let miss = 0;
		for (let i = i0 + step; i >= 0 && i < frames.length && miss <= MAX_MISS; i += step) {
			const q = bestMatch(frames[i].b, prev, anchor[0], FOLLOW_IOU);
			if (q) {
				path.set(i, q);
				prev = rectOf(q);
				miss = 0;
			} else miss++;
		}
	}
	return path;
}

/** Chỉ số khung nhận dạng gần nhất không muộn hơn `ms` (tìm nhị phân; `frames` xếp theo `t`), -1 nếu không có. */
export function frameAt(frames: Frames, ms: number) {
	let lo = 0;
	let hi = frames.length - 1;
	let found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (frames[mid].t <= ms) {
			found = mid;
			lo = mid + 1;
		} else hi = mid - 1;
	}
	return found >= 0 && ms - frames[found].t <= MAX_GAP_MS ? found : -1;
}

/**
 * Clip video bằng chứng của sự kiện (MP4, mặc định 5 s trước tới 10 s sau). Tải kèm token như ảnh
 * rồi phát từ blob; kèm SHA-256 của tệp để đối chiếu khi cần dùng làm bằng chứng.
 * Khung nhận dạng do trạm gửi kèm được vẽ đè theo thời điểm đang phát — tệp video giữ nguyên.
 * Có `target` thì chỉ vẽ khung của đối tượng vi phạm.
 */
export default function EventClip({
	src,
	sha256,
	name,
	showBoxes = true,
	target,
}: {
	src: string;
	sha256?: string | null;
	name: string;
	showBoxes?: boolean;
	target?: ClipTarget | null;
}) {
	const { t } = useTranslation();
	const label = useClassLabel();
	const [url, setUrl] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const [boxes, setBoxes] = useState<ClipBoxes | null | undefined>(undefined);
	const [ms, setMs] = useState(0);
	const [ratio, setRatio] = useState<number | null>(null);
	const video = useRef<HTMLVideoElement>(null);
	const tAt = target?.atMs;
	const tb = target?.bbox;
	// biome-ignore lint/correctness/useExhaustiveDependencies: so theo giá trị, không theo object
	const path = useMemo(
		() => (boxes && tAt !== undefined && tb ? followTarget(boxes, { atMs: tAt, bbox: tb }) : null),
		[boxes, tAt, tb?.x, tb?.y, tb?.w, tb?.h],
	);

	useEffect(() => {
		setUrl(null);
		setFailed(false);
		setRatio(null);
		let alive = true;
		let blobUrl: string | null = null;
		eventImageUrl(src)
			.then((r) => {
				if (r.blob) blobUrl = r.url;
				if (alive) setUrl(r.url);
				else if (r.blob) URL.revokeObjectURL(r.url);
			})
			.catch(() => alive && setFailed(true));
		return () => {
			alive = false;
			if (blobUrl) URL.revokeObjectURL(blobUrl);
		};
	}, [src]);

	useEffect(() => {
		setBoxes(undefined);
		let alive = true;
		eventClipBoxes(`${src}-boxes`)
			.then((b) => alive && setBoxes(b))
			.catch(() => alive && setBoxes(null));
		return () => {
			alive = false;
		};
	}, [src]);

	// Theo dõi thời điểm đang phát từng khung hình (requestVideoFrameCallback), dự phòng bằng rAF.
	// biome-ignore lint/correctness/useExhaustiveDependencies: `url` đổi = phần tử video mới
	useEffect(() => {
		const v = video.current;
		if (!v || !boxes || !showBoxes) return;
		let stop = false;
		let handle = 0;
		const rvfc = "requestVideoFrameCallback" in v;
		const tick = () => {
			if (stop) return;
			setMs(v.currentTime * 1000);
			handle = rvfc ? v.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
		};
		tick();
		const sync = () => setMs(v.currentTime * 1000);
		v.addEventListener("seeked", sync);
		return () => {
			stop = true;
			if (rvfc) v.cancelVideoFrameCallback(handle);
			else cancelAnimationFrame(handle);
			v.removeEventListener("seeked", sync);
		};
	}, [boxes, showBoxes, url]);

	if (failed) return <EmptyState text={t("aiEvent.clip.failed")} />;
	const at = showBoxes && boxes ? frameAt(boxes.frames, ms + (boxes.lag_ms ?? DEFAULT_LAG_MS)) : -1;
	const one = path && at >= 0 ? path.get(at) : undefined;
	const shown: Box[] = at < 0 ? [] : path ? (one ? [one] : []) : (boxes?.frames[at].b ?? []);
	return (
		<div className="flex flex-col gap-2">
			{url ? (
				// Khung chứa theo đúng tỉ lệ video → toạ độ chuẩn hoá đặt theo % là khớp hình.
				<div className="relative w-full overflow-hidden rounded-md bg-black" style={{ aspectRatio: ratio ?? 16 / 9 }}>
					<video
						ref={video}
						src={url}
						controls
						autoPlay
						muted
						playsInline
						className="absolute inset-0 h-full w-full"
						onLoadedMetadata={(e) => {
							const v = e.currentTarget;
							if (v.videoWidth && v.videoHeight) setRatio(v.videoWidth / v.videoHeight);
						}}
					/>
					{shown.map(([cls, score, x1, y1, x2, y2], i) => {
						const color = classColor(cls);
						return (
							<div
								key={i}
								className="pointer-events-none absolute"
								style={{
									left: pct(x1),
									top: pct(y1),
									width: pct(x2 - x1),
									height: pct(y2 - y1),
									border: `2px solid ${color}`,
									boxShadow: "0 0 0 1px rgba(0,0,0,.35)",
								}}
							>
								<span
									className="absolute left-[-2px] whitespace-nowrap rounded-sm px-1 py-px text-[11px] font-semibold leading-tight text-white"
									style={y1 < 0.05 ? { background: color, top: 0 } : { background: color, bottom: "100%" }}
								>
									{label(cls)} {Math.round(score * 100)}%
								</span>
							</div>
						);
					})}
				</div>
			) : (
				<div className="flex aspect-video w-full items-center justify-center rounded-md bg-black text-sm text-white/70">
					<Icon icon="svg-spinners:180-ring" size={20} className="mr-2" />
					{t("aiEvent.clip.loading")}
				</div>
			)}
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
				{sha256 ? (
					<Tooltip title={t("aiEvent.clip.shaHint")}>
						<Typography.Text className="!text-xs !text-text-secondary" copyable={{ text: sha256 }}>
							SHA-256 {sha256.slice(0, 16)}…
						</Typography.Text>
					</Tooltip>
				) : (
					<span />
				)}
				{boxes === null && showBoxes && <span>{t("aiEvent.clip.noBoxes")}</span>}
				{url && (
					<a href={url} download={name} className="inline-flex items-center gap-1 text-primary">
						<Icon icon="solar:download-minimalistic-linear" size={16} />
						{t("aiEvent.clip.download")}
					</a>
				)}
			</div>
		</div>
	);
}
