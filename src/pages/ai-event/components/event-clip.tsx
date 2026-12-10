import { Tooltip, Typography } from "antd";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { eventImageUrl } from "@/api/services/aiStationService";
import EmptyState from "@/components/cmc/empty-state";
import { Icon } from "@/components/icon";

/**
 * Clip video bằng chứng của sự kiện (MP4, mặc định 5 s trước tới 10 s sau). Tải kèm token như ảnh
 * rồi phát từ blob; kèm SHA-256 của tệp để đối chiếu khi cần dùng làm bằng chứng.
 */
export default function EventClip({ src, sha256, name }: { src: string; sha256?: string | null; name: string }) {
	const { t } = useTranslation();
	const [url, setUrl] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		setUrl(null);
		setFailed(false);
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

	if (failed) return <EmptyState text={t("aiEvent.clip.failed")} />;
	return (
		<div className="flex flex-col gap-2">
			{url ? (
				<video src={url} controls autoPlay muted playsInline className="aspect-video w-full rounded-md bg-black" />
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
