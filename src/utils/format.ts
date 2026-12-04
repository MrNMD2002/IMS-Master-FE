import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import utc from "dayjs/plugin/utc";
import type { TFunction } from "i18next";

dayjs.extend(relativeTime);
dayjs.extend(utc);

/**
 * API trả datetime không kèm múi giờ (UTC naive) → coi là UTC rồi đổi về giờ máy.
 * Chuỗi đã có `Z` / `+07:00` thì giữ nguyên.
 */
const parseApiTime = (value?: string | number | null) => {
	if (value === null || value === undefined || value === "") return null;
	if (typeof value === "number") return dayjs.unix(value);
	return /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? dayjs(value) : dayjs.utc(value).local();
};

export const fmtDateTime = (value?: string | number | null, pattern = "DD/MM/YYYY HH:mm") =>
	parseApiTime(value)?.format(pattern) ?? "—";

export const fmtFromNow = (value?: string | number | null) => parseApiTime(value)?.fromNow() ?? "—";

/** Khoảng thời gian (giây) → "12 phút 05 giây" / "1 giờ 03 phút" theo ngôn ngữ đang chọn. */
export const fmtDuration = (seconds: number | null | undefined, t: TFunction) => {
	if (seconds === null || seconds === undefined) return "—";
	// Trạm có thể gửi số giây lẻ (vd 30.48) — bỏ phần lẻ, không hiện "30.48 giây".
	const total = Math.max(0, Math.floor(seconds));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const pad = (n: number) => String(n).padStart(2, "0");
	if (h > 0) return t("common.durationHm", { h, m: pad(m) });
	if (m > 0) return t("common.durationMs", { m, s: pad(s) });
	return t("common.durationS", { s });
};

/** Thời lượng tính theo PHÚT (đỗ xe): "7 phút", "1 giờ 05 phút", dưới 1 phút ghi rõ — không hiện giây. */
export const fmtMinutes = (seconds: number | null | undefined, t: TFunction) => {
	if (seconds === null || seconds === undefined) return "—";
	const mins = Math.floor(Math.max(0, seconds) / 60);
	if (mins < 1) return t("common.durationLt1m");
	const h = Math.floor(mins / 60);
	const m = mins % 60;
	if (h > 0) return t("common.durationHm", { h, m: String(m).padStart(2, "0") });
	return t("common.durationM", { m });
};

export const fmtSecondsAgo = (seconds: number) => dayjs().subtract(seconds, "second").fromNow();

export const fmtNumber = (n?: number | null, digits = 0) =>
	n === null || n === undefined ? "—" : n.toLocaleString(undefined, { maximumFractionDigits: digits });

/** Tải blob về máy với tên file. */
export const downloadBlob = (blob: Blob, filename: string) => {
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	a.click();
	URL.revokeObjectURL(url);
};
