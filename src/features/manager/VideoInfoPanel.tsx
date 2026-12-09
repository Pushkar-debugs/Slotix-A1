import React from 'react';
import { useToast } from '../../components/Toast';
import { apiRequest, getAuthHeaders } from '../../services/api';

interface VideoInfoPanelProps {
  cameraId: number;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-white/[0.05] py-1.5 last:border-b-0">
      <span className="obs-label text-[10px]">{label}</span>
      <span className="obs-mono truncate text-[10.5px] text-[#DCE6E9]">{value}</span>
    </div>
  );
}

export function VideoInfoPanel({ cameraId }: VideoInfoPanelProps) {
  const { notify } = useToast();
  const [info, setInfo] = React.useState<
    { durationSeconds: number; width: number; height: number; sourceFps: number; fileSizeBytes: number; playbackFps: number; originalName: string | null } | null
  >(null);
  const [loading, setLoading] = React.useState(true);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);

  React.useEffect(() => {
    setLoading(true);
    setInfo(null);
    let cancelled = false;
    void (async () => {
      try {
        const result = await apiRequest<{ video: {
          durationSeconds: number; width: number; height: number;
          sourceFps: number; fileSizeBytes: number; playbackFps: number;
          originalName: string | null;
        } | null }>(`/api/cameras/${cameraId}/video-info`);
        if (!cancelled && result.video) {
          setInfo(result.video);
        }
      } catch {
        // ignore errors
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [cameraId]);

  const handleReplaceVideo = async () => {
    const confirmed = window.confirm(
      'Replace the current demo video with a new one?\n\nThe existing video file will be preserved in the uploads folder, but the camera will be re-attached to the new file. Continue?'
    );
    if (!confirmed) return;
    setBusyKey(`replace-video-${cameraId}`);
    try {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'video/mp4,video/quicktime,video/x-msvideo,video/webm';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        const formData = new FormData();
        formData.append('video', file);
        const headers = await getAuthHeaders();
        const response = await fetch(`/api/cameras/${cameraId}/video`, {
          method: 'POST',
          headers,
          body: formData,
        });
        if (!response.ok) {
          notify('Failed to replace video.', 'error');
          return;
        }
        notify(`Video replaced successfully.`, 'success');
        window.location.reload();
      };
      input.click();
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteVideo = async () => {
    const confirmed = window.confirm(
      'Remove the demo video from this camera?\n\nThe video file will be DELETED from the uploads folder. This cannot be undone. Continue?'
    );
    if (!confirmed) return;
    setBusyKey(`delete-video-${cameraId}`);
    try {
      const headers = await getAuthHeaders();
      const response = await fetch(`/api/cameras/${cameraId}/video`, {
        method: 'DELETE',
        headers,
      });
      if (!response.ok) {
        notify('Failed to remove video.', 'error');
        return;
      }
      notify('Demo video removed.', 'success');
      window.location.reload();
    } finally {
      setBusyKey(null);
    }
  };

  if (loading) {
    return (
      <div className="obs-card p-3.5">
        <div className="obs-label mb-2.5">Source media</div>
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="slotix-skeleton h-3.5 rounded" />
          ))}
        </div>
      </div>
    );
  }

  if (!info) {
    return null;
  }

  return (
    <div className="obs-card p-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="obs-label">Source media</span>
        <div className="flex gap-1">
          <button
            type="button"
            onClick={handleReplaceVideo}
            disabled={busyKey !== null}
            className="slotix-press rounded border border-[#222A2E] bg-[#162228] px-1.5 py-0.5 text-[9.5px] font-medium text-[#DCE6E9] hover:border-white/[0.13] cursor-pointer disabled:opacity-50"
          >
            {busyKey ? 'Working…' : 'Replace'}
          </button>
          <button
            type="button"
            onClick={handleDeleteVideo}
            disabled={busyKey !== null}
            className="slotix-press rounded border border-rose-500/25 bg-rose-500/[0.08] px-1.5 py-0.5 text-[9.5px] font-medium text-rose-300 hover:bg-rose-500/15 cursor-pointer disabled:opacity-50"
          >
            {busyKey ? 'Working…' : 'Delete'}
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-white/[0.05] bg-[#0B1215]/40 px-2.5 py-1">
        <InfoRow label="Filename" value={info.originalName || '—'} />
        <InfoRow
          label="Resolution"
          value={info.width && info.height ? `${info.width} × ${info.height}` : '—'}
        />
        <InfoRow
          label="Source FPS"
          value={info.sourceFps ? `${Math.round(info.sourceFps * 100) / 100} FPS` : '—'}
        />
        <InfoRow
          label="Duration"
          value={info.durationSeconds ? formatDuration(info.durationSeconds) : '—'}
        />
        <InfoRow label="File size" value={formatFileSize(info.fileSizeBytes || 0)} />
        <InfoRow label="Stream FPS" value={info.playbackFps ? `${info.playbackFps} FPS` : '—'} />
      </div>

      <p className="mt-2 text-[9.5px] leading-relaxed text-[#5C6D75]">
        The preview plays this file directly and loops it, so the picture stays smooth.
        ANPR scanning runs separately at the configured scan rate.
      </p>
    </div>
  );
}
