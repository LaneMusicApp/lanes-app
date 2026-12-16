import { useMemo, useState, type ReactNode } from "react";
import { CheckLine } from "@mingcute/react";
import { LuListMusic, LuListPlus, LuSquareCheckBig, LuSquareMinus, LuX } from "react-icons/lu";
import { useLongPress } from "@/shared/hooks/useLongPress";
import type { Track } from "@/shared/types";
import { toTrackSnapshot } from "@/shared/api";
import { useModalStore } from "@/features/library/store/modalStore";
import { playerEngine } from "@/features/player/engine/playerEngine";
import Button from "@/shared/ui/Button";
import { useToast } from "@/shared/ui";
import { useTranslation } from "@/languages";

export function canSelectArtistTrack(track: Track) {
  return Boolean(track.id && !track.catalogUnavailable && !track.onlyOnDevice);
}
export function useArtistTrackSelection(tracks: Track[]) {
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const eligible = useMemo(() => [...new Map(tracks.filter(canSelectArtistTrack).map(track => [track.id, track])).values()], [tracks]);
  const selected = useMemo(() => eligible.filter(track => selectedIds.has(track.id)), [eligible, selectedIds]);
  return {
    selecting, selectedIds, eligible, selected,
    stop: () => { setSelecting(false); setSelectedIds(new Set()); },
    start: (id?: string) => { setSelectedIds(new Set(id ? [id] : [])); setSelecting(true); },
    toggle: (id: string, checked: boolean) => setSelectedIds(previous => {
      const next = new Set(previous);
      if (checked) next.add(id); else next.delete(id);
      return next;
    }),
    toggleAll: () => setSelectedIds(new Set(selected.length === eligible.length ? [] : eligible.map(track => track.id))),
  };
}
type Selection = ReturnType<typeof useArtistTrackSelection>;

export function ArtistSelectButton({ selection }: { selection: Selection }) {
  const { t } = useTranslation();
  if (!selection.eligible.length || selection.selecting) return null;
  return <Button type="button" size="sm" variant="ghost" className="shrink-0 !px-2"
    title={t("playlist.select_tracks")} aria-label={t("playlist.select_tracks")} onClick={() => selection.start()}>
    <LuSquareCheckBig size={19} />
  </Button>;
}
export function ArtistSelectionToolbar({ selection }: { selection: Selection }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  if (!selection.selecting) return null;
  const all = selection.eligible.length > 0 && selection.selected.length === selection.eligible.length;
  const any = selection.selected.length > 0;
  const select = t(all ? "import.deselect_all" : "import.select_all");
  const playlist = t("common.add_to_playlist"), queue = t("common.add_to_queue"), cancel = t("common.cancel");
  const cls = "shrink-0 !size-9 !p-0 !rounded-[10px]";
  return <div data-artist-selection-toolbar className="sticky top-[56px] z-[21] mb-2 flex min-w-0 items-center gap-1 rounded-[14px] bg-bg-elevated/95 px-2 py-1 backdrop-blur-xl" data-no-window-drag>
    <span className={`min-w-0 flex-1 truncate px-1 text-[13px] font-medium tabular-nums ${any ? "text-text-primary" : "text-text-secondary"}`} role="status">{t("common.tracks", { count: selection.selected.length })}</span>
    <Button size="icon" variant="ghost" type="button" className={cls + (all ? " !text-accent-primary" : "")} aria-label={select} title={select} aria-pressed={all} disabled={!selection.eligible.length} onClick={selection.toggleAll}>
      {all ? <LuSquareMinus size={20} /> : <LuSquareCheckBig size={20} />}
    </Button>
    <div aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-border-primary" />
    <Button size="icon" variant={any ? "primary" : "ghost"} type="button" className={cls} aria-label={playlist} title={playlist} disabled={!any} onClick={() => useModalStore.getState().openAddSelectionToPlaylist(selection.selected.map(toTrackSnapshot), selection.stop)}>
      <LuListMusic size={21} />
    </Button>
    <Button size="icon" variant="ghost" type="button" className={cls} aria-label={queue} title={queue} disabled={!any} onClick={() => {
      [...selection.selected].reverse().forEach(track => playerEngine.addToQueue(track));
      toast(t("common.added_to_queue"), "checkmark");
      selection.stop();
    }}><LuListPlus size={20} /></Button>
    <Button type="button" size="icon" variant="ghost" className={cls} aria-label={cancel} title={cancel} onClick={selection.stop}><LuX size={20} /></Button>
  </div>;
}
export function ArtistSelectableRow({ track, selection, children }: { track: Track; selection: Selection; children: ReactNode }) {
  const eligible = canSelectArtistTrack(track);
  const { onTouchStart, onContextMenuCapture, ...longPress } = useLongPress(() => selection.start(track.id), eligible && !selection.selecting);
  const checked = selection.selectedIds.has(track.id);
  return <div {...longPress} className="relative flex min-w-0 items-center rounded-[12px]"
    onTouchStart={event => { if (!(event.target as HTMLElement).closest("button, a, [data-prevent-drag]")) onTouchStart(event); }}
    onContextMenuCapture={event => { onContextMenuCapture(event); if (event.defaultPrevented) event.stopPropagation(); }}>
    <div className="min-w-0 flex-1" inert={selection.selecting} aria-hidden={selection.selecting || undefined}>{children}</div>
    {selection.selecting && <>
      <span aria-hidden className="grid w-10 shrink-0 place-items-center pr-2">
        <span className={`grid size-[22px] place-items-center rounded-full border transition-colors duration-150 ${checked ? "border-accent-primary bg-accent-primary text-bg-primary" : "border-text-tertiary/65 bg-transparent"} ${eligible ? "" : "opacity-40"}`}>{checked && <CheckLine size={15} />}</span>
      </span>
      <button type="button" disabled={!eligible} aria-label={track.title} aria-pressed={checked} className="absolute inset-0 w-full cursor-pointer rounded-[12px] border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-primary disabled:cursor-not-allowed" onClick={() => selection.toggle(track.id, !checked)} />
    </>}
  </div>;
}
