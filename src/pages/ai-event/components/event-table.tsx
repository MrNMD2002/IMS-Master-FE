import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AiEvent, AiEventQuery } from "#/vigil";
import aiStationService from "@/api/services/aiStationService";
import EmptyState from "@/components/cmc/empty-state";
import { Icon } from "@/components/icon";
import { fmtDateTime, fmtFromNow } from "@/utils/format";
import EventDetailModal from "./event-detail-modal";
import EventImage from "./event-image";
import { EventTypeTag, pluginLabel, ScoreText, useEventSummary } from "./event-meta";

/**
 * Bảng sự kiện AI có ảnh thu nhỏ, phân trang phía máy chủ; bấm dòng mở chi tiết.
 * `hideStation` khi bảng nằm trong trang chi tiết một trạm.
 */
export default function EventTable({
	filters,
	hideStation,
	hidePlugin,
	hideType,
	extraColumns = [],
	defaultPageSize = 10,
}: {
	filters: Omit<AiEventQuery, "page" | "page_size">;
	hideStation?: boolean;
	/** Trang riêng của một plugin: bỏ cột plugin (đã rõ). */
	hidePlugin?: boolean;
	/** Bỏ cột loại + tóm tắt — trang plugin thay bằng các cột số liệu riêng. */
	hideType?: boolean;
	/** Cột riêng của plugin, chèn sau cột camera. */
	extraColumns?: ColumnsType<AiEvent>;
	defaultPageSize?: number;
}) {
	const { t } = useTranslation();
	const summary = useEventSummary();
	const [page, setPage] = useState(1);
	const [pageSize, setPageSize] = useState(defaultPageSize);
	const [viewing, setViewing] = useState<AiEvent | null>(null);
	const [withClip, setWithClip] = useState(false);
	const open = (e: AiEvent, clip = false) => {
		setWithClip(clip);
		setViewing(e);
	};

	const filterKey = JSON.stringify(filters);
	// Đổi bộ lọc → về trang 1.
	// biome-ignore lint/correctness/useExhaustiveDependencies: chỉ chạy khi chuỗi bộ lọc đổi
	useEffect(() => setPage(1), [filterKey]);

	const { data, isFetching } = useQuery({
		queryKey: ["ai-event", "list", filters, page, pageSize],
		queryFn: () => aiStationService.listEvents({ ...filters, page, page_size: pageSize }),
		placeholderData: keepPreviousData,
		refetchInterval: 30_000,
	});

	const typeColumn = (): ColumnsType<AiEvent>[number] => ({
		title: t("aiEvent.field.type"),
		key: "type",
		render: (_, e) => (
			<div className="flex min-w-[150px] flex-col items-start gap-1">
				<EventTypeTag type={e.event_type} />
				<span
					className={
						// Số người là thông tin chính của hai loại này → in đậm, to hơn.
						e.event_type === "people_count" || e.event_type === "crowd"
							? "max-w-[260px] truncate text-sm font-semibold"
							: "max-w-[260px] truncate text-xs text-text-secondary"
					}
				>
					{summary(e)}
				</span>
			</div>
		),
	});

	const columns: ColumnsType<AiEvent> = [
		{
			key: "thumb",
			width: 136,
			render: (_, e) => (
				<EventImage src={e.image_url} objects={e.objects} compact className="w-[120px]" alt={e.camera_name} />
			),
		},
		{
			title: t("aiEvent.clip.video"),
			key: "clip",
			width: 96,
			render: (_, e) => <ClipCell event={e} onOpen={() => open(e, true)} />,
		},
		{
			title: t("aiEvent.field.time"),
			key: "time",
			render: (_, e) => (
				<div className="whitespace-nowrap text-sm">
					<p>{fmtDateTime(e.captured_at.wall_us / 1e6, "DD/MM/YYYY HH:mm:ss")}</p>
					<p className="text-xs text-text-secondary">{fmtFromNow(e.captured_at.wall_us / 1e6)}</p>
				</div>
			),
		},
		...(hideType ? [] : [typeColumn()]),
		...(hideStation
			? []
			: [
					{
						title: t("aiEvent.field.station"),
						key: "station",
						render: (_: unknown, e: AiEvent) => <span className="text-sm">{e.station_name}</span>,
					},
				]),
		{
			title: t("aiEvent.field.camera"),
			key: "camera",
			render: (_, e) => (
				<div className="text-sm">
					<p className="inline-flex items-center gap-1">
						<Icon icon="solar:videocamera-record-linear" size={15} className="text-text-secondary" />
						{e.camera_name}
					</p>
					{e.zone_name && <p className="text-xs text-text-secondary">{t("aiEvent.zoneOf", { zone: e.zone_name })}</p>}
				</div>
			),
		},
		...extraColumns,
		...(hidePlugin
			? []
			: [
					{
						title: t("aiEvent.field.plugin"),
						dataIndex: "plugin",
						render: (p: string) => <span className="text-sm">{pluginLabel(t, p)}</span>,
					},
				]),
		{
			title: t("aiEvent.field.score"),
			dataIndex: "score",
			align: "right",
			render: (s: number) => <ScoreText score={s} />,
		},
	];

	return (
		<>
			<Table<AiEvent>
				rowKey="event_id"
				size="middle"
				scroll={{ x: "max-content" }}
				loading={isFetching && !data}
				columns={columns}
				dataSource={data?.items ?? []}
				onRow={(e) => ({ onClick: () => open(e), className: "cursor-pointer" })}
				locale={{ emptyText: <EmptyState text={t("aiEvent.empty")} icon="solar:bell-off-bold-duotone" /> }}
				pagination={{
					current: page,
					pageSize,
					total: data?.total ?? 0,
					showSizeChanger: true,
					pageSizeOptions: [10, 20, 50],
					showTotal: (total) => t("common.totalItems", { total }),
					onChange: (p, s) => {
						setPage(p);
						setPageSize(s);
					},
				}}
			/>
			<EventDetailModal event={viewing} startWithClip={withClip} onClose={() => setViewing(null)} />
		</>
	);
}

/** Ô video bằng chứng trong danh sách: có video → nút phát (mở chi tiết ở thẻ Video); sự kiện vừa xảy ra → đang gửi. */
function ClipCell({ event: e, onOpen }: { event: AiEvent; onOpen: () => void }) {
	const { t } = useTranslation();
	if (e.clip_url)
		return (
			<button
				type="button"
				title={t("aiEvent.clip.play")}
				onClick={(ev) => {
					ev.stopPropagation();
					onOpen();
				}}
				className="flex h-[68px] w-[84px] flex-col items-center justify-center gap-1 rounded-md bg-black/85 text-white transition-colors hover:bg-primary"
			>
				<Icon icon="solar:play-bold" size={22} />
				<span className="text-[11px]">{t("aiEvent.clip.video")}</span>
			</button>
		);
	const recent = Date.now() - e.captured_at.wall_us / 1000 < 120_000;
	return (
		<span className="flex h-[68px] w-[84px] items-center justify-center rounded-md border border-dashed text-center text-[11px] text-text-secondary">
			{recent ? t("aiEvent.clip.sending") : t("aiEvent.clip.none")}
		</span>
	);
}
