import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { InputNumber, Switch, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { AiStation, ClipSettings } from "#/vigil";
import aiStationService from "@/api/services/aiStationService";
import { Icon } from "@/components/icon";
import { Button } from "@/ui/button";

/**
 * Clip video bằng chứng của trạm: bật/tắt, số giây trước và sau sự kiện. Đọc từ cấu hình trạm gửi
 * lên (`settings.clips`); trạm cũ chưa có tính năng thì không hiện.
 */
export default function StationClips({ station, canManage }: { station: AiStation; canManage: boolean }) {
	const { t } = useTranslation();
	const qc = useQueryClient();
	const { data } = useQuery({
		queryKey: ["ai-station", "settings", station.id],
		queryFn: () => aiStationService.getSettings(station.id),
		enabled: canManage,
		staleTime: 30_000,
	});
	const current = data?.clips ?? null;
	const [v, setV] = useState<ClipSettings | null>(current);
	useEffect(() => setV(current), [current]);

	const save = useMutation({
		mutationFn: (c: ClipSettings) =>
			aiStationService.sendCommand(station.id, { cmd: "station_settings", args: { clips: c } }),
		onSuccess: (c) => {
			if (c.status === "ok") toast.success(t("aiStation.clips.saved"));
			else if (c.status === "timeout") toast.warning(t("aiStation.retention.timeout"));
			else toast.error(t("aiStation.retention.failed", { error: c.error ?? "" }));
			for (const ms of [0, 1500, 4000])
				setTimeout(() => qc.invalidateQueries({ queryKey: ["ai-station", "settings", station.id] }), ms);
			qc.invalidateQueries({ queryKey: ["ai-station", "commands", station.id] });
		},
	});

	if (!current || !v) return null;
	const locked = !canManage || !station.online || save.isPending;
	const why = !canManage ? t("aiStation.command.noPermission") : t("aiStation.command.offline");
	const dirty = v.enabled !== current.enabled || v.pre_secs !== current.pre_secs || v.post_secs !== current.post_secs;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-start gap-3">
				<Icon icon="solar:videocamera-record-linear" size={20} className="mt-0.5 text-text-secondary" />
				<div className="flex-1">
					<div className="font-medium">{t("aiStation.clips.title")}</div>
					<div className="text-sm text-text-secondary">{t("aiStation.clips.hint")}</div>
				</div>
			</div>
			<Tooltip title={!canManage || !station.online ? why : undefined}>
				<div className="flex flex-wrap items-center gap-3 pl-8">
					<span className="inline-flex items-center gap-2">
						<Switch size="small" checked={v.enabled} disabled={locked} onChange={(on) => setV({ ...v, enabled: on })} />
						{t("aiStation.clips.enabled")}
					</span>
					<InputNumber
						min={1}
						max={15}
						precision={0}
						value={v.pre_secs}
						disabled={locked || !v.enabled}
						onChange={(n) => n != null && setV({ ...v, pre_secs: n })}
						addonBefore={t("aiStation.clips.before")}
						addonAfter="s"
						style={{ width: 170 }}
					/>
					<InputNumber
						min={1}
						max={30}
						precision={0}
						value={v.post_secs}
						disabled={locked || !v.enabled}
						onChange={(n) => n != null && setV({ ...v, post_secs: n })}
						addonBefore={t("aiStation.clips.after")}
						addonAfter="s"
						style={{ width: 170 }}
					/>
					<Button size="sm" disabled={locked || !dirty} onClick={() => save.mutate(v)}>
						{t("common.saveText")}
					</Button>
					{dirty && !save.isPending && (
						<Button size="sm" variant="ghost" onClick={() => setV(current)}>
							{t("common.cancelText")}
						</Button>
					)}
				</div>
			</Tooltip>
		</div>
	);
}
